/** 有流程的操作：打开、保存、关闭、切换文章、检索、管理类别标签…… */

import type { Command, ConfirmOptions } from '../../shared/api';
import type { ImageInfo } from '../../shared/assets';
import type { ExportRequest } from '../../shared/export';
import { getLang, setLang, t, type Lang, type Messages } from '../../shared/i18n';
import { isHref, toHref } from '../../shared/link';
import type { SearchOptions } from '../../shared/search';
import { formatStampDate, toLocalStamp } from '../../shared/time';
import type { ArticlePatch, Change, ChatOp, CiteStyle, DocJson, Offer, OpenResult, Prefs, SaveResult, SessionState, Stars, TableOp } from '../../shared/types';
import { api, bridge, errorCode, errorMessage, reportError } from './api';
import { citedCounts, citingOf } from './cited';
import { matchesFilter, matchesTime, sortArticles, type Nav, type TimeSel } from './derive';
import { linesOf, type ShotRow } from './chatShot';
import { NEW_CHAT } from './editor/chat';
import { brief, refreshCitations, type CiteSource } from './editor/citation';
import { controller, type ToggleCommand } from './editor/controller';
import { recheckImages } from './editor/image';
import { measureImage } from './editor/images';
import { fieldUndo, inNativeField, inTitleOrNote } from './fieldHistory';
import { applyDocumentLang } from './i18n';
import { imageBytesOf } from './readShot';
import {
  applyChange,
  citeTarget,
  clearSession,
  closeDialog,
  getState,
  loadSession,
  openDialog,
  pushCiteLeap,
  replaceSessionData,
  setState,
  toast,
  useStore,
  type AppState,
  type BusyKind,
  type CitedList,
  type PromptText,
} from './store';

