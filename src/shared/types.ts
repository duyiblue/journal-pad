/** 主进程与渲染进程共用的数据类型。 */

import type { ErrorInfo } from './errors';
import type { Lang } from './i18n';
import type { Range, SearchOptions, Snippet } from './search';

// ---------------------------------------------------------------------------
// 文档内容
// ---------------------------------------------------------------------------

export interface MarkJson {
  type: string;
  attrs?: Record<string, unknown>;
}

/** ProseMirror 文档节点的 JSON 形式。 */
export interface DocJson {
  type: string;
  attrs?: Record<string, unknown>;
  content?: DocJson[];
  marks?: MarkJson[];
  text?: string;
}

// ---------------------------------------------------------------------------
// 批注（规则见 renderer/src/editor/notes.ts）
// ---------------------------------------------------------------------------

/** 一条批注批的那段话。位置都按正文的纯文字数（见 text.ts 的 docToText）。 */
export interface NotePassage {
  /** 那段话。 */
  quote: string;
  /** 它前后紧挨着的几个字：正文改过之后，靠它们认出原来那一处。 */
  before: string;
  after: string;
  /** 从第几个字符开始；null：正文里已经没有这段话了，上面几项是它最后的样子。 */
  at: number | null;
}

/** 一条批注：回看一篇文章时写下的感想。它不是正文的一部分，写它、改它、删它都不算修改文章。 */
export interface Note {
  id: string;
  text: string;
  /** 什么时候写的、最近一次什么时候改的（epoch 毫秒）。 */
  createdAt: number;
  editedAt: number;
  /** 批的是哪段话；null 是整篇文章。 */
  passage: NotePassage | null;
}

/** 一条批注最多写这么多字符。 */
export const NOTE_MAX_CHARS = 20_000;

// ---------------------------------------------------------------------------
// 类别、标签、文章
// ---------------------------------------------------------------------------

export interface Category {
  id: string;
  name: string;
  createdAt: number;
}

export interface Tag {
  id: string;
  name: string;
  createdAt: number;
}

/** 一篇文章标了几颗星；0 是没有星，新文章都是这样。 */
export type Stars = 0 | 1 | 2 | 3;
/** 从多到少，没有星的在最后（左侧栏就这样排）。 */
export const STARS: readonly Stars[] = [3, 2, 1, 0];

/** 文件级设置（随文件加密保存）。目前为空，留给以后的版本。 */
export type FileSettings = Record<string, unknown>;

export interface ArticleMeta {
  id: string;
  title: string;
  /** 每篇文章有且只有一个类别。 */
  categoryId: string;
  tagIds: string[];
  stars: Stars;
  /** 固有时间：'YYYY-MM-DDTHH:mm:ss' 的本地墙上时间，默认等于创建时间，用户可改。 */
  inherent: string;
  /** 创建时间（epoch 毫秒）。 */
  createdAt: number;
  /** 当前内容最近一次被修改的时间（epoch 毫秒）。 */
  editedAt: number;
  /** 进入回收站的时间；null 表示未删除。 */
  deletedAt: number | null;
  words: number;
  chars: number;
  excerpt: string;
  /** 有几条批注，一共多少字。不算在 words、chars 里：那是正文有多长。 */
  noteCount: number;
  noteWords: number;
  /** 正文里引用了哪些文章（id，每篇一次；引用自己的不算）。一篇文章被几篇引用、每年各有几篇，都从这里倒着数（见界面的 cited.ts）。 */
  cites: string[];
  /** 已保存的修改次数（“历次修改时间”的条数）。 */
  modifiedCount: number;
  /** 可恢复的历史版本数。 */
  versionCount: number;
  /** 相对上次保存，这篇文章有未保存的改动。 */
  dirty: boolean;
  /** 自创建以来还没被保存过。 */
  isNew: boolean;
}

export interface ArticleFull {
  meta: ArticleMeta;
  doc: DocJson;
  notes: Note[];
}

/** 界面交给主进程的一篇文章的改动：变了哪样就带哪样。notes 是整份批注（里面记着各自批的那段话现在在哪儿，所以和正文一起交）。 */
export interface ArticleInput {
  title?: string;
  doc?: DocJson;
  notes?: Note[];
}

