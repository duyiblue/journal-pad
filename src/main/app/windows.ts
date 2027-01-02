/**
 * 窗口管理。一个窗口里最多打开一个文件（一个 FileSession）。
 *
 * 这里集中处理所有“可能丢数据”的时刻：
 *   - 关窗口 / 关文件 / 退出程序时，如果有未保存的改动，先询问（保存 / 不保存 / 取消）；
 *   - 界面进程崩溃或卡死时，内容仍在主进程里，重新加载界面即可继续；
 *   - 窗口失去焦点时，立刻把崩溃恢复数据写到最新。
 */

import { app, BrowserWindow, Menu, screen, type MenuItemConstructorOptions, type WebContents } from 'electron';
import { join, resolve } from 'node:path';
import { IPC_EVENT, type EventMap, type EventName } from '../../shared/api';
import { toErrorInfo, JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';
import { WINDOW_MIN_WIDTH } from '../../shared/layout';
import type { Offer } from '../../shared/types';
import { canonicalPath, isInAppData, type FileSession, type SessionEnv } from '../fileSession';
import type { AppConfig } from './config';
import { isAsking, showMessage } from './dialogs';
import { logError, logWarn } from './log';
import { pageUrl } from './page';


export interface WindowCtx {
  readonly id: number;
  readonly win: BrowserWindow;
  session: FileSession | null;
  /** 正在走关闭/打开流程，避免重入。 */
  busy: boolean;
  allowClose: boolean;
  /** 界面已经启动完毕（调用过 boot）。 */
  ready: boolean;
  pendingInfo: 'about' | 'help' | null;
  /**
   * 主进程交给这个窗口去打开 / 新建的文件（来自系统的文件对话框、最近打开列表、双击文件），正等用户输密码
   *（界面重新加载之后，接着等它的密码）。
   * 界面只能打开、新建这里记着的路径：就算界面进程被攻破，也不能让它随便指一个路径来读写。
   */
  offer: Offer | null;
  flushSeq: number;
  flushWaiters: Map<number, (result: FlushResult) => void>;
}

interface Deps {
  config: AppConfig;
  baseEnv: Omit<SessionEnv, 'onBackgroundError'>;
  testMode: boolean;
}

const contexts = new Map<number, WindowCtx>();
let deps: Deps;
let quitRequested = false;
let boundsTimer: ReturnType<typeof setTimeout> | null = null;

export function initWindows(d: Deps): void {
  deps = d;
}

export function allContexts(): WindowCtx[] {
  return [...contexts.values()];
}

export function setQuitRequested(v: boolean): void {
  quitRequested = v;
}

export function ctxFromSender(sender: WebContents): WindowCtx {
  const ctx = contexts.get(sender.id);
  if (!ctx) throw new JournalPadError('INTERNAL', t().errors.noWindow);
  return ctx;
}

export function focusedCtx(): WindowCtx | null {
  const win = BrowserWindow.getFocusedWindow();
  if (!win) return null;
  return contexts.get(win.webContents.id) ?? null;
}

/**
 * 菜单命令作用于哪个窗口：当前聚焦的窗口；没有聚焦的窗口、但总共只开着一个窗口时就是它
 * （例如它被最小化了）。开着好几个窗口又都没聚焦时，不去猜。
 */
export function targetCtx(): WindowCtx | null {
  const focused = focusedCtx();
  if (focused) return focused;
  const open = [...contexts.values()].filter((c) => !c.win.isDestroyed());
  return open.length === 1 ? open[0]! : null;
}

/**
 * “关于”“使用说明”和具体哪个文件无关：没有聚焦的窗口时找一个现成的；
 * 一个窗口都没有（macOS 上关掉所有窗口后程序仍在运行）就新开一个。
 */
export function showInfo(kind: 'about' | 'help'): void {
  const ctx = focusedCtx() ?? [...contexts.values()].find((c) => !c.win.isDestroyed()) ?? null;
  if (!ctx) {
    createWindow({ info: kind });
    return;
  }
  focusWindow(ctx.win);
  if (ctx.ready) sendEvent(ctx, 'command', kind);
  else ctx.pendingInfo = kind; // 界面还在加载：等它启动时再显示
}

export function sendEvent<K extends EventName>(ctx: WindowCtx, event: K, payload: EventMap[K]): void {
  if (ctx.win.isDestroyed() || ctx.win.webContents.isDestroyed()) return;
  ctx.win.webContents.send(IPC_EVENT, event, payload);
}

/** 给某个窗口里的会话用的环境：后台错误记日志，并在界面上轻提示一下。 */
export function sessionEnvFor(ctx: WindowCtx): SessionEnv {
  /** 同一类事情一分钟里最多提示一次。 */
  const lastNotice = new Map<string, number>();
  return {
    ...deps.baseEnv,
    onBackgroundError: (where, err) => {
      logError(`session.${where}`, err);
      const now = Date.now();
      if (now - (lastNotice.get(where) ?? 0) < 60_000) return;
      lastNotice.set(where, now);
      const reason = toErrorInfo(err).message;
      const n = t().notices;
      const message = { image: n.imageLost, backup: n.backupFailed(reason), journal: n.journalFailed(reason), unread: n.journalUnread(reason) }[where];
      if (message) sendEvent(ctx, 'notice', { level: 'warn', message });
    },
  };
}

// ---------------------------------------------------------------------------
// 窗口状态
// ---------------------------------------------------------------------------

export function refresh(ctx: WindowCtx): void {
  if (ctx.win.isDestroyed()) return;
  const s = ctx.session;
  const dirty = !!s && s.vault.isDirty;
  const appName = t().app.name;
  ctx.win.setTitle(s ? `${dirty ? '● ' : ''}${s.name} — ${appName}` : appName);
  if (process.platform === 'darwin') {
    ctx.win.setDocumentEdited(dirty);
    ctx.win.setRepresentedFilename(s ? s.path : '');
  }
  if (s) sendEvent(ctx, 'session-info', s.info());
}

function focusWindow(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function rememberBounds(ctx: WindowCtx): void {
  if (ctx.win.isDestroyed() || ctx.win.isMinimized() || ctx.win.isFullScreen()) return;
  const maximized = ctx.win.isMaximized();
  const b = maximized ? ctx.win.getNormalBounds() : ctx.win.getBounds();
  deps.config.setWindowBounds({ width: b.width, height: b.height, x: b.x, y: b.y, maximized });
}

function initialBounds(): { width: number; height: number; x?: number; y?: number; maximized: boolean } {
  const saved = deps.config.windowBounds;
  const out = { width: saved?.width ?? 1280, height: saved?.height ?? 820, maximized: !!saved?.maximized } as {
    width: number;
    height: number;
    x?: number;
    y?: number;
    maximized: boolean;
  };
  if (saved?.x !== undefined && saved.y !== undefined) {
    // 只有当保存的位置仍落在某块屏幕上时才沿用（外接显示器可能已经拔掉了）。
    const offset = contexts.size * 28;
    const x = saved.x + offset;
    const y = saved.y + offset;
    const visible = screen.getAllDisplays().some((d) => {
      const a = d.workArea;
      return x >= a.x - 50 && y >= a.y - 10 && x + 200 <= a.x + a.width && y + 100 <= a.y + a.height;
    });
    if (visible) {
      out.x = x;
      out.y = y;
    }
  }
  const area = screen.getPrimaryDisplay().workAreaSize;
  out.width = Math.min(out.width, area.width);
  out.height = Math.min(out.height, area.height);
  return out;
}

// ---------------------------------------------------------------------------
// 创建窗口
// ---------------------------------------------------------------------------

/** 在一个窗口里打开界面的一个页面。开发时页面由本机的 Vite 服务给出。 */
export function loadPage(win: BrowserWindow, name: Parameters<typeof pageUrl>[0]): Promise<void> {
  const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return win.loadURL(devUrl ? new URL(name, devUrl).href : pageUrl(name));
}

export function createWindow(init: { offer?: Offer; info?: 'about' | 'help' } = {}): WindowCtx {
  const b = initialBounds();
  const win = new BrowserWindow({
    width: b.width,
    height: b.height,
    x: b.x,
    y: b.y,
    minWidth: WINDOW_MIN_WIDTH,
    minHeight: 560,
    show: false,
    title: t().app.name,
    backgroundColor: '#f4f3f0',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      navigateOnDragDrop: false,
      devTools: !app.isPackaged || deps.testMode,
    },
  });
  if (b.maximized) win.maximize();

  const wc = win.webContents;
  const ctx: WindowCtx = {
    id: wc.id,
    win,
    session: null,
    busy: false,
    allowClose: false,
    ready: false,
    pendingInfo: init.info ?? null,
    offer: init.offer ?? null,
    flushSeq: 0,
    flushWaiters: new Map(),
  };
  contexts.set(ctx.id, ctx);

  win.once('ready-to-show', () => win.show());
  // 窗口标题由主进程管（文件名、未保存标记、当前语言的软件名，见 refresh）：页面自己的 <title> 不去覆盖它。
  win.on('page-title-updated', (e) => e.preventDefault());

  // 这个窗口只显示应用自己的界面：不允许开新窗口，不允许跳转到别处。
  // 唯一放行的“跳转”是重新加载自己（界面出错后的“重新加载界面”按钮走的就是这条路）。
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  wc.on('will-navigate', (e, url) => {
    if (url !== wc.getURL()) e.preventDefault();
  });
  wc.on('will-redirect', (e) => e.preventDefault());
  // 页面真的换了（重新加载完成提交）才算“界面不在了”：被拦下的跳转不会走到这里，
  // 所以不会出现“界面明明还在、主进程却以为它没准备好”的情况。
  wc.on('did-navigate', () => {
    ctx.ready = false;
    resolveAllFlushWaiters(ctx);
  });

  win.on('close', (e) => {
    if (ctx.allowClose) return;
    e.preventDefault();
    void closeWindowFlow(ctx);
  });

  win.on('closed', () => {
    contexts.delete(ctx.id);
    resolveAllFlushWaiters(ctx);
    const s = ctx.session;
    ctx.session = null;
    // 正常流程走到这里时会话早已关闭；万一没有（窗口被强制销毁），保留恢复数据。
    if (s && !s.isClosed) void s.close('keep').catch((err) => logError('window.closed', err));
    if (quitRequested && contexts.size === 0) app.quit();
  });

  win.on('blur', () => {
    void ctx.session?.flushJournal().catch((err) => logError('journal.blur', err));
  });

  const scheduleBounds = (): void => {
    if (boundsTimer) clearTimeout(boundsTimer);
    boundsTimer = setTimeout(() => rememberBounds(ctx), 600);
  };
  win.on('resize', scheduleBounds);
  win.on('move', scheduleBounds);

  /** 界面卡死了，用户要重新加载：它的进程是我们结束的（见下面的 unresponsive），不用再告诉他一遍。 */
  let restarting = false;
  wc.on('render-process-gone', (_e, details) => {
    ctx.ready = false;
    resolveAllFlushWaiters(ctx);
    logWarn('renderer.gone', `reason=${details.reason} exit=${details.exitCode}`);
    void ctx.session?.flushJournal().catch(() => undefined);
    if (restarting) {
      restarting = false;
      wc.reload();
      return;
    }
    if (details.reason === 'clean-exit' || win.isDestroyed()) return;
    void (async () => {
      const d = t().mainDialogs;
      await showMessage(win, {
        type: 'error',
        message: d.rendererGone,
        detail: d.rendererGoneDetail,
        buttons: [d.reload],
      });
      if (!win.isDestroyed()) wc.reload();
    })();
  });

  win.on('unresponsive', () => {
    void (async () => {
      const d = t().mainDialogs;
      const choice = await showMessage(win, {
        type: 'warning',
        message: d.unresponsive,
        detail: d.unresponsiveDetail,
        buttons: [d.keepWaiting, d.reload],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice !== 1) return;
      await requestFlush(ctx, 500); // 问的这会儿它也许又动起来了：刚打的字先交过来
      if (win.isDestroyed()) return;
      restarting = true;
      wc.forcefullyCrashRenderer(); // 卡死的界面不理会“重新加载”，得先结束它的进程
    })();
  });

  wc.on('context-menu', (_e, params) => {
    const items: MenuItemConstructorOptions[] = [];
    const m = t().menu;
    if (params.isEditable) {
      items.push(
        { label: m.cut, role: 'cut', enabled: params.editFlags.canCut },
        { label: m.copy, role: 'copy', enabled: params.editFlags.canCopy },
        { label: m.paste, role: 'paste', enabled: params.editFlags.canPaste },
        { type: 'separator' },
        { label: m.selectAll, role: 'selectAll' },
      );
    } else if (params.selectionText.trim()) {
      items.push({ label: m.copy, role: 'copy' });
    }
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
  });

  void loadPage(win, 'index.html');

  return ctx;
}

// ---------------------------------------------------------------------------
// 让界面把还没同步的编辑内容立刻交出来
// ---------------------------------------------------------------------------

/**
 * 界面交内容的结果：
 *   done     都交过来了；
 *   unsynced 界面报告“手里还有没能交出来的修改”（同步一直失败）；
 *   timeout  界面在规定时间里没有回话（正忙着同步一篇很大的文章，或者卡住了）——不知道还有没有；
 *   gone     界面已经不在了（崩溃、正在重新加载）：没有什么可等的。
 */
export type FlushResult = 'done' | 'unsynced' | 'timeout' | 'gone';

function resolveAllFlushWaiters(ctx: WindowCtx): void {
  for (const done of [...ctx.flushWaiters.values()]) done('gone');
}

/** 让界面把还没同步的编辑内容立刻交过来，等它交完（或超时、或界面已经不在了）。 */
export function requestFlush(ctx: WindowCtx, timeoutMs = 2500): Promise<FlushResult> {
  const wc = ctx.win.isDestroyed() ? null : ctx.win.webContents;
  if (!ctx.ready || !wc || wc.isDestroyed() || wc.isCrashed()) return Promise.resolve('gone');
  return new Promise<FlushResult>((resolveFlush) => {
    const token = ++ctx.flushSeq;
    const timer = setTimeout(() => finish('timeout'), timeoutMs);
    const finish = (result: FlushResult): void => {
      clearTimeout(timer);
      if (ctx.flushWaiters.delete(token)) resolveFlush(result);
    };
    ctx.flushWaiters.set(token, finish);
    sendEvent(ctx, 'flush', token);
  });
}

export function flushDone(ctx: WindowCtx, token: unknown, unsynced: boolean): void {
  if (typeof token === 'number') ctx.flushWaiters.get(token)?.(unsynced ? 'unsynced' : 'done');
}

// ---------------------------------------------------------------------------
// 会话的挂接与关闭
// ---------------------------------------------------------------------------

export function attachSession(ctx: WindowCtx, session: FileSession): void {
  ctx.session = session;
  ctx.offer = null;
  deps.config.addRecent(session.path, Date.now());
  refresh(ctx);
}

async function detachSession(ctx: WindowCtx, mode: 'discard' | 'keep'): Promise<void> {
  const s = ctx.session;
  ctx.session = null;
  // 页面这时已经锁住、等着关了（见 confirmCloseSession）：收尾出了错也得关成，不能把人留在一个锁着的页面上
  if (s) await s.close(mode).catch((err: unknown) => logError('session.close', err));
  refresh(ctx);
}

/**
 * 保存当前文件；遇到“文件被别的程序改过/不见了”时询问是否覆盖，其它失败弹出说明。
 * 返回是否保存成功（没有改动也算成功）。
 */
export async function saveWithPrompts(ctx: WindowCtx): Promise<boolean> {
  const s = ctx.session;
  if (!s) return true;
  let force = false;
  for (;;) {
    try {
      await s.save({ force });
      refresh(ctx);
      return true;
    } catch (err) {
      const info = toErrorInfo(err);
      const m = t();
      if (!force && (info.code === 'EXTERNAL_CHANGE' || info.code === 'FILE_MISSING')) {
        const choice = await showMessage(ctx.win, {
          type: 'warning',
          message: info.message,
          detail: info.code === 'EXTERNAL_CHANGE' ? m.mainDialogs.externalChangeDetail : m.mainDialogs.fileMissingDetail,
          buttons: [m.mainDialogs.saveAnyway, m.common.cancel],
          defaultId: 1,
          cancelId: 1,
        });
        if (choice === 0) {
          force = true;
          continue;
        }
        return false;
      }
      if (info.code === 'INTERNAL') logError('save', err);
      await showMessage(ctx.win, {
        type: 'error',
        message: m.mainDialogs.saveFailed,
        detail: m.mainDialogs.saveFailedDetail(info.message),
        buttons: [m.common.ok],
      });
      return false;
    }
  }
}

/**
 * 准备关闭当前文件：有未保存的改动时询问。
 * 返回 true 表示会话已经关闭；false 表示用户取消了（或保存失败），一切保持原样。
 */
export async function confirmCloseSession(ctx: WindowCtx): Promise<boolean> {
  const s = ctx.session;
  if (!s) return true;
  let unsyncedAccepted = false;
  for (;;) {
    const failedBefore = s.failedSaves;
    let flushed = await requestFlush(ctx);
    if (ctx.session !== s) return ctx.session === null;
    // 有保存正在写盘的话，等它有了结果再看“有没有未保存的更改”：写成了就不必再问——
    // 而不是在“正在保存…”的时候被问一句“要保存吗”，随手点了“不保存”，结果那次保存又没成。
    await s.idle();
    if (ctx.session !== s) return ctx.session === null;
    // 等的这会儿有一次保存没写成：发起保存的那一方会报“保存没有成功”。这次关闭作罢——
    // 用户按了保存才关的窗口，得先让他知道没存上；看完那条提示，要关再关，到时候照常询问。
    if (s.failedSaves !== failedBefore) return false;
    // 等它写完的这会儿还能接着打字：那些字也得交过来。不然下面看着没有改动，窗口就带着它们关掉了。
    if (flushed === 'done') flushed = await requestFlush(ctx);
    if (ctx.session !== s) return ctx.session === null;
    if ((flushed === 'unsynced' || flushed === 'timeout') && !unsyncedAccepted && !s.recoveryInfo) {
      // 界面里有内容始终没能交给主进程（例如单篇文章过大）：关掉就真的没了，先问清楚。
      // 界面迟迟不回话时也一样：不知道它手里还有没有东西，不能当作“都交过来了”悄悄关掉。
      focusWindow(ctx.win);
      const d = t().mainDialogs;
      const go = await showMessage(ctx.win, {
        type: 'warning',
        message: flushed === 'timeout' ? d.noResponse : d.unsyncedClose,
        detail: flushed === 'timeout' ? d.noResponseDetail : d.unsyncedCloseDetail,
        buttons: [d.goBack, d.closeAnyway],
        defaultId: 0,
        cancelId: 0,
      });
      if (go !== 1) return false;
      if (ctx.session !== s) return ctx.session === null;
      unsyncedAccepted = true;
    }
    if (s.recoveryInfo) break;
    if (!s.vault.isDirty) {
      // 没有要问的，这就关。可从收完修改到真的关掉还有一小会儿（要清恢复数据，磁盘慢时更久），这期间打的字谁也收不到：
      // 先让页面锁住，再收一次。真收上来了刚打的字（或者这次没收成），就解锁，回到开头照常询问。
      sendEvent(ctx, 'closing', true);
      const last = await requestFlush(ctx);
      if (ctx.session !== s) return ctx.session === null;
      if (!s.vault.isDirty && (unsyncedAccepted || last === 'done' || last === 'gone')) break;
      sendEvent(ctx, 'closing', false);
      continue;
    }

    focusWindow(ctx.win);
    const m = t();
    const choice = await showMessage(ctx.win, {
      type: 'warning',
      message: m.mainDialogs.saveChanges(s.name),
      detail: m.mainDialogs.saveChangesDetail,
      buttons: [m.mainDialogs.save, m.mainDialogs.dontSave, m.common.cancel],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice === 1) {
      sendEvent(ctx, 'closing', true); // 不保存：这就关，页面不再接着收字
      break;
    }
    // 只有明确点了“保存”才写文件。点“取消”、或者询问框被系统收走（例如这时又按了退出），都是“先不关”。
    if (choice !== 0) return false;
    if (!(await saveWithPrompts(ctx))) return false;
    // 保存需要一点时间，这期间窗口还能打字。回到开头再确认一遍：
    // 万一真有新的改动进来，要么也存下来，要么由用户明确说不要，不能悄悄丢掉。
  }
  await detachSession(ctx, 'discard');
  return true;
}

async function closeWindowFlow(ctx: WindowCtx): Promise<void> {
  if (ctx.busy || isAsking(ctx.win)) {
    // 这个窗口正在问别的事（例如“关闭文件”的保存提示，或者界面发起的“确定要永久删除吗”）：
    // 这次关闭作罢，连带着退出也作罢——不在一个还没回答的询问框背后再叠一个“要保存吗”。
    // 不清掉这个标记的话，之后随便关掉最后一个窗口，程序就会莫名其妙地退出。
    quitRequested = false;
    return;
  }
  ctx.busy = true;
  try {
    const ok = await confirmCloseSession(ctx);
    if (!ok) {
      quitRequested = false; // 用户取消了关闭，也就取消了退出
      return;
    }
    rememberBounds(ctx);
    ctx.allowClose = true;
    if (!ctx.win.isDestroyed()) ctx.win.close();
  } catch (err) {
    logError('window.close', err);
    quitRequested = false;
  } finally {
    ctx.busy = false;
  }
}

/** “关闭文件”：回到欢迎页，窗口保留。 */
export async function closeFileFlow(ctx: WindowCtx): Promise<boolean> {
  if (ctx.busy || isAsking(ctx.win)) return false;
  ctx.busy = true;
  try {
    const ok = await confirmCloseSession(ctx);
    if (ok) sendEvent(ctx, 'session-closed', null);
    return ok;
  } finally {
    ctx.busy = false;
  }
}

// ---------------------------------------------------------------------------
// 打开 / 新建 的路由：决定在哪个窗口里进行
// ---------------------------------------------------------------------------

export function findCtxByPath(path: string): WindowCtx | null {
  const target = canonicalPath(path);
  for (const ctx of contexts.values()) {
    if (ctx.session && canonicalPath(ctx.session.path) === target) return ctx;
  }
  return null;
}

/**
 * 找一个可以拿来打开 / 新建文件的空窗口。
 * own：用户就是在这个窗口里发起的（点了它的“打开文件”、它的菜单）——只要它没开着文件就用它，
 *      哪怕它正显示着另一个文件的密码框（用户改主意了，换成新选的这个）。
 * 其他情况（在访达里双击文件等）：正在等用户输密码的窗口不算空——否则一次双击两个文件，
 *      第二个会把第一个的密码框顶掉，第一个文件就这么没了下文。
 */
function idleCtx(own?: WindowCtx | null): WindowCtx | null {
  const free = (c: WindowCtx): boolean => !c.session && !c.busy && !c.win.isDestroyed();
  if (own && free(own)) return own;
  return [...contexts.values()].find((c) => free(c) && c.offer === null) ?? null;
}

/** 界面告诉主进程：这个密码框被用户关掉了（或者根本没显示出来），窗口又空出来了。 */
export function releaseOffer(ctx: WindowCtx, { kind, path }: Offer): void {
  if (ctx.offer?.kind === kind && ctx.offer.path === path) ctx.offer = null;
}

/** 让 target（没有就新开一个窗口）为这个文件显示密码框。界面还没准备好的话，它启动时会来取（见 ipc.ts 的 boot）。 */
function makeOffer(target: WindowCtx | null, offer: Offer): void {
  if (!target) {
    createWindow({ offer });
    return;
  }
  focusWindow(target.win);
  target.offer = offer;
  if (target.ready) sendEvent(target, 'offer', offer);
}

/**
 * 请求打开某个文件：已经开着就切过去；否则找一个空窗口（或新开一个）让用户输入密码。
 * own：发起这次打开的窗口（见 idleCtx）；来自系统的请求不传。
 */
export function requestOpen(path: string, own?: WindowCtx | null): void {
  const full = resolve(path);
  const existing = findCtxByPath(full);
  if (existing) {
    focusWindow(existing.win);
    return;
  }
  if (isInAppData(full, deps.baseEnv)) {
    // 不必等用户输完密码才告诉他（FileSession 里还有一道同样的检查兜底）。
    void showMessage(own && !own.win.isDestroyed() ? own.win : null, {
      type: 'info',
      message: t().mainDialogs.backupFile,
      detail: t().mainDialogs.backupFileDetail,
      buttons: [t().common.ok],
    });
    return;
  }
  // 已经有窗口在等用户输入这个文件的密码：切到它那里（顺便再提醒它一次），不开第二个密码框。
  const waiting = [...contexts.values()].find((c) => !c.session && !c.busy && !c.win.isDestroyed() && c.offer?.kind === 'open' && c.offer.path === full);
  makeOffer(waiting ?? idleCtx(own), { kind: 'open', path: full });
}

export function requestCreate(path: string, own?: WindowCtx | null): void {
  makeOffer(idleCtx(own), { kind: 'create', path: resolve(path) });
}

/** 程序即将结束：尽力把所有窗口里未保存的改动留在恢复数据里。 */
export async function preserveAllSessions(): Promise<void> {
  await Promise.all(
    [...contexts.values()].map(async (ctx) => {
      try {
        await ctx.session?.flushJournal();
      } catch (err) {
        logError('journal.final', err);
      }
    }),
  );
}
