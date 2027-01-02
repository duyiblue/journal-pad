/**
 * 渲染进程能向主进程发起的全部调用，以及主进程推给渲染进程的事件。
 * 渲染进程运行在沙箱里，没有任何 Node 能力；碰磁盘、碰密钥的事都在主进程做。
 */

import type { ImageInfo, ImageType } from './assets';
import type { ExportRequest } from './export';
import type { Lang } from './i18n';
import type {
  ArticleFull,
  ArticleHistory,
  ArticleInput,
  ArticlePatch,
  BootState,
  Category,
  Change,
  ChatOp,
  DayWords,
  DocJson,
  IpcResult,
  Offer,
  OpenResult,
  Prefs,
  RecentFile,
  SaveResult,
  SearchRequest,
  SearchResponse,
  SessionInfo,
  SessionState,
  Snippet,
  TableOp,
  Tag,
  TextLine,
} from './types';

export interface InvokeApi {
  // ---- 应用 ----
  boot(): BootState;
  setPrefs(patch: Partial<Prefs>): Prefs;
  removeRecent(path: string): RecentFile[];
  /** 选定界面语言：记进本机配置，主进程换菜单，并通知所有窗口（language 事件）。 */
  setLanguage(lang: Lang): void;
  /** 把渲染进程里发生的错误记到本机日志（只记堆栈，不记内容）。 */
  reportError(info: { source: string; name: string; stack: string }): void;
  /** 原生确认框。返回被点中的按钮下标。 */
  confirm(opts: ConfirmOptions): number;
  /** 在正文里点右键：弹出原生的右键菜单（选中的那一项作为命令发回来，见 Command）。 */
  contextMenu(spec: ContextMenuSpec): void;
  /** 打开一处链接：软件自己不联网，网址交给系统的浏览器（邮件软件）。不是网页、邮件地址的不打开。 */
  openLink(href: string): void;
  /** 把一处链接的网址放进剪贴板。 */
  copyLink(href: string): void;

  // ---- 文件 ----
  /** 弹出“新建文件”保存对话框；选定路径后由主进程发 offer 事件。 */
  startNewFile(): void;
  /** 弹出“打开文件”对话框；选定路径后由主进程发 offer 事件。 */
  startOpenFile(path?: string): void;
  createFile(path: string, password: string): OpenResult;
  openFile(path: string, password: string): OpenResult;
  /** 用户关掉了这个路径的密码框（没有打开 / 新建成）：这个窗口又空出来了。 */
  releaseOffer(offer: Offer): void;
  /** 保存。遇到需要确认的情况（文件被外部改动等）由主进程弹框询问；用户取消时抛 CANCELLED。 */
  save(): SaveResult;
  saveAs(): SaveResult | null;
  /** 关闭当前文件（有未保存改动时会询问）。返回是否真的关闭了。 */
  closeFile(): boolean;
  /** 丢弃全部未保存的改动。 */
  revert(): SessionState;
  /** 返回旧密码加密的自动备份是不是都删掉了。 */
  changePassword(oldPassword: string, newPassword: string): boolean;
  /** skipped：恢复数据里有几篇文章没能恢复（它们的正文不在恢复数据里，文件里也没有）。 */
  applyRecovery(): { state: SessionState; skipped: number };
  discardRecovery(): void;
  showInFolder(): void;
  showBackups(): void;

  // ---- 文章 ----
  createArticle(input: { categoryId: string; inherent?: string; title?: string; doc?: DocJson; tagIds?: string[] }): Change;
  getArticle(id: string): ArticleFull;
  updateArticle(id: string, input: ArticleInput): Change;
  setArticleMeta(id: string, patch: ArticlePatch): Change;
  trashArticles(ids: string[]): Change;
  restoreArticles(ids: string[]): Change;
  purgeArticles(ids: string[]): Change;
  /**
   * 如果这篇文章仍是“空白草稿”（新建之后什么都没写、什么都没改），就把它清掉。
   * 是不是空白由主进程按它手里的内容判断；不是的话什么都不做。
   */
  discardBlankDraft(id: string): Change;
  getHistory(id: string): ArticleHistory;
  getVersion(id: string, t: number): { title: string; doc: DocJson };

  // ---- 图片 ----
  /** 放进一张图片（粘贴、拖进来的）：原样存进文件里，返回它的 id。 */
  addImage(bytes: Uint8Array): ImageInfo;
  /** 弹出“插入图片”对话框，把选中的图片一张张放进来（出问题的那几张写在 failed 里：文件名和原因）。用户取消就是空的。 */
  chooseImages(): { added: (ImageInfo & { name: string })[]; failed: { name: string; message: string }[] };
  /** 取一张图片来显示。HEIC 照片浏览器显示不了，给的是跟着它存的那份 JPEG。 */
  getImage(id: string): { type: ImageType; bytes: Uint8Array };
  /** 这些图片里已经取不到了的（id）。 */
  lostImages(ids: string[]): string[];
  /** “图片另存为…”：弹出保存对话框，把原图存出去。返回是否存了。 */
  saveImage(id: string): boolean;
  /** 认出一张图片上的字，一行一行的（只在 macOS 上能用，在本机算，不联网）。图片不存进文件。 */
  readText(image: Uint8Array): TextLine[];
  /** 把一张 HEIC 照片转成浏览器能显示的 JPEG，不存进文件。 */
  heicToJpeg(photo: Uint8Array): Uint8Array;
  /** ids 这些文章里引用 target 的每一处：它前后的一截字，和它在这一截里的位置。和 ids 一一对应，一篇里的按先后。 */
  getCitePlaces(target: string, ids: string[]): Snippet[][];
  /** ids 这些文章每天实际写了多少字（正文从历史版本推算，批注算在写它的那天），按日期从旧到新；没动笔的日子不在里面。 */
  getWritingLog(ids: string[]): DayWords[];

