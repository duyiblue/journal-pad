/**
 * 原生对话框的统一入口。
 * 自动化测试没法点击系统对话框，所以测试模式下改为从一个预先排好的队列里取“用户的选择”。
 */

import { app, dialog, type BrowserWindow, type MessageBoxOptions, type SaveDialogOptions } from 'electron';
import { existsSync } from 'node:fs';
import { basename, extname } from 'node:path';
import { FILE_EXTENSION } from '../../shared/brand';
import type { ExportFormat } from '../../shared/export';
import { t } from '../../shared/i18n';

export interface MessageOptions {
  message: string;
  detail?: string;
  buttons: string[];
  defaultId?: number;
  cancelId?: number;
  type?: 'none' | 'info' | 'warning' | 'question' | 'error';
}

export interface TestHooks {
  /** 依次作为之后各个消息框的“被点中的按钮下标”。 */
  messageResponses: number[];
  /** 依次作为之后各个“保存到…”对话框选中的路径（null 表示取消）。 */
  savePaths: (string | null)[];
  /** 依次作为之后各个“打开…”对话框选中的路径。 */
  openPaths: (string | null)[];
  /** 依次作为之后各个“插入图片”对话框选中的文件（空数组：取消）。 */
  imagePaths: string[][];
  /** 依次作为之后各个“图片另存为”对话框选中的路径（null：取消）。 */
  imageSavePaths: (string | null)[];
  /** 弹出过的右键菜单（测试模式下并不真的弹出）：每一项的名字、能不能点、点了发给界面的命令。 */
  menus: { label: string; enabled: boolean; checked?: boolean; command?: string }[][];
  /** 要系统打开过的网址（测试模式下并不真的打开）。 */
  opened: string[];
  /** 弹出过的所有消息框，供断言。 */
  shown: { message: string; detail?: string; buttons: string[] }[];
  /**
   * 为 true 时，消息框和“插入图片”对话框的队列空了不当作“取消”，而是一直等到队列里有了答案：
   * 用来模拟“对话框开着、用户还没点”的那段时间。
   */
  holdWhenEmpty: boolean;
}

declare global {
  // eslint-disable-next-line no-var
  var __journalPadTest: TestHooks | undefined;
}

export function enableTestHooks(): void {
  globalThis.__journalPadTest = {
    messageResponses: [],
    savePaths: [],
    openPaths: [],
    imagePaths: [],
    imageSavePaths: [],
    menus: [],
    opened: [],
    shown: [],
    holdWhenEmpty: false,
  };
}

function alive(win: BrowserWindow | null | undefined): win is BrowserWindow {
  return !!win && !win.isDestroyed();
}

/**
 * 对话框不是被用户点掉的（窗口关闭、程序退出时被系统收走）时，返回值不一定是某个按钮：
 * 一律当作“取消”。调用方因此可以放心地只认自己的按钮下标。
 */
function normalizeResponse(response: number, opts: MessageOptions): number {
  if (!Number.isInteger(response) || response < 0 || response >= opts.buttons.length) return opts.cancelId ?? 0;
  return response;
}

/** 每个窗口此刻开着几个询问框（挂在窗口上的那种）。 */
const asking = new WeakMap<BrowserWindow, number>();

/**
 * 这个窗口上是不是正开着一个询问框，等用户回答。
 *
 * 询问框挡得住鼠标和键盘，却挡不住菜单栏：不拦的话，用户（或者一个顺手按下的快捷键）可以在询问框背后
 * 新建、删除、撤销、保存……等他回答完，面对的已经不是提问时的那个局面。所以菜单命令在这期间一律不执行
 *（见 menu.ts 的 command）；关闭、退出也作罢（见 windows.ts 的 closeWindowFlow / closeFileFlow）。
 */
export function isAsking(win: BrowserWindow | null | undefined): boolean {
  return alive(win) && (asking.get(win) ?? 0) > 0;
}

export async function showMessage(win: BrowserWindow | null | undefined, opts: MessageOptions): Promise<number> {
  const owner = alive(win) ? win : null;
  if (owner) asking.set(owner, (asking.get(owner) ?? 0) + 1);
  try {
    const hooks = globalThis.__journalPadTest;
    if (hooks) {
      hooks.shown.push({ message: opts.message, detail: opts.detail, buttons: [...opts.buttons] });
      while (hooks.holdWhenEmpty && hooks.messageResponses.length === 0) await new Promise((r) => setTimeout(r, 20));
      const queued = hooks.messageResponses.shift();
      return normalizeResponse(queued ?? opts.cancelId ?? 0, opts);
    }
    const o: MessageBoxOptions = {
      type: opts.type ?? 'question',
      message: opts.message,
      detail: opts.detail,
      buttons: opts.buttons,
      defaultId: opts.defaultId ?? 0,
      cancelId: opts.cancelId,
      noLink: true,
    };
    const result = owner ? await dialog.showMessageBox(owner, o) : await dialog.showMessageBox(o);
    return normalizeResponse(result.response, opts);
  } finally {
    if (owner) asking.set(owner, Math.max(0, (asking.get(owner) ?? 1) - 1));
  }
}

