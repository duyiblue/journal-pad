/** 界面状态。只放数据和最简单的更新；有流程的操作在 actions.ts。 */

import { create } from 'zustand';
import type { Lang, Messages } from '../../shared/i18n';
import type { SearchOptions, Snippet } from '../../shared/search';
import {
  DEFAULT_PREFS,
  type ArticleMeta,
  type Category,
  type Change,
  type Prefs,
  type RecentFile,
  type RecoveryInfo,
  type SearchResponse,
  type SessionInfo,
  type SessionState,
  type Stars,
  type Tag,
} from '../../shared/types';
import type { Nav, TimeSel } from './derive';
import type { CiteTarget } from './editor/citation';

export type DialogState =
  | { kind: 'password-open'; path: string }
  | { kind: 'password-create'; path: string }
  | { kind: 'password-change' }
  | { kind: 'recovery' }
  | { kind: 'manage'; tab: 'categories' | 'tags' }
  | { kind: 'history'; articleId: string }
  /** 字数统计。scope：“整个文件”那一页算哪些文章——全部，还是列表里现在列着的这些。 */
  | { kind: 'stats'; tab: 'entry' | 'file'; scope: 'all' | 'list' }
  /** 一篇文章的被引列表。places：引用它的各篇（id）在哪儿引的，打开之前先取来（见 actions.ts 的 openCited）。 */
  | { kind: 'cited'; list: CitedList; places: ReadonlyMap<string, Snippet[]> }
  /** 被引排名。at 见 CitedList。 */
  | { kind: 'ranking'; at?: string }
  | { kind: 'delete-category'; id: string }
  /** 插入一处链接（edit：修改原有的一处）。url、name：两个框里先填着什么；name 是 null，显示的字不能在这里改（见 actions.ts 的 askLink）。 */
  | { kind: 'link'; articleId: string; edit: boolean; url: string; name: string | null }
  /** 从聊天截图里取出一段聊天记录（见 ChatShotDialog.tsx）。 */
  | { kind: 'chat-shot'; articleId: string }
  | { kind: 'export' }
  | { kind: 'time-range' }
  | { kind: 'defaults' }
  | { kind: 'about' }
  | { kind: 'help' }
  | {
      kind: 'prompt';
      /** 对话框上的标题、说明、按钮用哪一组文案（见 i18n 的 ask）：存的是哪一组，而不是文字本身，换语言时跟着变。 */
      text: PromptText;
      /** 返回错误提示（字符串）表示不通过；返回 null 表示通过并关闭。 */
      submit: (value: string) => Promise<string | null>;
    };

/**
 * 看的是哪篇文章的被引列表（见 CitedDialog.tsx）。year：只列这一年里引用它的。
 * at：打开时停在哪一行——从那一行去了别处，现在又回来了。
 */
export interface CitedList {
  articleId: string;
  year?: number;
  at?: string;
}

export type PromptText = keyof Messages['ask'];

/** 正在做的、做完之前谁也不能动的事（屏幕中间显示的那句话见 i18n 的 busy）。 */
export type BusyKind = keyof Messages['busy'];

/**
 * 跳走之前所在的地方：屏幕上是哪篇文章。顺着正文里的一处引用跳走的，pos 是那处引用后面的位置；
 * 从一篇文章的被引列表跳走的，cited 是那个列表。
 */
export type CiteLeap = { articleId: string; pos: number } | { articleId: string; cited: CitedList };

/** “返回”最多记这么多步。 */
const TRAIL_LIMIT = 50;