  // ---- 导出 ----
  /** 核对密码，弹出保存对话框，把这些文章导出成 PDF 或者纯文字。返回导出成的文件名；用户在保存对话框里取消了是 null。密码不对抛 BAD_PASSWORD。 */
  exportArticles(request: ExportRequest): string | null;

  // ---- 类别与标签 ----
  addCategory(name: string): Change & { created: Category };
  renameCategory(id: string, name: string): Change;
  deleteCategory(id: string, reassignTo?: string): Change;
  reorderCategories(ids: string[]): Change;
  addTag(name: string): Change & { created: Tag };
  renameTag(id: string, name: string): Change;
  deleteTag(id: string): Change;
  reorderTags(ids: string[]): Change;

  // ---- 检索 ----
  search(req: SearchRequest): SearchResponse;
}

export type InvokeMethod = keyof InvokeApi;

/** 正文里的右键菜单上有哪些项（界面看着右键点在哪儿定下来，主进程照着弹出原生菜单）。 */
export interface ContextMenuSpec {
  /** 剪切、复制、粘贴能不能用。 */
  cut: boolean;
  copy: boolean;
  paste: boolean;
  /** 能写的批注：选中了一段话，批的就是它（passage）；没有选中，批整篇（entry）。只读的文章里是 null。 */
  note: 'passage' | 'entry' | null;
  /** 链接。one：点着一处，或者选中的字里正好有一处（打开、复制网址、修改说的是它）；remove：有可以去掉的；insert：能在这里插入。只读的文章里只能打开、复制。 */
  link: { one: boolean; remove: boolean; insert: boolean };
  /** 点在图片上：多一项“图片另存为…”。 */
  image: boolean;
  /** 点在表格里：表格的那些操作，以及哪几项能用（只读的文章里是 null）。 */
  table: { header: boolean; merge: boolean; split: boolean; deleteRow: boolean; deleteColumn: boolean } | null;
  /** 点在聊天记录里：聊天记录的那些操作，以及能不能用（见 editor/chat.ts 的 ChatState；只读的文章里是 null）。 */
  chat: { message: boolean; deletable: boolean } | null;
}

export interface ConfirmOptions {
  message: string;
  detail?: string;
  buttons: string[];
  /** 默认按钮下标。 */
  defaultId?: number;
  /**
   * 按 Esc、或者询问框不是被用户点掉的（退出时被系统收走）时，等同于点哪个按钮。
   * 必须指明，而且得是那个“什么都不做”的按钮：被收走的询问绝不能算成同意。
   */
  cancelId: number;
  type?: 'none' | 'info' | 'warning' | 'question' | 'error';
}

/** 菜单/快捷键触发、需要渲染进程执行的命令。 */
export type Command =
  | 'save'
  | 'saveAs'
  | 'closeFile'
  | 'export'
  | 'changePassword'
  | 'revert'
  | 'newArticle'
  | 'trashArticle'
  | 'showHistory'
  | 'showStats'
  | 'showRanking'
  | 'manage'
  | 'undo'
  | 'redo'
  | 'selectAll'
  | 'find'
  | 'searchAll'
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strike'
  | 'bulletList'
  | 'orderedList'
  | 'copyFormat'
  | 'pasteFormat'
  | 'clearFormat'
  | 'copyCitation'
  | 'pasteCitation'
  | 'citeBack'
  | 'annotate'
  | 'toggleNotes'
  | 'insertImage'
  | 'insertTable'
  | 'insertChat'
  | 'insertRule'
  | 'chatFromShot'
  | 'insertLink'
  | 'editLink'
  | 'removeLink'
  | 'openLink'
  | 'copyLink'
  | 'saveImage'
  | `table:${TableOp}`
  | `chat:${ChatOp}`
  | 'zoomIn'
  | 'zoomOut'
  | 'zoomReset'
  | 'about'
  | 'help';

export interface EventMap {
  command: Command;
  /** 请为这个文件显示密码框。 */
  offer: Offer;
  /** 文件名、脏标记等变化。 */
  'session-info': SessionInfo;
  /** 主进程要求把编辑器里还没同步的内容立刻送过来；处理完须调用 flushDone(token, unsynced)。 */
  flush: number;
  /** true：这个文件（窗口）马上要关，页面从此不能再打字、再操作；false：又不关了，照常用。 */
  closing: boolean;
  /** 当前文件已关闭，回到欢迎页。 */
  'session-closed': null;
  /** 后台写恢复数据失败等不打断用户的提示。 */
  notice: { level: 'warn' | 'info'; message: string };
  /** 界面语言换了（在任何一个窗口里选的、或者从菜单换的）。 */
  language: Lang;
}

export type EventName = keyof EventMap;

/** preload 暴露给页面的全部能力（window.journalPad）。 */
export interface Bridge {
  invoke(method: string, args: unknown[]): Promise<IpcResult<unknown>>;
  on<K extends EventName>(event: K, listener: (payload: EventMap[K]) => void): () => void;
  /** unsynced：界面手里还有没能交给主进程的修改（同步一直失败）。 */
  flushDone(token: number, unsynced: boolean): void;
}

export const IPC_INVOKE = 'jp:invoke';
export const IPC_EVENT = 'jp:event';
export const IPC_FLUSH_DONE = 'jp:flush-done';

export type Promisified<T> = {
  [K in keyof T]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<R> : never;
};

/** 渲染进程里使用的、带类型的 API 形态。 */
export type RendererApi = Promisified<InvokeApi>;