export interface VersionInfo {
  /** 该版本内容的修改时间，同时也是它的标识。 */
  t: number;
  title: string;
  words: number;
}

export interface ArticleHistory {
  createdAt: number;
  /** 历次修改时间（每次保存时，若标题或正文有变化则记录一条）。 */
  modified: number[];
  /** 仍保留着完整内容、可以预览和恢复的历史版本（旧 → 新）。 */
  versions: VersionInfo[];
  /** 上次保存的那一版的字数；还没保存过是 null。 */
  savedWords: number | null;
}

/** 一段时间里写了多少字。 */
export interface WordsWritten {
  /** 多出来的字数。 */
  added: number;
  /** 少掉的字数。 */
  removed: number;
  /** 涉及几篇文章。 */
  entries: number;
}

export interface DayWords extends WordsWritten {
  /** 'YYYY-MM-DD' */
  day: string;
}

export interface ArticlePatch {
  categoryId?: string;
  tagIds?: string[];
  stars?: Stars;
  inherent?: string;
}

// ---------------------------------------------------------------------------
// 会话（一个窗口里打开的一个文件）
// ---------------------------------------------------------------------------

export interface SessionInfo {
  path: string;
  name: string;
  dirty: boolean;
  fileCreatedAt: number;
  savedAt: number;
  saveCount: number;
}

export interface SessionState {
  info: SessionInfo;
  categories: Category[];
  tags: Tag[];
  articles: ArticleMeta[];
}

/** 一次修改操作之后，渲染进程需要同步的增量。 */
export interface Change {
  articles?: ArticleMeta[];
  removedIds?: string[];
  categories?: Category[];
  tags?: Tag[];
  info: SessionInfo;
}

export interface RecoveryInfo {
  /** 恢复数据最后一次写入的时间。 */
  writtenAt: number;
  /** 涉及的文章数。 */
  articleCount: number;
  /** 除了文章，类别表 / 标签表 / 文件设置是否也有没保存的改动。 */
  otherChanges: boolean;
  /** 恢复数据是否正好基于磁盘上这一版文件。 */
  baseMatches: boolean;
  /** 恢复数据所基于的那次保存的时间。 */
  baseSavedAt: number;
  /** 这些改动当时是在别的位置上的文件里写的：那个文件的路径。就是现在这个位置的话，没有这一项。 */
  elsewhere?: string;
}

export interface OpenResult {
  state: SessionState;
  /** 若发现上次异常退出留下的未保存改动，则不为 null。 */
  recovery: RecoveryInfo | null;
}

export interface SaveResult {
  info: SessionInfo;
  /** 这次保存涉及到的文章的最新元数据（脏标记、版本数都会变）。 */
  articles: ArticleMeta[];
  /** 只有保存时做过兜底修复（见 Vault.prepareSave）才会带上：整份类别 / 标签表。 */
  categories?: Category[];
  tags?: Tag[];
}

// ---------------------------------------------------------------------------
// 检索
// ---------------------------------------------------------------------------

export interface SearchRequest {
  query: string;
  options: SearchOptions;
  /** 是否包含回收站里的文章。 */
  includeTrash?: boolean;
}

export interface SearchHit {
  id: string;
  /** 标题里的匹配位置。 */
  titleRanges: Range[];
  /** 正文里的匹配数、批注里的匹配数（上限见 SearchResponse.countCap）。 */
  count: number;
  noteCount: number;
  /** 第一处匹配的上下文：正文里的；正文里没有，就是批注里的。 */
  snippet: Snippet | null;
}

export interface SearchResponse {
  query: string;
  hits: SearchHit[];
  countCap: number;
  elapsedMs: number;
}

// ---------------------------------------------------------------------------
// 应用级状态与偏好（不加密，存在本机的应用数据目录；不含任何文章内容）
// ---------------------------------------------------------------------------

export interface RecentFile {
  path: string;
  name: string;
  openedAt: number;
}