export interface Toast {
  id: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface AppState {
  phase: 'loading' | 'welcome' | 'workspace';
  /** 这台电脑上还没选过界面语言：先显示语言选择页，别的都等选完再说。 */
  chooseLanguage: boolean;
  /** 按系统语言猜的那一种（语言选择页上默认选中它）。 */
  systemLanguage: Lang;
  platform: 'darwin' | 'win32' | 'linux';
  appVersion: string;
  testMode: boolean;
  prefs: Prefs;
  recentFiles: RecentFile[];

  // ---- 当前文件 ----
  info: SessionInfo | null;
  categories: Category[];
  tags: Tag[];
  articles: Map<string, ArticleMeta>;
  recovery: RecoveryInfo | null;

  // ---- 浏览与筛选 ----
  nav: Nav;
  tagFilter: string[];
  tagMode: 'all' | 'any';
  starFilter: Stars[];
  timeSel: TimeSel | null;
  query: string;
  searchOptions: SearchOptions;
  /** 最近一次检索的结果；query 为空时为 null。 */
  search: SearchResponse | null;

  // ---- 编辑 ----
  currentId: string | null;
  titleDraft: string;
  findOpen: boolean;
  /**
   * 打开查找条时预填的内容及要跳到的位置（来自跨文章检索、选中的文字）。
   * query 为 null 表示“查找词保持不变，只是把焦点放回查找框”。
   */
  findSeed: { query: string | null; options: SearchOptions; index?: number; nonce: number } | null;
  lastCategoryId: string | null;
  /**
   * 顺着引用（或者反过来，从被引列表）一路跳过来的路：每跳一次记下出发的地方，最近的在最后；“返回”回到最后这一处，并把它从这里拿掉。
   * 只是这一次打开文件期间的浏览记录，不存进文件。
   */
  citeTrail: CiteLeap[];
  saving: boolean;
  /**
   * 正在做一件“做完之前谁也不能动”的事：“放弃未保存的修改”，或者这个文件马上要关了（见 actions.ts 的 lockPage）。
   * 期间整个页面不可操作（和有对话框开着时一样），也不能切换、新建文章；屏幕中间显示一句说明。
   */
  busy: BusyKind | null;
  /** 最近一次成功保存的时间，用于状态栏的“已保存”提示。 */
  savedFlashAt: number;

  dialog: DialogState | null;
  toasts: Toast[];
}

const emptySession = {
  info: null,
  categories: [] as Category[],
  tags: [] as Tag[],
  articles: new Map<string, ArticleMeta>(),
  recovery: null,
  nav: { kind: 'all' } as Nav,
  tagFilter: [] as string[],
  tagMode: 'all' as const,
  starFilter: [] as Stars[],
  timeSel: null,
  query: '',
  search: null,
  currentId: null,
  titleDraft: '',
  findOpen: false,
  findSeed: null,
  lastCategoryId: null,
  citeTrail: [] as CiteLeap[],
  saving: false,
  busy: null,
  savedFlashAt: 0,
};

export const useStore = create<AppState>()(() => ({
  phase: 'loading',
  chooseLanguage: false,
  systemLanguage: 'zh',
  platform: 'darwin',
  appVersion: '',
  testMode: false,
  prefs: { ...DEFAULT_PREFS },
  recentFiles: [],
  searchOptions: {},
  dialog: null,
  toasts: [],
  ...emptySession,
}));

export const getState = useStore.getState;
export const setState = useStore.setState;

/** 进入一个文件的工作区。 */
export function loadSession(session: SessionState, recovery: RecoveryInfo | null): void {
  const articles = new Map<string, ArticleMeta>();
  for (const a of session.articles) articles.set(a.id, a);
  setState({
    ...emptySession,
    phase: 'workspace',
    info: session.info,
    categories: session.categories,
    tags: session.tags,
    articles,
    recovery,
    dialog: recovery ? { kind: 'recovery' } : null,
  });
}

/** 文件内容被整体替换（还原、恢复之后）：保留浏览位置，丢弃已失效的引用。 */
/**
 * 指着一篇已经不存在的文章（或一个已经不存在的类别）的对话框什么都画不出来，却仍然把整个页面挡在后面
 *（页面是 inert 的，菜单命令也被挡掉），只能关窗口。所以数据一变就核对：对象没了，对话框跟着关。
 */
function pruneDialog(dialog: DialogState | null, articles: Map<string, ArticleMeta>, categories: Category[]): DialogState | null {
  if (dialog && 'articleId' in dialog && !articles.has(dialog.articleId)) return null;
  if (dialog?.kind === 'cited' && !articles.has(dialog.list.articleId)) return null;
  if (dialog?.kind === 'delete-category' && !categories.some((c) => c.id === dialog.id)) return null;
  return dialog;
}

export function replaceSessionData(session: SessionState): void {
  const articles = new Map<string, ArticleMeta>();
  for (const a of session.articles) articles.set(a.id, a);
  const s = getState();
  const nav: Nav =
    s.nav.kind === 'category' && !session.categories.some((c) => c.id === (s.nav as { id: string }).id)
      ? { kind: 'all' }
      : s.nav;
  const tagIds = new Set(session.tags.map((t) => t.id));
  setState({
    info: session.info,
    categories: session.categories,
    tags: session.tags,
    articles,
    nav,
    tagFilter: s.tagFilter.filter((t) => tagIds.has(t)),
    search: null,
    // 记下的位置是按替换之前的正文数的，不作数了。
    citeTrail: [],
    dialog: pruneDialog(s.dialog, articles, session.categories),
  });
}

export function clearSession(): void {
  setState({ ...emptySession, phase: 'welcome', dialog: null });
}

/** 合并主进程返回的增量。 */
export function applyChange(change: Change): void {
  const s = getState();
  const patch: Partial<AppState> = { info: change.info };
  if (change.articles?.length || change.removedIds?.length) {
    const articles = new Map(s.articles);
    for (const a of change.articles ?? []) articles.set(a.id, a);
    for (const id of change.removedIds ?? []) articles.delete(id);
    patch.articles = articles;
    // 已经不存在的文章回不去了，它的被引列表也一样。
    const there = (leap: CiteLeap): boolean => articles.has(leap.articleId) && (!('cited' in leap) || articles.has(leap.cited.articleId));
    if (!s.citeTrail.every(there)) patch.citeTrail = s.citeTrail.filter(there);
  }
  if (change.categories) {
    patch.categories = change.categories;
    if (s.nav.kind === 'category' && !change.categories.some((c) => c.id === (s.nav as { id: string }).id)) {
      patch.nav = { kind: 'all' };
    }
    if (s.lastCategoryId && !change.categories.some((c) => c.id === s.lastCategoryId)) patch.lastCategoryId = null;
  }
  if (change.tags) {
    patch.tags = change.tags;
    const ids = new Set(change.tags.map((t) => t.id));
    if (s.tagFilter.some((t) => !ids.has(t))) patch.tagFilter = s.tagFilter.filter((t) => ids.has(t));
  }
  const dialog = pruneDialog(s.dialog, patch.articles ?? s.articles, patch.categories ?? s.categories);
  if (dialog !== s.dialog) patch.dialog = dialog;
  setState(patch);
}

/** 跳走了：记下出发的地方。 */
export function pushCiteLeap(leap: CiteLeap): void {
  setState((s) => ({ citeTrail: [...s.citeTrail, leap].slice(-TRAIL_LIMIT) }));
}

/** 被引的文章现在的样子（引用显示它的标题、日期）；已经不存在就是 null。 */
export function citeTarget(id: string): CiteTarget | null {
  const meta = getState().articles.get(id);
  return meta ? { title: meta.title, inherent: meta.inherent, trashed: meta.deletedAt !== null } : null;
}

let toastSeq = 0;

export function toast(message: string, level: Toast['level'] = 'info', ttlMs = level === 'error' ? 8000 : 4000): void {
  const id = ++toastSeq;
  setState((s) => ({ toasts: [...s.toasts.filter((t) => t.message !== message), { id, level, message }].slice(-4) }));
  window.setTimeout(() => dismissToast(id), ttlMs);
}

export function dismissToast(id: number): void {
  setState((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
}

export function openDialog(dialog: DialogState): void {
  setState({ dialog });
}

export function closeDialog(): void {
  setState({ dialog: null });
}
