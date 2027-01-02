/** 渲染进程 → 主进程 的全部调用在这里落地。 */

import { app, clipboard, ipcMain, shell } from 'electron';
import { mkdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { IMAGE_EXTENSIONS, MAX_IMAGE_BYTES } from '../../shared/assets';
import { IPC_FLUSH_DONE, IPC_INVOKE, type InvokeApi, type InvokeMethod } from '../../shared/api';
import { toErrorInfo, JournalPadError } from '../../shared/errors';
import { isLang, t, type Lang } from '../../shared/i18n';
import { openable } from '../../shared/link';
import { stampDay } from '../../shared/time';
import type { BootState, Change, IpcResult } from '../../shared/types';
import { encryptPdf } from '../encryptPdf';
import { canonicalPath, FileSession } from '../fileSession';
import { searchVault } from '../search';
import { saveResultOf, stateOf } from '../sessionView';
import { writeFileAtomic } from '../storage/atomic';
import type { AppConfig } from './config';
import { ensureExtension, pickImagePaths, pickImageSavePath, pickOpenPath, pickSavePath, showMessage } from './dialogs';
import { renderArticles } from './export';
import { addImage, addImageFiles, heicToJpeg } from './images';
import { systemLanguage } from './language';
import { logError, logWarn, scrubStack } from './log';
import { popupEditorMenu } from './menu';
import { readText } from './ocr';
import {
  attachSession,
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
  /** 用户选定了界面语言（第一次选，或者改换）。 */
  onLanguageChosen: (lang: Lang) => void;
}

/** 正在打开、新建、另存为的文件路径：同一个位置同一时刻只让一个窗口去占，不然两边都以为那个文件是自己的。 */
const opening = new Set<string>();

function need(ctx: WindowCtx): FileSession {
  if (!ctx.session || ctx.session.isClosed) throw new JournalPadError('NO_SESSION', t().errors.noSession);
  return ctx.session;
}

/** 有待处理的崩溃恢复数据时，先不允许任何修改，免得把它覆盖掉。 */
function needEditable(ctx: WindowCtx): FileSession {
  const s = need(ctx);
  if (s.recoveryInfo) throw new JournalPadError('INVALID', t().errors.decideRecoveryFirst);
  return s;
}

/** 界面传来的参数必须是字符串；不是的话报哪一种“不合法”。 */
function str(v: unknown, what: 'invalidArg' | 'invalidQuery' = 'invalidArg'): string {
  if (typeof v !== 'string') throw new JournalPadError('INVALID', t().errors[what]);
  return v;
}

/** 界面传来的一张图片。 */
function imageBytes(v: unknown): Uint8Array {
  if (!(v instanceof Uint8Array) || v.length > 4 * MAX_IMAGE_BYTES) throw new JournalPadError('INVALID', t().errors.invalidArg);
  return v;
}

function strList(v: unknown): string[] {
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new JournalPadError('INVALID', t().errors.invalidArg);
  return v as string[];
}

/** 用一篇文章的标题（一个文件的名字）给导出的文件起名：文件名里不能有的字换成空格。 */
function fileNameOf(name: string, ext: string): string {
  const safe = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/^[\s.]+/, '').replace(/^(.{60}).+/u, '$1').trim();
  return `${safe || t().common.untitled}.${ext}`;
}

function changed(ctx: WindowCtx, s: FileSession, change: Omit<Change, 'info'>): Change {
  s.noteMutation();
  refresh(ctx);
  return { ...change, info: s.info() };
}

/**
 * 不往哪个窗口正开着的文件上写（新建、另存为、存图片、导出）：它会被盖掉，那个窗口却还以为文件是自己的。
 * own：这个窗口自己开着的那个不算（另存为可以存回原处）。
 */
function assertNotOpen(path: string, own?: WindowCtx): void {
  const other = findCtxByPath(path);
  if (other && other !== own) throw new JournalPadError('ALREADY_OPEN', t().errors.targetOpen);
}