export type SortKey = 'inherent' | 'created' | 'edited' | 'title' | 'words';

/** 对光标所在的表格能做的操作（工具栏的表格菜单、右键菜单）。 */
export type TableOp =
  | 'rowAbove'
  | 'rowBelow'
  | 'columnLeft'
  | 'columnRight'
  | 'deleteRow'
  | 'deleteColumn'
  | 'merge'
  | 'split'
  | 'headerRow'
  | 'deleteTable';

/** 聊天记录里的一条消息是谁说的：对方，或者我。 */
export type ChatSide = 'them' | 'me';

/** 从一张图片里认出来的一行字，和它在图上的位置（都是占整张图的几分之几，从左上角算起）。 */
export interface TextLine {
  text: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 对光标所在的聊天记录能做的操作（工具栏的聊天记录菜单、右键菜单）。 */
export type ChatOp = 'themAbove' | 'meAbove' | 'themBelow' | 'meBelow' | 'switchSide' | 'editTime' | 'deleteMessage' | 'deleteChat';

/** 一处引用在行文里显示什么：被引文章的日期、标题，或者两样都要。 */
export type CiteShow = 'date' | 'title' | 'both';
export const CITE_SHOWS: readonly CiteShow[] = ['date', 'title', 'both'];

/** 一处引用的样子：显示什么，要不要整个放进括号里。 */
export interface CiteStyle {
  show: CiteShow;
  paren: boolean;
}

export interface Prefs {
  /** 正文默认字体（CSS font-family 值）；空字符串表示跟随系统。 */
  defaultFontFamily: string;
  /** 正文默认字号（pt）。 */
  defaultFontSize: number;
  /** 编辑区缩放百分比。 */
  zoom: number;
  sortKey: SortKey;
  sortDesc: boolean;
  sidebarWidth: number;
  listWidth: number;
  /** 文章列表里是否显示正文摘要。 */
  showExcerpt: boolean;
  /** 新插入的引用用什么样子（上一次选的那种）。已经在文章里的引用各自记着自己的样子，不看这里。 */
  citeShow: CiteShow;
  citeParen: boolean;
  /** 画不画出批注；不画就是只看原文。 */
  showNotes: boolean;
}

export const DEFAULT_PREFS: Prefs = {
  defaultFontFamily: '',
  defaultFontSize: 12,
  zoom: 100,
  sortKey: 'inherent',
  sortDesc: true,
  sidebarWidth: 210,
  listWidth: 300,
  showExcerpt: true,
  // 作者只有自己一个人，所以默认像“（作者，年份）”那样只写日期、放在括号里：（2026年12月5日）
  citeShow: 'date',
  citeParen: true,
  showNotes: true,
};

/** 主进程交给界面、等用户输密码的一个文件：打开它，或者新建它。 */
export interface Offer {
  kind: 'open' | 'create';
  path: string;
}

export interface BootState {
  platform: 'darwin' | 'win32' | 'linux';
  appVersion: string;
  /** 这台电脑上选定的界面语言；null 表示还没选过（界面要先请用户选）。 */
  language: Lang | null;
  /** 按系统语言猜的那一种（还没选过时，菜单先用它，语言选择页上默认选中它）。 */
  systemLanguage: Lang;
  prefs: Prefs;
  recentFiles: RecentFile[];
  /** 窗口里已经有打开的文件（界面重新加载后恢复现场时使用）。 */
  session: SessionState | null;
  /** 该文件有尚未处理的崩溃恢复数据。 */
  recovery: RecoveryInfo | null;
  /** 窗口一出现就要显示密码框的文件（双击了文件、拖到了图标上，没有窗口时从菜单选了新建、打开）。 */
  offer: Offer | null;
  /** 窗口一出现就要显示的对话框（没有任何窗口时从菜单点了“关于”或“使用说明”）。 */
  pendingInfo: 'about' | 'help' | null;
  /** 自动化测试模式。 */
  testMode: boolean;
}

// ---------------------------------------------------------------------------
// IPC 包装
// ---------------------------------------------------------------------------

export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: ErrorInfo };

export type { Range, SearchOptions, Snippet };
