/** 渲染进程 → 主进程 的全部调用在这里落地。 */

import { app, ipcMain, shell } from 'electron';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { IPC_FLUSH_DONE, IPC_INVOKE, type InvokeApi, type InvokeMethod } from '../../shared/api';
import { APP_NAME } from '../../shared/brand';
import { toErrorInfo, JournalPadError } from '../../shared/errors';
import type { BootState, Change, IpcResult } from '../../shared/types';
import { FileSession } from '../fileSession';
import { searchVault } from '../search';
import { saveResultOf, stateOf } from '../sessionView';
import type { AppConfig } from './config';
import { ensureExtension, pickOpenPath, pickSavePath, showMessage } from './dialogs';
import { logError, logWarn, scrubStack } from './log';
import {
  attachSession,
  canonicalPath,
  closeFileFlow,
  ctxFromSender,
  findCtxByPath,
  flushDone,
  refresh,
  releaseOffer,
  requestCreate,
  requestOpen,
  saveWithPrompts,
  sessionEnvFor,
  type WindowCtx,
} from './windows';

type Handlers = {
  [K in InvokeMethod]: (
    ctx: WindowCtx,
    ...args: Parameters<InvokeApi[K]>
  ) => ReturnType<InvokeApi[K]> | Promise<ReturnType<InvokeApi[K]>>;
};

interface Deps {
  config: AppConfig;
  testMode: boolean;
  onRecentChanged: () => void;
}

/** 正在打开/创建中的文件路径，防止两个窗口同时打开同一个文件。 */
const opening = new Set<string>();

function need(ctx: WindowCtx): FileSession {
  if (!ctx.session || ctx.session.isClosed) throw new JournalPadError('NO_SESSION', '当前没有打开的文件');
  return ctx.session;
}

/** 有待处理的崩溃恢复数据时，先不允许任何修改，免得把它覆盖掉。 */
function needEditable(ctx: WindowCtx): FileSession {
  const s = need(ctx);
  if (s.recoveryInfo) throw new JournalPadError('INVALID', '请先决定是否恢复上次未保存的内容');
  return s;
}

function str(v: unknown, what = '参数'): string {
  if (typeof v !== 'string') throw new JournalPadError('INVALID', `${what}不合法`);
  return v;
}

function strList(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new JournalPadError('INVALID', '参数不合法');
  return v as string[];
}

function changed(ctx: WindowCtx, s: FileSession, change: Omit<Change, 'info'>): Change {
  s.noteMutation();
  refresh(ctx);
  return { ...change, info: s.info() };
}

async function withOpening<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPath(path);
  if (opening.has(key)) throw new JournalPadError('ALREADY_OPEN', '这个文件正在打开中');
  opening.add(key);
  try {
    return await fn();
  } finally {
    opening.delete(key);
  }
}