async function withOpening<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const key = canonicalPath(path);
  if (opening.has(key)) throw new JournalPadError('ALREADY_OPEN', t().errors.pathBusy);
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
        language: config.language,
        systemLanguage: systemLanguage(),
        prefs: config.prefs,
        recentFiles: config.recent,
        session: s ? stateOf(s) : null,
        recovery: s ? s.recoveryInfo : null,
        offer: ctx.offer,
        pendingInfo: ctx.pendingInfo,
        testMode: deps.testMode,
      };
      ctx.pendingInfo = null;
      return state;
    },

    setPrefs(_ctx, patch) {
      return config.setPrefs(patch);
    },

    setLanguage(_ctx, lang) {
      if (!isLang(lang)) throw new JournalPadError('INVALID', t().errors.invalidArg);
      deps.onLanguageChosen(lang);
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
      if (buttons.length === 0) throw new JournalPadError('INVALID', t().errors.invalidArg);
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

    contextMenu(ctx, spec) {
      const flag = (v: unknown): boolean => v === true;
      const { link, table, chat } = spec ?? {};
      popupEditorMenu(ctx, {
        cut: flag(spec?.cut),
        copy: flag(spec?.copy),
        paste: flag(spec?.paste),
        note: spec?.note === 'passage' || spec?.note === 'entry' ? spec.note : null,
        link: { one: flag(link?.one), remove: flag(link?.remove), insert: flag(link?.insert) },
        image: flag(spec?.image),
        table:
          table && typeof table === 'object'
            ? { header: flag(table.header), merge: flag(table.merge), split: flag(table.split), deleteRow: flag(table.deleteRow), deleteColumn: flag(table.deleteColumn) }
            : null,
        chat: chat && typeof chat === 'object' ? { message: flag(chat.message), deletable: flag(chat.deletable) } : null,
      });
    },

    async openLink(_ctx, href) {
      const url = openable(str(href));
      if (!url) throw new JournalPadError('INVALID', t().errors.linkUnsupported);
      const hooks = globalThis.__journalPadTest;
      if (hooks) hooks.opened.push(url);
      else await shell.openExternal(url);
    },

    async copyLink(_ctx, href) {
      await clipboard.writeText(str(href));
    },

    // ---- 文件 ----------------------------------------------------------------
    async startNewFile(ctx) {
      const path = await pickSavePath(ctx.win, { title: t().files.newTitle, buttonLabel: t().files.createButton });
      if (path) requestCreate(path, ctx);
    },

    async startOpenFile(ctx, path) {
      // 界面只能点名“最近打开”列表里的文件；其他路径一律要用户在系统对话框里亲自选。
      if (typeof path === 'string' && path && !config.recent.some((r) => r.path === path)) {
        throw new JournalPadError('INVALID', t().errors.notInRecent);
      }
      const target = typeof path === 'string' && path ? path : await pickOpenPath(ctx.win);
      if (target) requestOpen(target, ctx);
    },

    async createFile(ctx, path, password) {
      if (ctx.session) throw new JournalPadError('INVALID', t().errors.windowHasFile);
      if (ctx.offer?.kind !== 'create' || ctx.offer.path !== path) throw new JournalPadError('INVALID', t().errors.useNewFile);
      const full = ensureExtension(path);
      assertNotOpen(full);
      return withOpening(full, async () => {
        const session = await FileSession.create(full, password, sessionEnvFor(ctx));
        if (ctx.win.isDestroyed() || ctx.session) {
          await session.close('discard');
          throw new JournalPadError('CANCELLED', t().errors.windowClosed);
        }
        attachSession(ctx, session);
        deps.onRecentChanged();
        return { state: stateOf(session), recovery: null };
      });
    },

    async openFile(ctx, path, password) {
      if (ctx.session) throw new JournalPadError('INVALID', t().errors.windowHasFile);
      if (ctx.offer?.kind !== 'open' || ctx.offer.path !== path) throw new JournalPadError('INVALID', t().errors.useOpenFile);
      const other = findCtxByPath(path);
      if (other && other !== ctx) {
        if (!other.win.isDestroyed()) other.win.focus();
        throw new JournalPadError('ALREADY_OPEN', t().errors.openInAnotherWindow);
      }
      return withOpening(path, async () => {
        const session = await FileSession.open(path, password, sessionEnvFor(ctx));
        if (ctx.win.isDestroyed() || ctx.session) {
          await session.close(session.recoveryInfo ? 'keep' : 'discard');
          throw new JournalPadError('CANCELLED', t().errors.windowClosed);
        }
        attachSession(ctx, session);
        deps.onRecentChanged();
        return { state: stateOf(session), recovery: session.recoveryInfo };
      });
    },

    releaseOffer,

    async save(ctx) {
      const s = needEditable(ctx);
      const repairs = s.vault.repairCount;
      if (!(await saveWithPrompts(ctx))) throw new JournalPadError('CANCELLED', t().errors.notSaved);
      // 以“真正写进文件的那一刻”为准：保存排队、等待确认期间才改动的文章也在内。
      return saveResultOf(s, s.takeSavedIds(), repairs);
    },

    async saveAs(ctx) {
      const s = needEditable(ctx);
      const target = await pickSavePath(ctx.win, { title: t().files.saveAsTitle, defaultPath: s.path, buttonLabel: t().files.saveButton });
      if (!target) return null;
      assertNotOpen(target, ctx);
      const repairs = s.vault.repairCount;
      await withOpening(target, () => s.saveAs(target));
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
      const cleared = await need(ctx).changePassword(oldPassword, newPassword);
      refresh(ctx);
      return cleared;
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
      return { meta: s.vault.getMeta(str(id)), doc: s.vault.getDoc(id), notes: s.vault.getNotes(id) };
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

    getVersion(ctx, id, time) {
      if (typeof time !== 'number') throw new JournalPadError('INVALID', t().errors.invalidArg);
      return need(ctx).vault.getVersionDoc(str(id), time);
    },

    getCitePlaces(ctx, target, ids) {
      return need(ctx).vault.citePlaces(str(target), strList(ids));
    },

    getWritingLog(ctx, ids) {
      return need(ctx).vault.writingLog(strList(ids));
    },

    // ---- 导出 ----------------------------------------------------------------
    async exportArticles(ctx, request) {
      const { ids, format, encrypt, password } = request ?? {};
      if (strList(ids).length === 0 || (format !== 'pdf' && format !== 'txt')) throw new JournalPadError('INVALID', t().errors.invalidArg);
      const s = need(ctx);
      await s.checkPassword(password);
      const only = ids.length === 1 ? s.vault.getMeta(ids[0]!) : null;
      const name = only ? only.title.trim() || stampDay(only.inherent) : s.name;
      const { title } = t().export;
      const path = await pickSavePath(ctx.win, { title, defaultPath: join(app.getPath('documents'), fileNameOf(name, format)), buttonLabel: title, ext: format });
      if (!path) return null;
      assertNotOpen(path);
      const bytes = await renderArticles(need(ctx), ids, format, name, config.prefs);
      need(ctx); // 排版的这一会儿文件被关掉了：图片取不全，不写
      await writeFileAtomic(path, format === 'pdf' && encrypt === true ? encryptPdf(bytes, password) : bytes);
      return basename(path);
    },

    // ---- 图片 ----------------------------------------------------------------
    // 放进来的图片还没被正文用上，所以这几个调用都不算修改（不写恢复日志、不刷新“未保存”）：
    // 界面把图片节点插进正文、同步过来，才算。
    addImage(ctx, bytes) {
      return addImage(needEditable(ctx), imageBytes(bytes));
    },

    async chooseImages(ctx) {
      needEditable(ctx);
      const paths = await pickImagePaths(ctx.win);
      // 对话框开着的时候，文件可能被关掉了：那就不放了。
      return paths.length ? addImageFiles(needEditable(ctx), paths) : { added: [], failed: [] };
    },

    getImage(ctx, id) {
      return need(ctx).readImage(str(id));
    },

    lostImages(ctx, ids) {
      return need(ctx).lostImages(strList(ids));
    },

    async saveImage(ctx, id) {
      const { type, bytes } = await need(ctx).readImage(str(id), true);
      const path = await pickImageSavePath(ctx.win, `${t().files.imageName}.${IMAGE_EXTENSIONS[type]}`);
      if (!path) return false;
      assertNotOpen(path);
      await writeFileAtomic(path, Buffer.from(bytes));
      return true;
    },

    readText(_ctx, image) {
      return readText(imageBytes(image));
    },

    heicToJpeg(_ctx, photo) {
      return heicToJpeg(imageBytes(photo));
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
      const query = str(req?.query, 'invalidQuery').slice(0, 500);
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
        throw new JournalPadError('INVALID', t().errors.badSender);
      }
      const ctx = ctxFromSender(event.sender);
      if (typeof method !== 'string' || !Object.hasOwn(handlers, method)) {
        throw new JournalPadError('INVALID', t().errors.unknownCall);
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