type Extension = typeof FILE_EXTENSION | ExportFormat;

/** 文件对话框里的“文件类型”（随界面语言，所以每次现取）。 */
function filters(ext: Extension = FILE_EXTENSION): { name: string; extensions: string[] }[] {
  return [{ name: ext === FILE_EXTENSION ? t().files.filterName : t().export.formats[ext], extensions: [ext] }];
}

export function ensureExtension(path: string, ext: Extension = FILE_EXTENSION): string {
  return extname(path).toLowerCase() === `.${ext}` ? path : `${path}.${ext}`;
}

/**
 * 弹出系统的存储面板，返回选中的路径；取消是 null。
 * 面板开着时关窗口、退出程序，系统会把它收走，Electron 却报成“选好了”，带着面板里现成的名字：这也算取消。
 * 不然没点“存储”就写了文件，还会不声不响地盖掉同名的那个（面板没来得及问要不要替换）。
 */
async function savePanel(win: BrowserWindow | null | undefined, options: SaveDialogOptions): Promise<string | null> {
  const owner = alive(win) ? win : null;
  let closing = false;
  const onClose = (): void => void (closing = true);
  owner?.once('close', onClose);
  const { canceled, filePath } = owner ? await dialog.showSaveDialog(owner, options) : await dialog.showSaveDialog(options);
  owner?.off('close', onClose);
  return canceled || closing || !filePath ? null : filePath;
}

export async function pickSavePath(
  win: BrowserWindow | null | undefined,
  opts: { title: string; defaultPath?: string; buttonLabel?: string; ext?: Extension },
): Promise<string | null> {
  const { ext } = opts;
  const hooks = globalThis.__journalPadTest;
  if (hooks) {
    const p = hooks.savePaths.shift();
    return p ? ensureExtension(p, ext) : null;
  }
  const chosen = await savePanel(win, {
    title: opts.title,
    defaultPath: opts.defaultPath ?? `${app.getPath('documents')}/${t().files.defaultName}.${FILE_EXTENSION}`,
    buttonLabel: opts.buttonLabel,
    filters: filters(ext),
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
  if (!chosen) return null;
  const finalPath = ensureExtension(chosen, ext);
  // 系统对话框只对“用户输入的那个名字”做过覆盖确认。如果扩展名是我们补上的（有些系统不会自动补），
  // 补完之后恰好撞上一个已有的文件，必须再问一次——否则会悄悄把它覆盖掉。
  if (finalPath !== chosen && existsSync(finalPath)) {
    const m = t();
    const choice = await showMessage(win, {
      type: 'warning',
      message: m.files.replaceQuestion(basename(finalPath)),
      detail: m.files.replaceDetail,
      buttons: [m.files.replace, m.common.cancel],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice !== 0) return null;
  }
  return finalPath;
}

/** “插入图片”：可以一次选好几张。取消就是空的。 */
export async function pickImagePaths(win: BrowserWindow | null | undefined): Promise<string[]> {
  const hooks = globalThis.__journalPadTest;
  if (hooks) {
    while (hooks.holdWhenEmpty && hooks.imagePaths.length === 0) await new Promise((r) => setTimeout(r, 20));
    return hooks.imagePaths.shift() ?? [];
  }
  const o = {
    title: t().files.imagesTitle,
    buttonLabel: t().files.insertButton,
    filters: [{ name: t().files.imagesFilter, extensions: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'heic', 'heif'] }],
    properties: ['openFile', 'multiSelections'] as ('openFile' | 'multiSelections')[],
  };
  const result = alive(win) ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o);
  return result.canceled ? [] : result.filePaths;
}

/** “图片另存为”：name 是默认的文件名（带扩展名）。取消是 null。 */
export async function pickImageSavePath(win: BrowserWindow | null | undefined, name: string): Promise<string | null> {
  const hooks = globalThis.__journalPadTest;
  if (hooks) return hooks.imageSavePaths.shift() ?? null;
  return savePanel(win, {
    title: t().files.saveImageTitle,
    defaultPath: `${app.getPath('pictures')}/${name}`,
    properties: ['createDirectory', 'showOverwriteConfirmation'],
  });
}

export async function pickOpenPath(win: BrowserWindow | null | undefined): Promise<string | null> {
  const hooks = globalThis.__journalPadTest;
  if (hooks) return hooks.openPaths.shift() ?? null;
  const o = {
    title: t().files.openTitle,
    filters: [...filters(), { name: t().files.allFiles, extensions: ['*'] }],
    properties: ['openFile'] as 'openFile'[],
  };
  const result = alive(win) ? await dialog.showOpenDialog(win, o) : await dialog.showOpenDialog(o);
  return result.canceled || !result.filePaths[0] ? null : result.filePaths[0];
}