export function registerIpc(deps: Deps): void {
  const { config } = deps;

  const handlers: Handlers = {
    // ---- 应用 ----------------------------------------------------------------
    boot(ctx) {
      ctx.ready = true;
      const s = ctx.session && !ctx.session.isClosed ? ctx.session : null;
      const state: BootState = {
        platform: process.platform === 'darwin' || process.platform === 'win32' ? process.platform : 'linux',
        appVersion: app.getVersion(),
        prefs: config.prefs,
        recentFiles: config.recent,
        session: s ? stateOf(s) : null,
        recovery: s ? s.recoveryInfo : null,
        pendingOpenPath: ctx.pendingOpenPath,
        pendingCreatePath: ctx.pendingCreatePath,
        pendingInfo: ctx.pendingInfo,
        testMode: deps.testMode,
      };
      ctx.pendingOpenPath = null;
      ctx.pendingCreatePath = null;
      ctx.pendingInfo = null;
      return state;
    },

    setPrefs(_ctx, patch) {
      return config.setPrefs(patch);
    },

    removeRecent(_ctx, path) {
      const list = config.removeRecent(str(path));
      deps.onRecentChanged();
      return list;
    },

    reportError(_ctx, info) {
      const source = typeof info?.source === 'string' ? info.source.replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 40) : '';
      const name = typeof info?.name === 'string' && /^[A-Za-z]{1,40}$/.test(info.name) ? info.name : 'Error';
      logWarn(`renderer.${source || 'error'}`, `${name} ${scrubStack(info?.stack)}`);
    },

    confirm(ctx, opts) {
      const buttons = strList(opts?.buttons).slice(0, 4);
      if (buttons.length === 0) throw new JournalPadError('INVALID', '参数不合法');
      const index = (v: unknown): number | null =>
        typeof v === 'number' && Number.isInteger(v) && v >= 0 && v < buttons.length ? v : null;
      // 没有（正确地）指明“取消”是哪个按钮时，按最后一个算——这里的询问框，最后一个按钮总是“取消”这类什么都不做的。
      // 询问框被系统收走（例如这时按了退出）绝不能被当成点了第一个按钮：第一个往往是“删除”“放弃修改”。
      const cancelId = index(opts.cancelId) ?? buttons.length - 1;
      return showMessage(ctx.win, {
        message: str(opts.message).slice(0, 500),
        detail: typeof opts.detail === 'string' ? opts.detail.slice(0, 2000) : undefined,
        buttons,
        defaultId: index(opts.defaultId) ?? cancelId,
        cancelId,
        type: opts.type,
      });
    },

    // ---- 文件 ----------------------------------------------------------------
    async startNewFile(ctx) {
      const path = await pickSavePath(ctx.win, { title: `新建${APP_NAME}文件`, buttonLabel: '创建' });
      if (path) requestCreate(path, ctx);
    },

    async startOpenFile(ctx, path) {
      // 界面只能点名“最近打开”列表里的文件；其他路径一律要用户在系统对话框里亲自选。
      if (typeof path === 'string' && path && !config.recent.some((r) => r.path === path)) {
        throw new JournalPadError('INVALID', '这个文件不在最近打开的列表里');
      }
      const target = typeof path === 'string' && path ? path : await pickOpenPath(ctx.win);
      if (target) requestOpen(target, ctx);
    },

    async createFile(ctx, path, password) {
      if (ctx.session) throw new JournalPadError('INVALID', '这个窗口已经打开了一个文件');
      const full = ensureExtension(resolve(str(path, '路径')));
      if (ctx.offeredCreate === null || ensureExtension(ctx.offeredCreate) !== full) {
        throw new JournalPadError('INVALID', '请通过“新建文件”来选择保存位置');
      }
      const other = findCtxByPath(full);
      if (other) throw new JournalPadError('ALREADY_OPEN', '同名文件正在另一个窗口中打开，不能覆盖');
      return withOpening(full, async () => {
        const session = await FileSession.create(full, password, sessionEnvFor(ctx));
        if (ctx.win.isDestroyed() || ctx.session) {
          await session.close('discard');
          throw new JournalPadError('CANCELLED', '窗口已关闭');
        }
        attachSession(ctx, session);
        deps.onRecentChanged();
        return { state: stateOf(session), recovery: null };
      });
    },

    async openFile(ctx, path, password) {
      if (ctx.session) throw new JournalPadError('INVALID', '这个窗口已经打开了一个文件');
      const full = resolve(str(path, '路径'));
      if (ctx.offeredOpen !== full) throw new JournalPadError('INVALID', '请通过“打开文件”来选择要打开的文件');
      const other = findCtxByPath(full);
      if (other && other !== ctx) {
        if (!other.win.isDestroyed()) other.win.focus();
        throw new JournalPadError('ALREADY_OPEN', '这个文件已经在另一个窗口中打开了');
      }
      return withOpening(full, async () => {
        const session = await FileSession.open(full, password, sessionEnvFor(ctx));
        if (ctx.win.isDestroyed() || ctx.session) {
          await session.close(session.recoveryInfo ? 'keep' : 'discard');
          throw new JournalPadError('CANCELLED', '窗口已关闭');
        }
        attachSession(ctx, session);
        deps.onRecentChanged();
        return { state: stateOf(session), recovery: session.recoveryInfo };
      });
    },

    releaseOffer(ctx, kind, path) {
      if (kind !== 'open' && kind !== 'create') throw new JournalPadError('INVALID', '参数不合法');
      releaseOffer(ctx, kind, str(path, '路径'));
    },

    async save(ctx) {
      const s = needEditable(ctx);
      const repairs = s.vault.repairCount;
      if (!(await saveWithPrompts(ctx))) throw new JournalPadError('CANCELLED', '没有保存');
      // 以“真正写进文件的那一刻”为准：保存排队、等待确认期间才改动的文章也在内。
      return saveResultOf(s, s.takeSavedIds(), repairs);
    },

    async saveAs(ctx) {
      const s = needEditable(ctx);
      const target = await pickSavePath(ctx.win, { title: '另存为', defaultPath: s.path, buttonLabel: '保存' });
      if (!target) return null;
      const other = findCtxByPath(target);
      if (other && other !== ctx) throw new JournalPadError('ALREADY_OPEN', '目标文件正在另一个窗口中打开，不能覆盖');
      const repairs = s.vault.repairCount;
      await s.saveAs(target);
      config.addRecent(s.path, Date.now());
      deps.onRecentChanged();
      refresh(ctx);
      return saveResultOf(s, s.takeSavedIds(), repairs);
    },

    closeFile(ctx) {
      return closeFileFlow(ctx);
    },

    async revert(ctx) {
      const s = needEditable(ctx);
      await s.revert(); // 排在进行中的保存后面（见 FileSession.revert）
      refresh(ctx);
      return stateOf(s);
    },

    async changePassword(ctx, oldPassword, newPassword) {
      await need(ctx).changePassword(oldPassword, newPassword);
      refresh(ctx);
    },

    applyRecovery(ctx) {
      const s = need(ctx);
      const { skipped } = s.applyRecovery();
      refresh(ctx);
      return { state: stateOf(s), skipped };
    },

    async discardRecovery(ctx) {
      await need(ctx).discardRecovery();
      refresh(ctx);
    },

    showInFolder(ctx) {
      shell.showItemInFolder(need(ctx).path);
    },

    async showBackups(ctx) {
      const dir = need(ctx).backupDir;
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await shell.openPath(dir);
    },

    // ---- 文章 ----------------------------------------------------------------
    createArticle(ctx, input) {
      const s = needEditable(ctx);
      const meta = s.vault.createArticle(input ?? ({} as never), Date.now());
      return changed(ctx, s, { articles: [meta] });
    },

    getArticle(ctx, id) {
      const s = need(ctx);
      return { meta: s.vault.getMeta(str(id)), doc: s.vault.getDoc(id) };
    },

    updateArticle(ctx, id, input) {
      const s = needEditable(ctx);
      const meta = s.vault.updateArticle(str(id), input ?? {}, Date.now());
      return changed(ctx, s, { articles: [meta] });
    },

    setArticleMeta(ctx, id, patch) {
      const s = needEditable(ctx);
      const meta = s.vault.setMeta(str(id), patch ?? {});
      return changed(ctx, s, { articles: [meta] });
    },

    trashArticles(ctx, ids) {
      const s = needEditable(ctx);
      return changed(ctx, s, { articles: s.vault.trash(strList(ids), Date.now()) });
    },

    restoreArticles(ctx, ids) {
      const s = needEditable(ctx);
      return changed(ctx, s, { articles: s.vault.restore(strList(ids)) });
    },

    purgeArticles(ctx, ids) {
      const s = needEditable(ctx);
      return changed(ctx, s, { removedIds: s.vault.purgeTrashed(strList(ids)) });
    },

    discardBlankDraft(ctx, id) {
      const s = needEditable(ctx);
      const removedIds = s.vault.discardBlankDrafts([str(id)]);
      if (removedIds.length === 0) return { info: s.info() };
      return changed(ctx, s, { removedIds });
    },

    getHistory(ctx, id) {
      return need(ctx).vault.getHistory(str(id));
    },

    getVersion(ctx, id, t) {
      if (typeof t !== 'number') throw new JournalPadError('INVALID', '参数不合法');
      return need(ctx).vault.getVersionDoc(str(id), t);
    },

    // ---- 类别与标签 -----------------------------------------------------------
    addCategory(ctx, name) {
      const s = needEditable(ctx);
      const created = s.vault.addCategory(name, Date.now());
      return { ...changed(ctx, s, { categories: [...s.vault.categories] }), created };
    },

    renameCategory(ctx, id, name) {
      const s = needEditable(ctx);
      s.vault.renameCategory(str(id), name);
      return changed(ctx, s, { categories: [...s.vault.categories] });
    },

    deleteCategory(ctx, id, reassignTo) {
      const s = needEditable(ctx);
      const articles = s.vault.deleteCategory(str(id), reassignTo);
      return changed(ctx, s, { articles, categories: [...s.vault.categories] });
    },

    reorderCategories(ctx, ids) {
      const s = needEditable(ctx);
      s.vault.reorderCategories(strList(ids));
      return changed(ctx, s, { categories: [...s.vault.categories] });
    },

    addTag(ctx, name) {
      const s = needEditable(ctx);
      const created = s.vault.addTag(name, Date.now());
      return { ...changed(ctx, s, { tags: [...s.vault.tags] }), created };
    },

    renameTag(ctx, id, name) {
      const s = needEditable(ctx);
      s.vault.renameTag(str(id), name);
      return changed(ctx, s, { tags: [...s.vault.tags] });
    },

    deleteTag(ctx, id) {
      const s = needEditable(ctx);
      const articles = s.vault.deleteTag(str(id));
      return changed(ctx, s, { articles, tags: [...s.vault.tags] });
    },

    reorderTags(ctx, ids) {
      const s = needEditable(ctx);
      s.vault.reorderTags(strList(ids));
      return changed(ctx, s, { tags: [...s.vault.tags] });
    },

    // ---- 检索 ----------------------------------------------------------------
    search(ctx, req) {
      const s = need(ctx);
      const query = str(req?.query, '搜索内容').slice(0, 500);
      return searchVault(s.vault, {
        query,
        options: { caseSensitive: req.options?.caseSensitive === true, wholeWord: req.options?.wholeWord === true },
        includeTrash: req.includeTrash === true,
      });
    },
  };

  ipcMain.handle(IPC_INVOKE, async (event, method: unknown, args: unknown): Promise<IpcResult<unknown>> => {
    try {
      // 只接受窗口主框架发来的调用。
      if (event.senderFrame && event.senderFrame !== event.sender.mainFrame) {
        throw new JournalPadError('INVALID', '非法的调用来源');
      }
      const ctx = ctxFromSender(event.sender);
      if (typeof method !== 'string' || !Object.hasOwn(handlers, method)) {
        throw new JournalPadError('INVALID', '未知的调用');
      }
      const fn = handlers[method as InvokeMethod] as (ctx: WindowCtx, ...a: unknown[]) => unknown;
      const value = await fn(ctx, ...(Array.isArray(args) ? args : []));
      return { ok: true, value };
    } catch (err) {
      const info = toErrorInfo(err);
      if (info.code === 'INTERNAL') logError(`ipc.${typeof method === 'string' ? method.slice(0, 40) : '?'}`, err);
      return { ok: false, error: info };
    }
  });

  ipcMain.on(IPC_FLUSH_DONE, (event, token: unknown, unsynced: unknown) => {
    try {
      flushDone(ctxFromSender(event.sender), token, unsynced === true);
    } catch {
      /* 窗口已经不在了 */
    }
  });
}