export const ZOOM_STEPS = [50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/** 文章列表当前显示的顺序（由列表组件维护），用来在删除后选中相邻的一篇。 */
export const visibleIds: { current: string[] } = { current: [] };

/** 标题框、“搜索所有文章”的输入框：画出它们的组件挂在这里。 */
export const titleInput: { current: HTMLInputElement | null } = { current: null };
export const searchInput: { current: HTMLInputElement | null } = { current: null };

function focusInput({ current }: typeof titleInput): void {
  current?.focus();
  current?.select();
}

/** 把输入焦点放到标题或正文。等到下一帧：刚打开的文章这时才画好。 */
function requestFocus(target: 'title' | 'body'): void {
  requestAnimationFrame(() => (target === 'title' ? focusInput(titleInput) : controller.focus()));
}

/** 操作失败：提示条写“某某失败：原因”（what 指明是哪一种操作，见 i18n 的 actions.failed）。 */
function fail(what: keyof Messages['actions']['failed'], err: unknown): void {
  if (errorCode(err) === 'CANCELLED') return;
  if (errorCode(err) === null) reportError('action', err);
  const m = t();
  toast(m.common.colon(m.actions.failed[what], errorMessage(err)), 'error');
}

/** 问一句“确定吗”。yes 是照办的那个按钮上写的字；默认停在“取消”上，直接按回车等于没答应。 */
async function ask(message: string, detail: string, yes: string, opts: Pick<ConfirmOptions, 'type' | 'defaultId'> = {}): Promise<boolean> {
  const buttons = [yes, t().common.cancel];
  return (await api.confirm({ type: 'warning', message, detail, buttons, defaultId: 1, cancelId: 1, ...opts })) === 0;
}

/** “无标题”文章在提示里的叫法。 */
function titleOf(title: string | undefined): string {
  return title || t().common.untitled;
}

// ---------------------------------------------------------------------------
// 启动
// ---------------------------------------------------------------------------

export async function bootApp(): Promise<void> {
  controller.connect(
    (change) => {
      applyChange(change);
      scheduleSearch(400);
    },
    (message) => toast(message, 'warn'),
    (title) => {
      // 标题被程序换了（恢复历史版本，或者撤销 / 重做那一步）：标题框跟着变
      if (getState().currentId === controller.articleId) setState({ titleDraft: title });
    },
  );
  controller.connectCitations(citeTarget, (cite, after) => void followCitation(cite, after));
  controller.connectLinks((href) => void openLink(href));
  controller.connectFigures(
    (files, at) => insertImageFiles(files, at),
    (spec) => void api.contextMenu(spec).catch(() => undefined),
  );
  // 引用显示的是别的文章的标题和日期：那些文章有了变化（改标题、改日期、进出回收站、被永久删除），页面上的引用跟着重画。
  useStore.subscribe((s, prev) => {
    if (s.articles !== prev.articles) refreshCitations();
    if (s.prefs.showNotes !== prev.prefs.showNotes) controller.showNotes(s.prefs.showNotes);
  });

  bridge.on('command', (cmd) => void runCommand(cmd));
  bridge.on('offer', askPassword);
  bridge.on('session-info', (info) => {
    if (getState().info) setState({ info });
  });
  bridge.on('flush', (token) => {
    // 手上的先交。还有图片正在放的（placing），等它们放进正文再交一次：图片一放进去就是未保存的修改，主进程会照常询问。
    // 交完之后顺便告诉主进程：手里是否还有怎么也交不出去的修改（关闭之前它要据此提醒用户）。
    void controller
      .flush()
      .then(() => placing)
      .then(() => controller.flush())
      .finally(() => bridge.flushDone(token, controller.hasUnsynced));
  });
  bridge.on('closing', setClosing);
  bridge.on('session-closed', () => void leaveSession());
  bridge.on('notice', (n) => toast(n.message, n.level, 12_000)); // 都是长句，四秒读不完
  bridge.on('language', (lang) => showLanguage(lang));

  const boot = await api.boot();
  // 还没选过语言（这台电脑上第一次打开）：先按系统语言显示，并请用户选（见 App.tsx 的语言选择页）。
  // 这期间来的“打开文件”之类的请求照常记下，选完语言才显示出来。
  showLanguage(boot.language ?? boot.systemLanguage, false);
  setState({
    chooseLanguage: boot.language === null,
    systemLanguage: boot.systemLanguage,
    platform: boot.platform,
    appVersion: boot.appVersion,
    testMode: boot.testMode,
    prefs: boot.prefs,
    recentFiles: boot.recentFiles,
  });
  if (boot.session) {
    // 界面重新加载（例如界面进程崩溃后）：文件仍在主进程里开着，直接回到现场。
    controller.reset();
    loadSession(boot.session, boot.recovery);
    if (!boot.recovery) await selectInitial();
    return;
  }
  setState({ phase: 'welcome' });
  if (boot.offer) askPassword(boot.offer);
  else if (boot.pendingInfo) openDialog({ kind: boot.pendingInfo });
}

/** 这个窗口换成某种语言显示。done：语言已经选定（关掉语言选择页）。 */
function showLanguage(lang: Lang, done = true): void {
  if (lang !== getLang()) {
    setLang(lang); // 用到文案的组件随之重画（见 i18n.tsx 的 useT）
    controller.relabel();
    // 被引列表里各处引用显示的字，是主进程写好交过来的：重新取
    const { dialog } = getState();
    if (dialog?.kind === 'cited') void openCited(dialog.list);
  }
  applyDocumentLang(getLang());
  if (done && getState().chooseLanguage) setState({ chooseLanguage: false });
}

/**
 * 用户选了一种界面语言（语言选择页、欢迎页上的切换）。这个窗口马上换过去；
 * 记进本机配置、换菜单、通知别的窗口由主进程做（它也会给这个窗口发一次 language 事件，重复无妨）。
 */
export async function chooseLanguage(lang: Lang): Promise<void> {
  showLanguage(lang);
  try {
    await api.setLanguage(lang);
  } catch {
    toast(t().language.saveFailed, 'warn');
  }
}

async function refreshRecent(): Promise<void> {
  try {
    const boot = await api.boot();
    setState({ recentFiles: boot.recentFiles });
  } catch {
    /* 无关紧要 */
  }
}

/** 最近一次改偏好的请求是第几个。 */
let prefsRequest = 0;

/**
 * 改界面偏好：这个窗口马上按新的来，同时交给主进程记下。
 * 主进程的答复是它那边整份偏好；只认最近一次请求的答复——连着改两次时，
 * 第一次的答复到的时候第二次已经改完了，照它写回去会让界面先退回旧值、再跳回来。
 */
export function updatePrefs(patch: Partial<Prefs>): void {
  setState((s) => ({ prefs: { ...s.prefs, ...patch } }));
  const request = ++prefsRequest;
  api.setPrefs(patch).then(
    (prefs) => {
      if (request === prefsRequest) setState({ prefs });
    },
    () => undefined,
  );
}

// ---------------------------------------------------------------------------
// 打开 / 新建 / 关闭文件
// ---------------------------------------------------------------------------

function askPassword(offer: Offer): void {
  if (getState().phase === 'workspace') {
    void api.releaseOffer(offer).catch(() => undefined); // 这个窗口已经开着文件：不接
    return;
  }
  openDialog({ kind: `password-${offer.kind}`, path: offer.path });
}

async function enterSession(result: OpenResult): Promise<void> {
  controller.reset();
  loadSession(result.state, result.recovery);
  void refreshRecent();
  if (!result.recovery) await selectInitial();
}

/** 由密码对话框调用。出错时抛出，由对话框显示。 */
export async function submitOpen(path: string, password: string): Promise<void> {
  await enterSession(await api.openFile(path, password));
}

export async function submitCreate(path: string, password: string): Promise<void> {
  await enterSession(await api.createFile(path, password));
}

export async function submitChangePassword(oldPassword: string, newPassword: string): Promise<void> {
  const cleared = await api.changePassword(oldPassword, newPassword);
  closeDialog();
  const m = t();
  if (cleared) {
    toast(m.actions.passwordChanged);
    return;
  }
  // 旧密码还打得开没删掉的那几份备份：这句话要等用户看过才算数，一晃就没的提示条不行；顺便带他去删。
  const buttons = [m.about.openBackups, m.common.ok];
  const choice = await api.confirm({ type: 'warning', message: m.actions.oldBackupsLeft, detail: m.actions.oldBackupsLeftDetail, buttons, defaultId: 0, cancelId: 1 });
  if (choice === 0) await api.showBackups();
}

/** 页面现在因为哪几件事锁着（store.busy 是其中最后来的那件）。两件可以同时有：都做完了才解锁。 */
const locks = new Set<BusyKind>();

function lockPage(kind: BusyKind, on: boolean): void {
  if (on) locks.add(kind);
  else locks.delete(kind);
  setState({ busy: [...locks].at(-1) ?? null });
}

/** 主进程说要关之前，输入焦点在哪儿。 */
let focusBeforeClosing: HTMLElement | null = null;

/**
 * 主进程说这个文件（窗口）马上要关了；on 是 false：又不关了（收上去的修改得先问要不要保存）。
 * 从它收完最后的修改到真的关掉还有一小会儿，这期间打的字谁也收不到，所以页面先锁住：焦点和光标都收起来，它接着来收的就是全部了。
 */
function setClosing(on: boolean): void {
  if (on) {
    focusBeforeClosing = document.activeElement as HTMLElement | null;
    controller.finishNote(); // 批注写到哪儿算哪儿：不然焦点一走，删空了的那条会弹出来问要不要删
    releaseFocus();
  }
  lockPage('closing', on);
  if (on) return;
  // 不关了：光标放回原处（等页面解了锁）
  const back = focusBeforeClosing;
  setTimeout(() => (back?.closest('.jp-doc') ? controller.focus() : back?.focus()), 0);
}

async function leaveSession(): Promise<void> {
  lockPage('closing', false);
  controller.reset();
  clearSession();
  await refreshRecent();
}

export async function closeFile(): Promise<void> {
  if (!getState().info) return;
  try {
    await controller.flush();
    await api.closeFile(); // 真的关闭时主进程会发 session-closed
  } catch (err) {
    fail('closeFile', err);
  }
}

export async function removeRecent(path: string): Promise<void> {
  try {
    setState({ recentFiles: await api.removeRecent(path) });
  } catch {
    /* 无关紧要 */
  }
}

// ---------------------------------------------------------------------------
// 保存
// ---------------------------------------------------------------------------

/**
 * 把要存的交给主进程：正在写的那条批注也算上。撤销历史在这一刻断开，这之后打的字另起一步——
 * 写盘要一会儿，等它写完再断的话，这期间接着打的字已经和存进去的并成了一步，按一次撤销就越过了刚存的内容。
 */
function handOverToSave(): Promise<void> {
  controller.keepNote();
  const sent = controller.flush();
  controller.closeUndoGroup();
  return sent;
}

function applySaveResult(result: SaveResult): void {
  applyChange({ info: result.info, articles: result.articles, categories: result.categories, tags: result.tags });
  setState({ savedFlashAt: Date.now() });
  void recheckImages();
}

/**
 * 有文章的修改一直没能交给主进程时，“保存”存不进这部分内容。
 * 不能装作没事：说清楚，让用户决定是先存其余的，还是先回去处理。
 */
async function confirmSaveWithoutUnsynced(): Promise<boolean> {
  if (!controller.hasUnsynced) return true;
  const ids = controller.unsyncedIds();
  const first = getState().articles.get(ids[0] ?? '');
  const m = t().actions;
  return ask(m.unsyncedSave, m.unsyncedSaveDetail(m.unsyncedWhich(titleOf(first?.title), ids.length)), m.saveTheRest);
}

/** 保存进行中又按了一次保存：等这一次存完，紧接着再存一次，把期间新写的也存进去。 */
let saveAgain = false;
/**
 * 正在进行的保存（连同“存完再存一次”的那一轮、另存为），以及它最后成没成。没有保存在进行时是 null。
 * “放弃未保存的修改”要等它有了结果才能动手。
 */
let saveInFlight: Promise<boolean> | null = null;

function trackSave(run: Promise<boolean>): Promise<boolean> {
  saveInFlight = run;
  const clear = (): void => {
    if (saveInFlight === run) saveInFlight = null;
  };
  run.then(clear, clear);
  return run;
}

export function saveFile(): Promise<boolean> {
  const s = getState();
  if (!s.info || s.recovery) return Promise.resolve(false);
  if (s.saving) {
    saveAgain = true;
    return Promise.resolve(false);
  }
  return trackSave(runSave());
}

async function runSave(): Promise<boolean> {
  setState({ saving: true });
  try {
    for (;;) {
      saveAgain = false;
      await handOverToSave();
      if (!(await confirmSaveWithoutUnsynced())) return false;
      applySaveResult(await api.save());
      if (!saveAgain) return true;
    }
  } catch (err) {
    // 需要用户知道的失败，主进程已经用对话框说明过了。
    if (errorCode(err) !== 'CANCELLED') fail('save', err);
    return false;
  } finally {
    saveAgain = false;
    setState({ saving: false });
  }
}

async function saveFileAs(): Promise<void> {
  const s = getState();
  if (!s.info || s.saving || s.recovery) return;
  await trackSave(runSaveAs());
}

/** 返回 false 表示出了错（用户自己取消不算）。 */
async function runSaveAs(): Promise<boolean> {
  setState({ saving: true });
  try {
    await handOverToSave();
    if (!(await confirmSaveWithoutUnsynced())) return true;
    const result = await api.saveAs();
    if (result) {
      applySaveResult(result);
      void refreshRecent();
      toast(t().actions.savedAs(result.info.name));
      // 写新文件的这会儿又按过保存：接着存一次（存进新文件），把这期间写的也存进去。没另存成的（取消了、出了错）不接着存。
      if (saveAgain) return await runSave();
    }
    return true;
  } catch (err) {
    fail('saveAs', err);
    return false;
  } finally {
    saveAgain = false;
    setState({ saving: false });
  }
}

export async function revertFile(): Promise<void> {
  const s = getState();
  if (!s.info || s.recovery || s.busy !== null) return;
  await controller.flush();
  if (!getState().info?.dirty && !controller.hasUnsynced) {
    toast(t().actions.nothingToRevert);
    return;
  }
  const m = t().actions;
  if (!(await ask(m.revertQuestion, m.revertDetail, m.revertButton))) return;
  if (getState().busy !== null || !getState().info) return;
  // 先把屏幕清空、整个页面锁住，再去请主进程还原。这一来一回可能不短（主进程会等正在进行的保存写完），
  // 期间不能留着可以打字的东西，也不能让人把哪篇文章点回屏幕上——那时取到的还是“还原之前”的内容：
  // 它会留在屏幕上，再敲一个字，整篇（连同刚放弃的部分）就又同步回主进程，等于白还原。
  const keep = getState().currentId;
  // 页面一锁住，输入焦点就没了：原来光标在正文里的话，做完之后把它放回去。
  const wasWriting = typeof document !== 'undefined' && !!document.activeElement?.closest?.('.jp-doc');
  lockPage('reverting', true);
  /** 什么都没动就收场（屏幕上还是原来那一篇）：解锁之后把光标放回正文。 */
  const leaveAsIs = (): void => {
    if (wasWriting) setTimeout(() => requestFocus('body'), 0);
  };
  try {
    // 有保存正在进行（包括“存完紧接着再存一次”的那一轮）：等它们全部有了结果再动手。
    // 用户按过保存的内容要先落进文件，“上次保存的样子”才是他以为的那个样子——
    // 不等的话，第二次按保存之前写的那一段会排在“放弃”后面，被悄悄丢掉。
    // 保存要是没成，就什么都不放弃，屏幕也不清：有些内容（没能同步过去的）可能只在这个窗口里。
    while (saveInFlight) {
      if (!(await saveInFlight)) {
        toast(t().actions.revertRefused, 'warn');
        return leaveAsIs();
      }
    }
    if (!getState().info) return;
    await controller.flush();
    if (!getState().info?.dirty && !controller.hasUnsynced) {
      toast(t().actions.nothingLeftToRevert);
      return leaveAsIs();
    }
    await controller.settled();
    controller.reset();
    setState({ currentId: null, titleDraft: '', findSeed: null });
    try {
      replaceSessionData(await api.revert());
      scheduleSearch(0);
      toast(t().actions.reverted);
    } catch (err) {
      // 文件在这期间被关掉了（窗口正在关闭）：没有什么可还原的，也不必报错。
      if (errorCode(err) !== 'NO_SESSION') fail('revert', err);
    }
    // 不论成败，屏幕上的内容都重新从主进程取；等待期间不管屏幕上出现过什么，都不算数。
    controller.reset();
    setState({ currentId: null, titleDraft: '', findSeed: null });
  } finally {
    lockPage('reverting', false);
  }
  if (!getState().info) return;
  if (keep && getState().articles.has(keep)) await selectArticle(keep, wasWriting ? { focus: 'body' } : {});
  else await selectInitial();
}

// ---------------------------------------------------------------------------
// 导出
// ---------------------------------------------------------------------------

/** 导出哪些：屏幕上这一篇、列表里现在列着的这些、文件里的全部（回收站里的不算）。 */
export type ExportScope = 'entry' | 'list' | 'all';

/** 要导出的文章，顺序和列表里的一样。 */
export function exportIds(scope: ExportScope): string[] {
  const { currentId, articles, prefs } = getState();
  if (scope === 'entry') return currentId ? [currentId] : [];
  if (scope === 'list') return visibleIds.current;
  const all = [...articles.values()].filter((a) => a.deletedAt === null);
  return sortArticles(all, prefs.sortKey, prefs.sortDesc).map((a) => a.id);
}

/** 由“导出”对话框调用。返回为什么没有导出（选位置时又取消了的，不必说：空的）；导出好了是 null。 */
export async function submitExport(scope: ExportScope, options: Omit<ExportRequest, 'ids'>): Promise<string | null> {
  controller.keepNote();
  await controller.flush();
  const ids = exportIds(scope);
  if (ids.some((id) => controller.isUnsynced(id))) return t().export.unsynced;
  try {
    const name = await api.exportArticles({ ids, ...options });
    if (name === null) return '';
    closeDialog();
    toast(t().export.done(ids.length, name));
    return null;
  } catch (err) {
    return errorCode(err) === 'BAD_PASSWORD' ? t().password.wrong : errorMessage(err);
  }
}

// ---------------------------------------------------------------------------
// 崩溃恢复
// ---------------------------------------------------------------------------

export async function applyRecovery(): Promise<void> {
  try {
    const { state: session, skipped } = await api.applyRecovery();
    setState({ recovery: null, dialog: null });
    controller.reset();
    replaceSessionData(session);
    // 打开崩溃前最后在写的那篇
    const latest = [...getState().articles.values()]
      .filter((a) => a.dirty && a.deletedAt === null)
      .sort((a, b) => b.editedAt - a.editedAt)[0];
    if (latest) await selectArticle(latest.id);
    else await selectInitial();
    toast(t().actions.recovered, 'info', 8000);
    if (skipped > 0) toast(t().actions.recoverySkipped(skipped), 'warn', 12000);
  } catch (err) {
    fail('recover', err);
  }
}

export async function discardRecovery(): Promise<void> {
  const m = t().actions;
  if (!(await ask(m.discardRecoveryQuestion, m.discardRecoveryDetail, m.discard))) return;
  try {
    await api.discardRecovery();
    setState({ recovery: null, dialog: null });
    await selectInitial();
  } catch (err) {
    fail('generic', err);
  }
}

// ---------------------------------------------------------------------------
// 选择与新建文章
// ---------------------------------------------------------------------------

let selectSeq = 0;
/** 正在打开途中（内容还没到）的那篇文章。 */
let selectingId: string | null = null;

async function selectInitial(): Promise<void> {
  const s = getState();
  const list = sortArticles(
    [...s.articles.values()].filter((a) => a.deletedAt === null),
    s.prefs.sortKey,
    s.prefs.sortDesc,
  );
  await selectArticle(list[0]?.id ?? null);
}

/** 这篇文章已经不存在了：界面上关于它的状态一并清掉（它正在屏幕上的话，屏幕清空）。 */
function dropArticle(id: string): void {
  controller.forget(id);
  if (getState().currentId === id) setState({ currentId: null, titleDraft: '', findSeed: null });
}

/**
 * 新建后什么都没写就离开的文章，悄悄清掉，免得留下一堆空文章。
 * “是不是空白”由主进程按它手里的内容判断，而不是看界面这边可能已经过时的字数：
 * 离开之前刚敲的字是先发过去的，它们一到，这篇就不再是空白草稿，这里的请求自然落空。
 */
async function discardIfBlankDraft(id: string): Promise<void> {
  if (!getState().articles.get(id)?.isNew) return;
  await controller.settled();
  // 它有内容没能同步过去：主进程以为它是空的，其实不是。留着。
  if (controller.isUnsynced(id)) return;
  // 用户又点回了它（已经在屏幕上，或者正在打开）：留着。
  if (controller.articleId === id || selectingId === id) return;
  try {
    const change = await api.discardBlankDraft(id);
    applyChange(change);
    if (change.removedIds?.includes(id)) dropArticle(id);
  } catch {
    /* 清不掉也没关系 */
  }
}

/**
 * 切换到另一篇文章（id 为 null 表示什么都不显示）。
 *
 * 界面上的“当前文章”（列表高亮、标题框）和编辑器是一起换的：向主进程要内容的那一小段时间里，
 * 屏幕上仍然完整地显示原来那篇，敲的字（标题也好、正文也好）都算它的。
 * 所以任何时候都有：store.currentId === controller.articleId。
 */
export async function selectArticle(id: string | null, opts: { focus?: 'title' | 'body'; viaCitation?: boolean } = {}): Promise<void> {
  if (id !== null && !getState().articles.has(id)) return;
  // 正在“放弃未保存的修改”：此刻主进程里的内容马上就要作废，不能拿来显示（做完之后会重新选中）。
  if (getState().busy !== null) return;
  const seq = ++selectSeq;
  const prevId = controller.articleId;
  selectingId = id;
  let shown: boolean;
  try {
    shown = await controller.open(id, () => {
      const st = getState();
      setState({
        currentId: id,
        titleDraft: controller.title,
        findSeed: null,
        // 某一篇文章的“历史版本”、要往里面写链接（聊天记录）的对话框，不该留在另一篇文章上面。
        dialog: st.dialog && 'articleId' in st.dialog && st.dialog.articleId !== id ? null : st.dialog,
        // 自己走回了“返回”要去的那篇文章：已经回来了，这一步不用再留着。（顺着引用跳、按“返回”时由它们自己记。）
        citeTrail: !opts.viaCitation && st.citeTrail.at(-1)?.articleId === id ? st.citeTrail.slice(0, -1) : st.citeTrail,
      });
    });
  } catch (err) {
    // 没打开成：屏幕上还是原来那一篇，什么都没动。
    if (seq !== selectSeq) return;
    selectingId = null;
    // 点下去的瞬间它正好被清掉了（离开空白草稿之后马上又点它）：列表里已经没有它，不必报错。
    if (errorCode(err) === 'NOT_FOUND' && id !== null && !getState().articles.has(id)) return;
    // 文件在这期间被关掉了：界面已经（或者马上就要）回到欢迎页，同样不必报错。
    if (errorCode(err) === 'NO_SESSION' && !getState().info) return;
    fail('openArticle', err);
    return;
  }
  if (seq === selectSeq) selectingId = null;
  if (!shown) {
    // 被后来的操作取代了。如果目标是刚新建、还没来得及显示的空白草稿，别让它留在列表里。
    if (id !== null) await discardIfBlankDraft(id);
    return;
  }
  if (getState().currentId !== id) setState({ currentId: id, titleDraft: controller.title, findSeed: null });
  if (opts.focus && seq === selectSeq) requestFocus(opts.focus);
  if (prevId && prevId !== id) await discardIfBlankDraft(prevId);
}

/** 标题输入框的内容变化。 */
export function changeTitle(title: string): void {
  const s = getState();
  if (!s.currentId || controller.articleId !== s.currentId) return;
  // 回收站里的文章只能看（标题框本来就是灰的，这里再把一道关）；正在被删除的也一样。
  if (s.recovery || s.articles.get(s.currentId)?.deletedAt !== null || removing.has(s.currentId)) return;
  setState({ titleDraft: title });
  controller.setTitle(title);
}

/** 打开一篇“修改没能存进后台”的文章（打开它时界面会再试着交一次）。 */
export async function showUnsynced(): Promise<void> {
  const id = controller.unsyncedIds().find((x) => x !== controller.articleId && getState().articles.has(x));
  if (!id) return;
  const meta = getState().articles.get(id);
  // 它可能不在当前的筛选结果里（例如在回收站）：切到看得见它的那个视图
  if (meta) showWhole(meta.deletedAt !== null ? 'trash' : 'all');
  await selectArticle(id);
}

/**
 * 把当前文章恢复成它的某个历史版本（正文和标题）。这是一步普通的编辑：可以撤销，也要保存才写入文件。
 * 只有当屏幕上正是这篇文章、而且它现在可以编辑时才动手——历史版本绝不能写到别的文章里去。
 */
export function restoreVersion(articleId: string, version: { title: string; doc: DocJson }): boolean {
  const s = getState();
  if (
    s.currentId !== articleId ||
    controller.articleId !== articleId ||
    removing.has(articleId) ||
    !controller.replaceContent(version.doc, version.title) // 标题跟着正文一起换；撤销时也一起回去
  ) {
    toast(t().actions.restoreRefused, 'warn');
    return false;
  }
  toast(t().actions.restoredVersion, 'info', 7000);
  // 恢复是正文里的一步，接下来要做的（撤销它、接着改）也都在正文里：把光标放进正文。
  // 不然对话框关掉之后焦点回到原处——如果那是标题框，按撤销就只会去撤销标题框自己的输入，什么都不发生。
  requestFocus('body');
  return true;
}

/** 把输入焦点从它现在所在的输入框 / 编辑器上拿走。 */
function releaseFocus(): void {
  if (typeof document === 'undefined') return;
  const el = document.activeElement as { blur?: () => void } | null;
  if (el && el !== document.body && typeof el.blur === 'function') el.blur();
  // 光标（选区）也一并收起来：输入法上屏的文字是插进选区里的，并不看焦点在哪儿。
  if (typeof window !== 'undefined') window.getSelection?.()?.removeAllRanges();
}

async function createIn(categoryId: string): Promise<void> {
  const s = getState();
  // 按下“新建”之后敲的字是想写进新文章的。新文章显示出来之前的这一小会儿（通常几毫秒，主进程正忙时更久），
  // 先把焦点从原来那篇上拿走：这几个字宁可不接，也不能落进原来那篇里。新文章一显示，焦点就进它的标题框。
  releaseFocus();
  try {
    // 在某些标签的筛选下新建：直接带上这些标签，这样新文章不会一建好就从列表里消失。
    const tagIds = s.tagFilter.length > 0 && (s.tagMode === 'all' || s.tagFilter.length === 1) ? s.tagFilter : [];
    const change = await api.createArticle({ categoryId, tagIds });
    applyChange(change);
    const meta = change.articles?.[0];
    if (!meta) return;
    if (getState().busy !== null) {
      // 新建的请求还在路上时，用户确认了“放弃未保存的修改”：这篇空白文章不会被显示出来，别让它留在列表里。
      await discardIfBlankDraft(meta.id);
      return;
    }
    const nav: Nav =
      s.nav.kind === 'trash' || s.nav.kind === 'noted' || (s.nav.kind === 'category' && s.nav.id !== categoryId) ? { kind: 'all' } : s.nav;
    setState({
      lastCategoryId: categoryId,
      nav,
      query: '',
      search: null,
      timeSel: matchesTime(toLocalStamp(Date.now()), s.timeSel) ? s.timeSel : null,
      tagFilter: tagIds.length ? s.tagFilter : [],
      // 新文章总是没有星，不会因为正在看三颗星的就给它标上：那是写完之后的评价。
      starFilter: s.starFilter.includes(0) ? s.starFilter : [],
    });
    await selectArticle(meta.id, { focus: 'title' });
  } catch (err) {
    fail('newArticle', err);
    // 焦点一开始就被拿走了（见上）：没建成的话，把它还给屏幕上原来那篇，免得用户对着一个哪儿都没有焦点的窗口打字。
    if (getState().currentId !== null && controller.articleId === getState().currentId) requestFocus('body');
  }
}

export async function newArticle(): Promise<void> {
  const s = getState();
  if (!s.info || s.recovery || s.busy !== null) return;
  const exists = (id: string | null | undefined): id is string => !!id && s.categories.some((c) => c.id === id);
  const current = s.currentId ? s.articles.get(s.currentId) : undefined;
  const categoryId = [
    s.nav.kind === 'category' ? s.nav.id : null,
    s.lastCategoryId,
    current?.deletedAt === null ? current.categoryId : null,
    s.categories[0]?.id,
  ].find(exists);

  if (categoryId) {
    await createIn(categoryId);
    return;
  }
  // 文件里还没有任何类别：每篇文章必须属于一个类别，所以先建一个。
  promptNew('firstCategory', (id) => void createIn(id));
}

// ---------------------------------------------------------------------------
// 引用
// ---------------------------------------------------------------------------

/** 提示里怎么称呼一篇文章：有标题用标题，没有就说是哪一天的那篇。 */
export function citeName(id: string, title?: string): string {
  const meta = getState().articles.get(id);
  return t().cite.entryName(title ?? meta?.title ?? '', meta ? formatStampDate(meta.inherent, false) : '');
}

/**
 * 复制为引用：记下屏幕上这篇文章——正文里选中了一段话，引的就是这段话；没有选中，引的是整篇文章。
 * 之后把光标放到要引用它的地方（通常在另一篇文章里），用“粘贴引用”插入。只读的文章也可以引。
 */
export function copyCitation(): void {
  const id = getState().currentId;
  if (id === null || controller.articleId !== id) return;
  const m = t().cite;
  // 焦点在标题框、搜索框里时，正文里的选区在屏幕上是看不见的：不按它来，引整篇文章。
  const result = controller.copyCitation(inNativeField());
  if (result === 'empty') toast(m.nothingToCite);
  else if (result !== 'none') {
    const name = citeName(id, controller.title);
    toast(result === 'passage' ? m.copiedPassage(name) : m.copiedEntry(name), 'info', 7000);
  }
}

/** 粘贴引用：把复制的那一处插到光标所在的地方，显示成上次选的那种样子。 */
export function pasteCitation(): void {
  const s = getState();
  if (s.currentId === null || controller.articleId !== s.currentId) return;
  // 还没复制过就粘贴：什么都不会发生，说一声怎么用。（只读的文章本来就改不了，不用说。）
  // 复制之后被引的那篇文章没了的话，复制的引用也跟着作废（见 EditorController.forget），这里同样是“没有可粘贴的”。
  if (controller.pasteCitation({ show: s.prefs.citeShow, paren: s.prefs.citeParen }) === 'nothing') toast(t().cite.nothingCopied, 'info', 8000);
}

/**
 * 选了一种显示方式：光标挨着（或选中）的引用马上换过去，同时记成偏好——以后新插入的引用也用这一种。
 */
export function setCiteStyle(patch: Partial<CiteStyle>): void {
  controller.setCiteStyle(patch);
  const { citeShow, citeParen } = getState().prefs;
  const prefs: Partial<Prefs> = {};
  if (patch.show !== undefined && patch.show !== citeShow) prefs.citeShow = patch.show;
  if (patch.paren !== undefined && patch.paren !== citeParen) prefs.citeParen = patch.paren;
  if (Object.keys(prefs).length > 0) updatePrefs(prefs);
}

/** 要去的这篇文章不在列表现在显示的范围里（别的类别、回收站，或者被筛选、检索挡掉了）：换到看得见它的那个视图。 */
function revealInList(id: string): void {
  const s = getState();
  const meta = s.articles.get(id);
  if (!meta) return;
  const listed = currentFilterMatches(id) && (!s.query || (s.search?.hits.some((h) => h.id === id) ?? false));
  if (!listed) showWhole(meta.deletedAt !== null ? 'trash' : 'all');
}

/** 顺着引用（或者“返回”）走到一篇文章。返回 false 表示没走到：被后来的操作取代了，或者没打开成。 */
async function arriveAt(id: string): Promise<boolean> {
  await selectArticle(id, { viaCitation: true });
  if (getState().currentId !== id || controller.articleId !== id) return false;
  revealInList(id);
  return true;
}

/** 现在能不能顺着引用走（和菜单命令一样：有对话框开着、正在恢复、正在放弃修改时都不动）。 */
function canTravel(): boolean {
  const s = getState();
  return s.phase === 'workspace' && !s.recovery && s.busy === null && !s.dialog;
}

/**
 * 用户点了正文里的一处引用：跳到被引的文章，把被引的那段话标出来。
 * after 是这处引用后面紧挨着的位置：记下来，“返回”时光标放回这里。
 */
export async function followCitation(cite: CiteSource, after: number): Promise<void> {
  const from = getState().currentId;
  if (!canTravel() || from === null || controller.articleId !== from) return;
  if (!getState().articles.has(cite.target)) {
    toast(t().cite.followMissing);
    return;
  }
  if (!(await arriveAt(cite.target))) return;
  pushCiteLeap({ articleId: from, pos: after });
  if (!controller.showPassage(cite)) toast(t().cite.passageGone, 'info', 7000);
}

/**
 * 打开一篇文章的被引列表。在哪儿引用了它要问主进程，取来了再打开：对话框一出来就是完整的，不会先矮着、又长高一截。
 */
export async function openCited(list: CitedList): Promise<void> {
  const seq = selectSeq;
  const { dialog } = getState();
  try {
    await controller.flush(); // 屏幕上这篇里刚粘贴、刚删掉的引用也算数
    const ids = citingOf(getState().articles.values(), list.articleId).map((a) => a.id);
    const places = await api.getCitePlaces(list.articleId, ids);
    const now = getState();
    // 等的这一会儿用户点了别的文章、打开了别的对话框，或者这篇没有了：不再打开
    if (seq !== selectSeq || now.dialog !== dialog || now.busy !== null || !now.articles.has(list.articleId)) return;
    openDialog({ kind: 'cited', list, places: new Map(ids.map((id, i) => [id, places[i] ?? []])) });
  } catch (err) {
    fail('generic', err);
  }
}

/**
 * 在一篇文章的被引列表（list）里点了一篇文章：对话框关掉，打开它。点的是其中一处引用的话，nth 是它引用这一篇的第几处：标出来、滚到眼前。
 * 和点正文里的引用一样记下来路：“返回”回到现在这篇，列表也重新打开，停在 list 说的那一行。
 */
export async function openFromCited(list: CitedList, id: string, nth?: number): Promise<void> {
  const from = getState().currentId;
  closeDialog();
  if (!(await arriveAt(id))) return;
  // 原来屏幕上那篇已经没有了（是空白草稿，一离开就清掉了），或者本来就什么都没开着：回到列表说的那一篇
  pushCiteLeap({ articleId: from !== null && getState().articles.has(from) ? from : list.articleId, cited: list });
  if (nth !== undefined) controller.showCitation(list.articleId, nth);
  requestFocus('body');
}

/** 返回：回到最近一次顺着引用跳走之前的地方。 */
export async function citeBack(): Promise<void> {
  const trail = getState().citeTrail;
  const leap = trail.at(-1);
  if (!canTravel() || !leap) return;
  // 先把这一步拿掉：连按两次“返回”就是往回走两步。
  setState({ citeTrail: trail.slice(0, -1) });
  if (!(await arriveAt(leap.articleId))) return;
  if ('cited' in leap) {
    // 焦点先放回正文（按的是“返回”按钮的话，它马上就不在了）：对话框关掉之后，焦点回到打开它之前的地方
    controller.focus();
    await openCited(leap.cited);
    return;
  }
  controller.revealAt(leap.pos);
  // 回来是为了接着写：把输入焦点也放回正文（按的是“返回”按钮的话，焦点原本在按钮上）。
  requestFocus('body');
}

/** 不用返回了：把记下的来路清掉（“返回”那一条随之消失）。 */
export function dismissCiteTrail(): void {
  setState({ citeTrail: [] });
}

// ---------------------------------------------------------------------------
// 链接
// ---------------------------------------------------------------------------

/** 插入一处链接（edit：修改右键菜单说的那处）：打开对话框，填好了由 submitLink 写进正文。 */
export function askLink(edit: boolean): void {
  const articleId = getState().currentId;
  if (articleId === null || controller.articleId !== articleId) return;
  const now = controller.startLink(edit);
  if (!now) return;
  const { href, text } = now;
  // 那里的字本来就是网址的，不算名字：填进“网址”
  const bare = text !== null && (href === null ? isHref(text) : toHref(text) === href);
  openDialog({ kind: 'link', articleId, edit: href !== null, url: bare ? text.trim() : (href ?? ''), name: bare ? '' : text });
}

/** 对话框填好了。name 空着，显示的就是网址。返回 false：填的不是网址，什么都没做。 */
export function submitLink(url: string, name: string | null): boolean {
  const href = toHref(url);
  if (href === null) return false;
  controller.finishLink(href, name === null || name.trim() ? name : url.trim());
  closeDialog();
  // 接着写：对话框一收起，当场把焦点和光标放回正文。等到下一帧的话，紧接着用输入法打的字会落错地方
  queueMicrotask(() => controller.focus());
  return true;
}

// ---------------------------------------------------------------------------
// 从截图里取出聊天记录
// ---------------------------------------------------------------------------

/** 打开“从截图识别聊天记录”。认图上的字用的是 macOS 自带的，别的系统上没有这一项。 */
export function askChatShot(): void {
  const { currentId, platform } = getState();
  if (platform !== 'darwin' || currentId === null || controller.articleId !== currentId || !controller.getSnapshot().editable) return;
  openDialog({ kind: 'chat-shot', articleId: currentId });
}

/** 核对好了：放进正文，独立成一步撤销。 */
export function submitChatShot(name: string, rows: readonly ShotRow[]): void {
  controller.insertDialogue(name.trim(), linesOf(rows));
  closeDialog();
  queueMicrotask(() => controller.focus()); // 为什么不等到下一帧，见 submitLink
}

/** 不要了。已经认出了消息的，先问一声：改到一半的都会丢掉。 */
export async function leaveChatShot(started: boolean): Promise<void> {
  if (started) {
    const { leaveQuestion, leaveDetail, leave, stay } = t().chatShot;
    if ((await api.confirm({ message: leaveQuestion, detail: leaveDetail, buttons: [leave, stay], defaultId: 0, cancelId: 1 })) !== 0) return;
  }
  if (getState().dialog?.kind === 'chat-shot') closeDialog();
}

/** 打开一处链接：软件自己不联网，交给系统的浏览器。 */
export async function openLink(href: string): Promise<void> {
  try {
    await api.openLink(href);
  } catch (err) {
    fail('openLink', err);
  }
}

// ---------------------------------------------------------------------------
// 批注
// ---------------------------------------------------------------------------

/** 写一条批注：正文里选中了一段话，批的就是这段话；没有选中，批的是整篇。只读的文章不能写。 */
export function annotate(): void {
  const s = getState();
  if (s.currentId === null || controller.articleId !== s.currentId || !controller.getSnapshot().editable) return;
  if (!s.prefs.showNotes) updatePrefs({ showNotes: true });
  // 焦点在标题框、搜索框里时，正文里的选区在屏幕上是看不见的：不按它来，批整篇。
  controller.annotate(inNativeField());
}

/** 收起全部批注、只看原文；或者再显示出来。 */
export function toggleNotes(): void {
  updatePrefs({ showNotes: !getState().prefs.showNotes });
}

export async function deleteNote(id: string): Promise<void> {
  const articleId = controller.articleId;
  const text = controller.noteText(id);
  if (text === null) return;
  const m = t();
  if (!(await ask(m.note.deleteQuestion, m.note.deleteDetail(brief(text, 100)), m.common.delete))) return;
  // 问的时候屏幕上换了一篇文章：不能再动
  if (controller.articleId === articleId) controller.removeNote(id);
}

// ---------------------------------------------------------------------------
// 文章属性与回收站
// ---------------------------------------------------------------------------

export async function patchArticle(id: string, patch: ArticlePatch): Promise<void> {
  try {
    applyChange(await api.setArticleMeta(id, patch));
    if (patch.categoryId) setState({ lastCategoryId: patch.categoryId });
  } catch (err) {
    // 这篇文章就在这一瞬间被清掉了（刚删掉的空白草稿）：列表里已经没有它，不必报错。
    if (errorCode(err) === 'NOT_FOUND' && !getState().articles.has(id)) return;
    fail('patch', err);
  }
}

/** 上一次勾标签（见 setTag）。 */
let tagging: Promise<void> = Promise.resolve();

/**
 * 给一篇文章勾上（on）或者去掉一个标签。交给主进程的是这篇文章的全部标签，所以一个一个来：
 * 连着勾两个，后一次等前一次有了结果、照那时的标签算——不然它带的还是屏幕上那几个旧的，把前一次盖掉。
 */
export function setTag(articleId: string, tagId: string, on: boolean): Promise<void> {
  tagging = tagging.then(async () => {
    const now = getState().articles.get(articleId)?.tagIds;
    if (now && now.includes(tagId) !== on) await patchArticle(articleId, { tagIds: on ? [...now, tagId] : now.filter((x) => x !== tagId) });
  });
  return tagging;
}

function neighborOf(id: string): string | null {
  const ids = visibleIds.current;
  const i = ids.indexOf(id);
  if (i === -1) return null;
  return ids[i + 1] ?? ids[i - 1] ?? null;
}

/** 正在被删除（请求已经发出、结果还没回来）的文章。这期间它是冻结的：不接受任何输入。 */
const removing = new Set<string>();

export async function trashArticle(id: string): Promise<void> {
  const meta = getState().articles.get(id);
  if (!meta || meta.deletedAt !== null || removing.has(id)) return;
  removing.add(id);
  const onScreen = controller.articleId === id;
  // 从按下“删除”的这一刻起它就不再接受输入：否则紧接着敲的字会落进一篇正在消失的文章里
  //（空白草稿是直接清掉的，那几个字就跟着没了）。之前已经敲下、还没同步的内容照常交出去。
  if (onScreen) controller.setEditable(false);
  try {
    const next = onScreen ? neighborOf(id) : null;
    if (onScreen) await controller.flush();
    else await controller.settled();
    // 新建后什么都没写的空白草稿没必要进回收站：直接清掉（是不是空白由主进程判断）。
    let discarded = false;
    if (meta.isNew && !controller.isUnsynced(id)) {
      const change = await api.discardBlankDraft(id);
      applyChange(change);
      discarded = change.removedIds?.includes(id) ?? false;
    }
    if (discarded) dropArticle(id);
    else {
      applyChange(await api.trashArticles([id]));
      if (controller.articleId === id) controller.setEditable(false); // 回收站里的文章只能看
      toast(t().actions.trashed);
    }
    removing.delete(id);
    // 删的是屏幕上这一篇、而且用户这期间没有自己切到别处（包括已经点了另一篇、内容还在路上）：换到相邻的一篇。
    const heading = selectingId !== null && selectingId !== id;
    if (onScreen && !heading && (controller.articleId === id || controller.articleId === null)) {
      await selectArticle(next && getState().articles.has(next) ? next : null);
    }
  } catch (err) {
    // 没删成：它还是一篇普通的文章，恢复可以编辑。
    if (controller.articleId === id && getState().articles.get(id)?.deletedAt === null) controller.setEditable(true);
    fail('trash', err);
  } finally {
    removing.delete(id);
  }
}

export async function restoreArticle(id: string): Promise<void> {
  try {
    applyChange(await api.restoreArticles([id]));
    if (id === controller.articleId) controller.setEditable(true);
    toast(t().actions.restored);
  } catch (err) {
    fail('restore', err);
  }
}

export async function purgeArticle(id: string): Promise<void> {
  const meta = getState().articles.get(id);
  if (!meta) return;
  const m = t();
  const citedBy = citedCounts(getState().articles.values()).get(id);
  const detail = m.actions.purgeDetail + (citedBy ? `\n\n${m.cited.purgeWarning(citedBy)}` : '');
  if (!(await ask(m.actions.purgeQuestion(titleOf(meta.title)), detail, m.actions.purge))) return;
  try {
    const onScreen = controller.articleId === id;
    const next = onScreen ? neighborOf(id) : null;
    const change = await api.purgeArticles([id]);
    applyChange(change);
    // 主进程只删此刻还在回收站里的：确认框开着的时候它要是被还原了，就没有删，界面也不能当它没了。
    if (!change.removedIds?.includes(id)) {
      if (getState().articles.has(id)) toast(t().actions.purgeRefused, 'warn');
      return;
    }
    dropArticle(id); // 只清掉这一篇的编辑状态；别的文章的撤销历史不受影响
    if (onScreen && controller.articleId === null) {
      await selectArticle(next && getState().articles.has(next) ? next : null);
    }
  } catch (err) {
    fail('trash', err);
  }
}

export async function emptyTrash(): Promise<void> {
  const ids = [...getState().articles.values()].filter((a) => a.deletedAt !== null).map((a) => a.id);
  if (ids.length === 0) return;
  const m = t();
  const counts = citedCounts(getState().articles.values());
  const cited = ids.filter((id) => counts.has(id)).length;
  const detail = m.actions.emptyTrashDetail + (cited ? `\n\n${m.cited.emptyTrashWarning(cited)}` : '');
  if (!(await ask(m.actions.emptyTrashQuestion(ids.length), detail, m.actions.emptyTrash))) return;
  try {
    // 要删的就是提问时列出来的那几篇（确认框上写着篇数），不多：这期间才进回收站的不算在内。
    // 也不会少删错删：主进程只删其中此刻确实还在回收站里的——“还原”的回话还没到界面时，界面以为它还在。
    const change = await api.purgeArticles(ids);
    applyChange(change);
    for (const id of change.removedIds ?? []) dropArticle(id);
  } catch (err) {
    fail('emptyTrash', err);
  }
}

// ---------------------------------------------------------------------------
// 类别与标签
// ---------------------------------------------------------------------------

/** 填个名字，新建一个类别（标签）。after：建好了接着做什么。 */
export function promptNew(text: PromptText, after?: (id: string) => void): void {
  openDialog({
    kind: 'prompt',
    text,
    submit: async (name) => {
      try {
        const change = await (text === 'newTag' ? api.addTag(name) : api.addCategory(name));
        applyChange(change);
        closeDialog();
        after?.(change.created.id);
        return null;
      } catch (err) {
        return errorMessage(err);
      }
    },
  });
}

/** 直接创建标签（标签选择器里输入新名字时用）。成功返回 id。 */
export async function createTag(name: string): Promise<string | null> {
  try {
    const result = await api.addTag(name);
    applyChange(result);
    return result.created.id;
  } catch (err) {
    fail('createTag', err);
    return null;
  }
}

/** 等主进程改好，并进来。返回为什么没改成，由发起的地方写出来；改成了是 null。 */
async function reasonFailed(change: Promise<Change>): Promise<string | null> {
  try {
    applyChange(await change);
    return null;
  } catch (err) {
    return errorMessage(err);
  }
}

export const renameCategory = (id: string, name: string): Promise<string | null> => reasonFailed(api.renameCategory(id, name));
export const renameTag = (id: string, name: string): Promise<string | null> => reasonFailed(api.renameTag(id, name));
/** 删掉一个还有文章的类别，文章都改到 to 里。 */
export const deleteCategoryMoving = (id: string, to: string): Promise<string | null> => reasonFailed(api.deleteCategory(id, to));

export async function deleteCategory(id: string): Promise<void> {
  const s = getState();
  const cat = s.categories.find((c) => c.id === id);
  if (!cat) return;
  const used = [...s.articles.values()].some((a) => a.categoryId === id);
  if (used) {
    openDialog({ kind: 'delete-category', id });
    return;
  }
  const m = t();
  if (!(await ask(m.actions.deleteCategoryQuestion(cat.name), m.actions.deleteCategoryDetail, m.common.delete, { type: 'question', defaultId: 0 }))) return;
  try {
    applyChange(await api.deleteCategory(id));
  } catch (err) {
    fail('deleteCategory', err);
  }
}

export async function deleteTag(id: string): Promise<void> {
  const s = getState();
  const tag = s.tags.find((t) => t.id === id);
  if (!tag) return;
  const used = [...s.articles.values()].filter((a) => a.tagIds.includes(id)).length;
  const m = t();
  if (!(await ask(m.actions.deleteTagQuestion(tag.name), m.actions.deleteTagDetail(used), m.common.delete, { type: 'question', defaultId: used > 0 ? 1 : 0 }))) return;
  try {
    applyChange(await api.deleteTag(id));
  } catch (err) {
    fail('deleteTag', err);
  }
}

export async function moveInList(kind: 'category' | 'tag', id: string, dir: -1 | 1): Promise<void> {
  const s = getState();
  const ids = (kind === 'category' ? s.categories : s.tags).map((x) => x.id);
  const i = ids.indexOf(id);
  const j = i + dir;
  if (i === -1 || j < 0 || j >= ids.length) return;
  [ids[i], ids[j]] = [ids[j]!, ids[i]!];
  try {
    applyChange(kind === 'category' ? await api.reorderCategories(ids) : await api.reorderTags(ids));
  } catch (err) {
    fail('reorder', err);
  }
}

// ---------------------------------------------------------------------------
// 浏览、筛选、检索
// ---------------------------------------------------------------------------

/** 标签、星、时间一样都没选。 */
const NOTHING_PICKED: Pick<AppState, 'tagFilter' | 'starFilter' | 'timeSel'> = { tagFilter: [], starFilter: [], timeSel: null };

/** 列表整个摆出来：全部文章，或者整个回收站。别的条件一个不留，正在搜索的也清掉。 */
export function showWhole(kind: 'all' | 'trash'): void {
  setState({ nav: { kind }, ...NOTHING_PICKED, query: '', search: null });
}

/** 标签、星、时间只筛回收站外面的文章：带着它们进回收站，里面的就只看得到一部分，甚至像是空的。所以进去时清掉，在里面选了一个就到外面来。 */
export function setNav(nav: Nav): void {
  setState(nav.kind === 'trash' ? { nav, ...NOTHING_PICKED } : { nav });
}

const outsideTrash = (nav: Nav): Nav => (nav.kind === 'trash' ? { kind: 'all' } : nav);

/** 可以多选的一组里点了 item：选着的就去掉；没选的，additive 时加进来，不然就只选它。 */
function toggled<T>(chosen: readonly T[], item: T, additive: boolean): T[] {
  if (chosen.includes(item)) return chosen.filter((x) => x !== item);
  return additive ? [...chosen, item] : [item];
}

export function toggleTagFilter(id: string, additive: boolean): void {
  setState((s) => ({ nav: outsideTrash(s.nav), tagFilter: toggled(s.tagFilter, id, additive) }));
}

export function toggleStarFilter(stars: Stars, additive: boolean): void {
  setState((s) => ({ nav: outsideTrash(s.nav), starFilter: toggled(s.starFilter, stars, additive) }));
}

export function setTimeSel(sel: TimeSel | null): void {
  setState({ nav: outsideTrash(getState().nav), timeSel: sel });
}

/** 列表上方的“全部清除”：列在那一行里的条件都去掉（类别、标签、星、时间、搜索）。“有批注的”、回收站不列在那里，接着看。 */
export function clearFilters(): void {
  const { nav } = getState();
  setState({ nav: nav.kind === 'category' ? { kind: 'all' } : nav, ...NOTHING_PICKED, query: '', search: null });
}

let searchTimer: ReturnType<typeof setTimeout> | null = null;
let searchSeq = 0;

function scheduleSearch(delayMs: number): void {
  if (searchTimer) clearTimeout(searchTimer);
  if (!getState().query) {
    searchSeq++;
    if (getState().search) setState({ search: null });
    return;
  }
  searchTimer = setTimeout(() => {
    searchTimer = null;
    void runSearch();
  }, delayMs);
}

async function runSearch(): Promise<void> {
  const { query, searchOptions, info } = getState();
  const seq = ++searchSeq;
  if (!query || !info) {
    setState({ search: null });
    return;
  }
  try {
    const result = await api.search({ query, options: searchOptions, includeTrash: true });
    if (seq === searchSeq && getState().query === query) setState({ search: result });
  } catch (err) {
    if (errorCode(err) !== 'NO_SESSION') reportError('search', err);
  }
}

export function setQuery(query: string): void {
  setState({ query });
  scheduleSearch(query ? 140 : 0);
}

export function setSearchOptions(options: SearchOptions): void {
  setState({ searchOptions: options });
  scheduleSearch(0);
}

/** 在列表里点开一篇文章。正在检索时，顺便在文内高亮检索词。 */
export async function openFromList(id: string): Promise<void> {
  const before = getState();
  await selectArticle(id);
  const s = getState();
  if (s.currentId !== id) return;
  if (before.query) {
    // 找到的在批注里，批注却收起来了：显示出来，不然什么也看不到
    if (before.search?.hits.find((h) => h.id === id)?.noteCount && !s.prefs.showNotes) updatePrefs({ showNotes: true });
    setState({
      findOpen: true,
      findSeed: { query: before.query, options: before.searchOptions, index: 0, nonce: Date.now() },
    });
  }
}

/** 从“字数统计”里点开一篇文章：对话框关掉，列表换到看得见它的那个视图。 */
export async function openFromStats(id: string): Promise<void> {
  closeDialog();
  await selectArticle(id);
  if (getState().currentId === id) revealInList(id);
}

/** 列表里是不是只列着一部分文章：选了类别、标签、星、时间，正在搜索，或者在看“有批注的”、回收站。 */
export function isNarrowed(s: AppState): boolean {
  return s.nav.kind !== 'all' || s.tagFilter.length > 0 || s.starFilter.length > 0 || s.timeSel !== null || s.query !== '';
}

export function currentFilterMatches(id: string): boolean {
  const s = getState();
  const a = s.articles.get(id);
  return !!a && matchesFilter(a, { nav: s.nav, tagIds: s.tagFilter, tagMode: s.tagMode, stars: s.starFilter, time: s.timeSel });
}

// ---------------------------------------------------------------------------
// 视图
// ---------------------------------------------------------------------------

export function zoomBy(dir: 1 | -1 | 0): void {
  const zoom = getState().prefs.zoom;
  if (dir === 0) {
    updatePrefs({ zoom: 100 });
    return;
  }
  const next = dir === 1 ? ZOOM_STEPS.find((z) => z > zoom) : [...ZOOM_STEPS].reverse().find((z) => z < zoom);
  if (next) updatePrefs({ zoom: next });
}

export function openFind(): void {
  const s = getState();
  if (!s.currentId) return;
  const selected = controller.selectedText();
  // 查找条已经开着、又没有选中文字：只是把焦点放回查找框，原来的查找词留着（query 为 null）。
  const query = selected || (s.findOpen ? null : '');
  setState({ findOpen: true, findSeed: { query, options: s.searchOptions, nonce: Date.now() } });
}

/** 关掉查找条。光标在它里面的，放到正文里找到的那一处，接着打的字就在那里；正在别处写着（开着查找条改正文）的，光标不动。 */
export function closeFind(): void {
  if (!getState().findOpen) return;
  const searching = !!document.activeElement?.closest('.findbar');
  controller.findClear(searching);
  setState({ findOpen: false, findSeed: null });
  if (searching) controller.focus();
}

// ---------------------------------------------------------------------------
// 图片、表格
// ---------------------------------------------------------------------------

/** 正在放的图片，放完了才算完（见 placeImages）。主进程来收最后的修改时要等它（见 bootApp 里的 flush）。 */
let placing: Promise<void> = Promise.resolve();

/**
 * 把图片放进正文。调用之前已经在放的地方做了“正在放入图片…”的标记（controller.beginInsert，凭 token 找回）；
 * 这里一张张交给主进程存好（load）、量出大小，再一起放在标记那时所在的地方，一步撤销。
 * 哪一张出了问题（格式不认识、太大、读不出来……）就说一声，别的照放；期间换了一篇文章，就都不放，也说一声。
 * 一次一次来，前一次放完才轮到后一次：同一个地方先后放的两次，不管哪次的图片先好，先放的都在前。
 */
function placeImages(token: number, jobs: { name: string; load: () => Promise<ImageInfo> }[]): Promise<void> {
  const ready: { id: string; width: number; height: number }[] = [];
  const failed: string[] = [];
  const m = t().figure;
  // 这期间文件关了、放弃了全部修改、恢复了内容（屏幕上的内容整个换掉了）：这些图片就不放了，剩下的也不必再交给主进程，
  // 而且什么都不用说——这时量图片多半会失败（之前取来的图片都放掉了），但那不是图片坏了；也不是“换了一篇文章”。
  const epoch = controller.contentEpoch;
  const replaced = (): boolean => controller.contentEpoch !== epoch;
  const run = placing.then(async () => {
    for (const job of jobs) {
      if (replaced()) break;
      try {
        const { id } = await job.load();
        const size = await measureImage(id);
        if (size) ready.push({ id, ...size });
        else failed.push(m.failed(job.name, m.unreadable));
      } catch (err) {
        if (errorCode(err) === null) reportError('image', err);
        failed.push(m.failed(job.name, errorMessage(err)));
      }
    }
    if (replaced()) return controller.cancelInsert(token);
    const result = controller.finishInsert(token, ready);
    for (const message of failed) toast(message, 'warn');
    if (result === 'moved' && ready.length) toast(m.notInserted, 'warn');
    if (result === 'readonly' && ready.length) toast(m.notInsertedReadonly, 'warn');
  });
  placing = run.catch(() => undefined); // 这一次出了岔子，也不耽误后面的
  return run;
}

/** 工具栏上的图片按钮、菜单“插入 › 图片…”：选几张图片放进来。 */
export async function insertImage(): Promise<void> {
  const token = controller.beginInsert();
  if (token === null) return;
  let chosen: Awaited<ReturnType<typeof api.chooseImages>>;
  try {
    chosen = await api.chooseImages();
  } catch (err) {
    controller.cancelInsert(token);
    fail('insertImage', err);
    return;
  }
  for (const f of chosen.failed) toast(t().figure.failed(f.name, f.message), 'warn');
  if (!chosen.added.length) return controller.cancelInsert(token);
  await placeImages(
    token,
    chosen.added.map((image) => ({ name: image.name, load: () => Promise.resolve(image) })),
  );
}

/** 粘贴、拖进正文的图片文件（见 editor/image.ts）。at：拖进来的放在松开鼠标的地方。 */
export function insertImageFiles(files: File[], at?: number): void {
  const token = controller.beginInsert(at);
  if (token === null) return;
  void placeImages(
    token,
    files.map((file) => ({ name: file.name, load: async () => api.addImage(await imageBytesOf(file)) })),
  );
}

/** “图片另存为…”：选中的那张图片原样存出去。 */
export async function saveSelectedImage(): Promise<void> {
  const id = controller.selectedImage();
  if (!id) return;
  try {
    await api.saveImage(id);
  } catch (err) {
    fail('saveImage', err);
  }
}

// ---------------------------------------------------------------------------
// 菜单命令、快捷键
// ---------------------------------------------------------------------------

/**
 * 全选（⌘A、菜单、右键菜单）。在输入框、对话框里，照浏览器自己的做；别的时候选的都是正文，不管焦点在不在那里。
 * 正文不能也交给浏览器：开头、末尾是图片时，它报给编辑器的只是一个光标，看着选中了，其实没有；焦点不在正文里时，它选的是整个窗口。
 */
function selectAll(): void {
  const { currentId, dialog, recovery, busy } = getState();
  if (currentId && !dialog && !recovery && busy === null && !inNativeField()) controller.selectAll();
  else document.execCommand('selectAll');
}

export async function runCommand(cmd: Command): Promise<void> {
  const s = getState();
  if (cmd === 'selectAll') return selectAll();
  if (cmd === 'about' || cmd === 'help') {
    if (!s.dialog) openDialog({ kind: cmd });
    return;
  }
  if (s.phase !== 'workspace' || s.recovery || s.busy !== null) return;
  // 有对话框开着时，只响应编辑类命令（让对话框里的输入框也能撤销）。
  if (s.dialog && cmd !== 'undo' && cmd !== 'redo') return;
  // 光标在标题、批注里：“插入”菜单也不往正文里放东西，说一声先点哪儿，免得像是坏了
  if ((cmd.startsWith('insert') || cmd === 'chatFromShot') && inTitleOrNote()) {
    toast(t().actions.notInText);
    return;
  }

  switch (cmd) {
    case 'save':
      await saveFile();
      break;
    case 'saveAs':
      await saveFileAs();
      break;
    case 'closeFile':
      await closeFile();
      break;
    case 'export':
      openDialog({ kind: 'export' });
      break;
    case 'changePassword':
      openDialog({ kind: 'password-change' });
      break;
    case 'revert':
      await revertFile();
      break;
    case 'newArticle':
      await newArticle();
      break;
    case 'trashArticle':
      if (s.currentId) await trashArticle(s.currentId);
      break;
    case 'showHistory':
      if (s.currentId) openDialog({ kind: 'history', articleId: s.currentId });
      break;
    case 'showStats':
      openDialog({ kind: 'stats', tab: s.currentId ? 'entry' : 'file', scope: 'all' });
      break;
    case 'showRanking':
      openDialog({ kind: 'ranking' });
      break;
    case 'manage':
      openDialog({ kind: 'manage', tab: 'categories' });
      break;
    case 'undo':
    case 'redo':
      // 焦点在普通输入框（标题、搜索框）里时，撤销的是这个输入框自己的输入（见 fieldHistory.ts）。
      if (inNativeField()) fieldUndo(document.activeElement, cmd);
      else if (s.currentId && !s.dialog) {
        if (cmd === 'undo') controller.undo();
        else controller.redo();
      }
      break;
    case 'find':
      openFind();
      break;
    case 'searchAll':
      focusInput(searchInput);
      break;
    case 'bold':
    case 'italic':
    case 'underline':
    case 'strike':
    case 'bulletList':
    case 'orderedList':
      if (s.currentId && !inNativeField()) controller.toggle(cmd as ToggleCommand);
      break;
    case 'copyFormat':
      if (s.currentId && !inNativeField()) controller.copyFormat();
      break;
    case 'pasteFormat':
      // 还没取过格式就粘贴：什么都不会发生，说一声，免得像是坏了。（只读的文章本来就改不了，不用说。）
      if (s.currentId && !inNativeField() && controller.pasteFormat() === 'nothing') toast(t().actions.noFormatCopied);
      break;
    case 'clearFormat':
      if (s.currentId && !inNativeField()) controller.clearFormat();
      break;
    case 'copyCitation':
      if (s.currentId) copyCitation();
      break;
    case 'pasteCitation':
      if (s.currentId && !inNativeField()) pasteCitation();
      break;
    case 'citeBack':
      await citeBack();
      break;
    case 'annotate':
      annotate();
      break;
    case 'toggleNotes':
      toggleNotes();
      break;
    case 'insertImage':
      if (s.currentId) await insertImage();
      break;
    case 'insertTable':
      if (s.currentId) controller.insertTable(3, 3);
      break;
    case 'insertChat':
      if (s.currentId) controller.insertChat(NEW_CHAT);
      break;
    case 'insertRule':
      if (s.currentId) controller.insertRule();
      break;
    case 'chatFromShot':
      askChatShot();
      break;
    case 'saveImage':
      if (s.currentId) await saveSelectedImage();
      break;
    case 'insertLink':
    case 'editLink':
      askLink(cmd === 'editLink');
      break;
    case 'removeLink':
      if (s.currentId) controller.removeLink();
      break;
    case 'openLink':
    case 'copyLink': {
      const href = s.currentId ? controller.linkHref() : null;
      if (href === null) break;
      if (cmd === 'openLink') await openLink(href);
      else await api.copyLink(href).catch((err: unknown) => fail('copyLink', err));
      break;
    }
    case 'zoomIn':
      zoomBy(1);
      break;
    case 'zoomOut':
      zoomBy(-1);
      break;
    case 'zoomReset':
      zoomBy(0);
      break;
    default:
      // 右键菜单里表格、聊天记录的那些操作
      if (cmd.startsWith('table:') && s.currentId) controller.tableCommand(cmd.slice('table:'.length) as TableOp);
      if (cmd.startsWith('chat:') && s.currentId) controller.chatCommand(cmd.slice('chat:'.length) as ChatOp);
  }
}
