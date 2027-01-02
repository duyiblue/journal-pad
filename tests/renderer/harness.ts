/**
 * 界面逻辑的测试台：真实的 actions / store / 编辑器控制器，对面接一个“假的主进程”。
 *
 * 假的主进程并不假在数据上——它背后是一个真正的 FileSession（真实的 Vault、真实的加密文件，写在临时目录里），
 * 假的只是 Electron 那一层：这里的各个调用照着 src/main/app/ipc.ts 逐个对应着写，没有窗口、菜单和系统对话框。
 *
 * 它存在的意义是“线路可控”：界面和主进程之间的消息严格按顺序、带延迟地传递，测试可以把某一条回复
 * 扣在路上（gateReply），在这个空当里让“用户”打字、切换文章——这类时序在真实应用里只有碰巧才遇得到。
 */

import type { Node as PMNode, Slice } from '@tiptap/pm/model';
import { NodeSelection, Selection } from '@tiptap/pm/state';
import { vi } from 'vitest';
import { sanitizePrefs } from '../../src/main/app/config';
import { FileSession } from '../../src/main/fileSession';
import { searchVault } from '../../src/main/search';
import { saveResultOf, stateOf } from '../../src/main/sessionView';
import type { ConfirmOptions, ContextMenuSpec, EventMap, EventName } from '../../src/shared/api';
import { toErrorInfo, JournalPadError } from '../../src/shared/errors';
import type { ExportRequest } from '../../src/shared/export';
// 主进程那一侧的“当前语言”：这里静态导入的这一份和 FileSession / Vault 用的是同一份；
// 界面那一侧的在 bootRenderer 里随界面模块一起重新加载，是另一份——正像真实应用里两个进程各有一份。
import { setLang as setMainLang, type Lang } from '../../src/shared/i18n';
import { DEFAULT_ALIGN, docToText, LEAF_PLACEHOLDER } from '../../src/shared/text';
import { DEFAULT_PREFS, type ArticleInput, type BootState, type Change, type DocJson, type Prefs, type RecoveryInfo } from '../../src/shared/types';
import { makeTempEnv, type TempEnv } from '../unit/helpers';

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 由种子决定的一串随机数（0 到 1 之间）：随机测试用它，失败了能照样重放。 */
export function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const PW = 'correct-horse-battery';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Handler = (...args: any[]) => unknown;

interface Gate {
  method: string;
  arrived: () => void;
  hold: Promise<void>;
}

export class FakeMain {
  hasSession = true;
  /** 原生确认框的回答（按顺序取用）；用完了就按“取消”算。 */
  confirmAnswers: number[] = [];
  /** 弹出过的确认框。 */
  confirms: ConfirmOptions[] = [];
  /** 界面上报的错误。 */
  reported: { source: string; name: string }[] = [];
  /** 线路上发生过的事，按时间顺序。 */
  log: string[] = [];
  /** 单程延迟。 */
  latencyMs = 1;
  /** 启动时要不要假装有待处理的恢复数据。 */
  recovery: RecoveryInfo | null = null;
  /** 这台“电脑”上选定的界面语言（null：还没选过）。 */
  language: Lang | null = 'zh';
  /** 这台“电脑”上的界面偏好。 */
  prefs: Prefs = { ...DEFAULT_PREFS };
  /** “插入图片”对话框依次选中的图片（文件名和字节）；用完了就按“取消”算。 */
  imageChoices: { name: string; bytes: Uint8Array }[][] = [];
  /** “图片另存为”存出去的图片（id）。 */
  savedImages: string[] = [];
  /** “另存为”依次选中的路径；用完了就按“取消”算。 */
  savePaths: string[] = [];
  /** 界面要求导出过什么；“存到哪儿”依次选中的文件名，用完了就按“取消”算。 */
  exported: ExportRequest[] = [];
  exportNames: string[] = [];
  /** 界面要求弹出的右键菜单。 */
  menus: ContextMenuSpec[] = [];
  /** 要系统打开的网址、放进剪贴板的网址。 */
  opened: string[] = [];
  copied: string[] = [];

  private readonly listeners = new Map<string, Set<(payload: unknown) => void>>();
  private inTail: Promise<void> = Promise.resolve();
  private outTail: Promise<void> = Promise.resolve();
  private pending = 0;
  private gates: Gate[] = [];
  private readonly arrivals: string[] = [];
  private flushSeq = 0;
  private readonly flushWaiters = new Map<number, (unsynced: boolean) => void>();

  private constructor(
    readonly session: FileSession,
    readonly env: TempEnv,
  ) {}

  static async create(): Promise<FakeMain> {
    setMainLang('zh'); // 上一个测试可能把主进程换成了别的语言
    const env = await makeTempEnv();
    const session = await FileSession.create(env.file(), PW, env.env);
    return new FakeMain(session, env);
  }

  get vault(): FileSession['vault'] {
    return this.session.vault;
  }

  /** 主进程里这篇文章的正文（纯文字）。 */
  text(id: string): string {
    return docToText(this.vault.getDoc(id));
  }

  // ---- 线路 -----------------------------------------------------------------

  /**
   * 把下一条名为 method 的调用的“回复”扣在路上（它后面的回复也跟着排队，就像主进程卡了一下）。
   * arrived：这条调用已经到达主进程并处理完了；release()：放行。
   */
  gateReply(method: string): { arrived: Promise<void>; release: () => void } {
    let arrived!: () => void;
    let release!: () => void;
    const arrivedP = new Promise<void>((r) => (arrived = r));
    const hold = new Promise<void>((r) => (release = r));
    this.gates.push({ method, arrived, hold });
    return { arrived: arrivedP, release };
  }

  /** 等到（从现在算起）第 n 条名为 method 的调用到达主进程。 */
  waitArrival(method: string, n = 1): Promise<void> {
    const count = (): number => this.arrivals.filter((m) => m === method).length;
    const target = count() + n;
    return new Promise((resolve) => {
      const tick = (): void => {
        if (count() >= target) resolve();
        else setTimeout(tick, 0);
      };
      tick();
    });
  }

  invoke(method: string, args: unknown[]): Promise<unknown> {
    const payload = structuredClone(args);
    this.pending++;
    return new Promise((resolve) => {
      this.inTail = this.inTail
        .then(() => sleep(this.latencyMs))
        .then(() => {
          this.arrivals.push(method);
          this.log.push(`> ${method}(${summarize(payload)})`);
          let result: Promise<unknown>;
          try {
            const fn = this.handlers[method];
            if (!fn) throw new JournalPadError('INVALID', '未知的调用');
            result = Promise.resolve(fn(...payload));
          } catch (err) {
            result = Promise.reject(err);
          }
          const at = this.gates.findIndex((g) => g.method === method);
          const gate = at >= 0 ? this.gates.splice(at, 1)[0]! : null;
          gate?.arrived();
          void result
            .then(
              (value) => ({ ok: true as const, value }),
              (err: unknown) => ({ ok: false as const, error: toErrorInfo(err) }),
            )
            .then((res) => {
              const reply = structuredClone(res);
              this.outTail = this.outTail
                .then(() => gate?.hold)
                .then(() => sleep(this.latencyMs))
                .then(() => {
                  this.log.push(`< ${method} ${reply.ok ? 'ok' : reply.error.code}`);
                  this.pending--;
                  resolve(reply);
                });
            });
        });
    });
  }

  on(event: string, listener: (payload: unknown) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(listener);
    return () => set.delete(listener);
  }

  /** 主进程发给界面的事件，和回复走同一条有序的线路。 */
  emit<K extends EventName>(event: K, payload: EventMap[K]): void {
    const cloned = structuredClone(payload);
    this.outTail = this.outTail.then(() => {
      for (const fn of [...(this.listeners.get(event) ?? [])]) fn(cloned);
    });
  }

  flushDone(token: number, unsynced: boolean): void {
    this.flushWaiters.get(token)?.(unsynced);
  }

  /** 相当于主进程的 requestFlush：让界面把没同步的内容交过来，返回它是否报告“还有交不出来的”。 */
  requestFlush(): Promise<boolean> {
    return new Promise((resolve) => {
      const token = ++this.flushSeq;
      this.flushWaiters.set(token, (unsynced) => {
        this.flushWaiters.delete(token);
        resolve(unsynced);
      });
      this.emit('flush', token);
    });
  }

  /** 等到线路上没有在途的消息，并且界面的防抖定时器都已经触发过。 */
  async settle(ms = 450): Promise<void> {
    for (;;) {
      await sleep(ms);
      if (this.pending > 0) continue;
      await sleep(25);
      if (this.pending === 0) return;
    }
  }

  async dispose(): Promise<void> {
    try {
      await this.session.idle();
      if (!this.session.isClosed) await this.session.close('discard');
    } finally {
      await this.env.cleanup();
    }
  }

  // ---- 各个调用：照着 src/main/app/ipc.ts 写 ---------------------------------

  private need(): FileSession {
    if (!this.hasSession || this.session.isClosed) throw new JournalPadError('NO_SESSION', '当前没有打开的文件');
    return this.session;
  }

  private changed(change: Omit<Change, 'info'>): Change {
    const s = this.session;
    s.noteMutation();
    this.emit('session-info', s.info());
    return { ...change, info: s.info() };
  }

  handlers: Record<string, Handler> = {
    boot: (): BootState => ({
      platform: 'darwin',
      appVersion: 'test',
      language: this.language,
      systemLanguage: 'zh',
      prefs: { ...this.prefs },
      recentFiles: [],
      session: this.hasSession ? stateOf(this.session) : null,
      recovery: this.hasSession ? this.recovery : null,
      offer: null,
      pendingInfo: null,
      testMode: true,
    }),
    // 照着 config.ts 的 setPrefs：在原有的偏好上改，答复的是改完之后的整份偏好
    setPrefs: (patch: object) => {
      this.prefs = sanitizePrefs({ ...this.prefs, ...patch }, this.prefs);
      return { ...this.prefs };
    },
    setLanguage: (lang: Lang) => {
      // 照着 menu.ts 的 applyLanguage：记下来、主进程自己换过去、通知界面
      this.language = lang;
      setMainLang(lang);
      this.emit('language', lang);
    },
    removeRecent: () => [],
    reportError: (info: { source: string; name: string }) => {
      this.reported.push({ source: info.source, name: info.name });
    },
    confirm: (opts: ConfirmOptions) => {
      this.confirms.push(opts);
      return this.confirmAnswers.shift() ?? opts.cancelId ?? 1;
    },

    save: async () => {
      const s = this.need();
      const repairs = s.vault.repairCount;
      await s.save();
      this.emit('session-info', s.info());
      return saveResultOf(s, s.takeSavedIds(), repairs);
    },
    saveAs: async () => {
      const s = this.need();
      const target = this.savePaths.shift();
      if (!target) return null;
      const repairs = s.vault.repairCount;
      await s.saveAs(target);
      this.emit('session-info', s.info());
      return saveResultOf(s, s.takeSavedIds(), repairs);
    },
    revert: async () => {
      const s = this.need();
      await s.revert();
      this.emit('session-info', s.info());
      return stateOf(s);
    },
    closeFile: () => {
      this.hasSession = false;
      this.emit('session-closed', null);
      return true;
    },

    createArticle: (input: Parameters<FileSession['vault']['createArticle']>[0]) =>
      this.changed({ articles: [this.need().vault.createArticle(input, Date.now())] }),
    getArticle: (id: string) => ({ meta: this.need().vault.getMeta(id), doc: this.need().vault.getDoc(id), notes: this.need().vault.getNotes(id) }),
    updateArticle: (id: string, input: ArticleInput) =>
      this.changed({ articles: [this.need().vault.updateArticle(id, input ?? {}, Date.now())] }),
    setArticleMeta: (id: string, patch: object) => this.changed({ articles: [this.need().vault.setMeta(id, patch ?? {})] }),
    trashArticles: (ids: string[]) => this.changed({ articles: this.need().vault.trash(ids, Date.now()) }),
    restoreArticles: (ids: string[]) => this.changed({ articles: this.need().vault.restore(ids) }),
    purgeArticles: (ids: string[]) => this.changed({ removedIds: this.need().vault.purgeTrashed(ids) }),
    discardBlankDraft: (id: string) => {
      const s = this.need();
      const removedIds = s.vault.discardBlankDrafts([id]);
      if (removedIds.length === 0) return { info: s.info() };
      return this.changed({ removedIds });
    },
    getHistory: (id: string) => this.need().vault.getHistory(id),
    getVersion: (id: string, t: number) => this.need().vault.getVersionDoc(id, t),
    getCitePlaces: (target: string, ids: string[]) => this.need().vault.citePlaces(target, ids),
    getWritingLog: (ids: string[]) => this.need().vault.writingLog(ids),

    // 照着 ipc.ts 的图片那几个调用（这里不转换 HEIC）
    addImage: (bytes: Uint8Array) => this.need().addImage(bytes),
    chooseImages: async () => {
      const added: { id: string; type: string; name: string }[] = [];
      const failed: { name: string; message: string }[] = [];
      for (const { name, bytes } of this.imageChoices.shift() ?? []) {
        try {
          added.push({ ...(await this.need().addImage(bytes)), name });
        } catch (err) {
          failed.push({ name, message: toErrorInfo(err).message });
        }
      }
      return { added, failed };
    },
    getImage: (id: string) => this.need().readImage(id),
    lostImages: (ids: string[]) => this.need().lostImages(ids),
    saveImage: async (id: string) => {
      await this.need().readImage(id, true);
      this.savedImages.push(id);
      return true;
    },
    // 核对密码、选位置照着 ipc.ts；排版和打印要真的窗口，见 tests/e2e/export.e2e.ts
    exportArticles: async (request: ExportRequest) => {
      await this.need().checkPassword(request.password);
      const name = this.exportNames.shift() ?? null;
      if (name !== null) this.exported.push(request);
      return name;
    },
    contextMenu: (spec: ContextMenuSpec) => {
      this.menus.push(spec);
    },
    openLink: (href: string) => {
      this.opened.push(href);
    },
    copyLink: (href: string) => {
      this.copied.push(href);
    },

    addCategory: (name: string) => {
      const created = this.need().vault.addCategory(name, Date.now());
      return { ...this.changed({ categories: [...this.vault.categories] }), created };
    },
    renameCategory: (id: string, name: string) => {
      this.need().vault.renameCategory(id, name);
      return this.changed({ categories: [...this.vault.categories] });
    },
    deleteCategory: (id: string, reassignTo?: string) => {
      const articles = this.need().vault.deleteCategory(id, reassignTo);
      return this.changed({ articles, categories: [...this.vault.categories] });
    },
    addTag: (name: string) => {
      const created = this.need().vault.addTag(name, Date.now());
      return { ...this.changed({ tags: [...this.vault.tags] }), created };
    },
    renameTag: (id: string, name: string) => {
      this.need().vault.renameTag(id, name);
      return this.changed({ tags: [...this.vault.tags] });
    },
    deleteTag: (id: string) => {
      const articles = this.need().vault.deleteTag(id);
      return this.changed({ articles, tags: [...this.vault.tags] });
    },

    search: (req: { query: string; options?: { caseSensitive?: boolean; wholeWord?: boolean }; includeTrash?: boolean }) =>
      searchVault(this.need().vault, {
        query: String(req.query).slice(0, 500),
        options: { caseSensitive: req.options?.caseSensitive === true, wholeWord: req.options?.wholeWord === true },
        includeTrash: req.includeTrash === true,
      }),
  };
}

function summarize(payload: unknown[]): string {
  return payload
    .map((p) => {
      if (typeof p === 'string') return p.length > 14 ? `${p.slice(0, 12)}…` : p;
      if (Array.isArray(p)) return `[${p.length}]`;
      if (p && typeof p === 'object') {
        const o = p as ArticleInput;
        const bits: string[] = [];
        if (o.doc) bits.push(`doc="${docToText(o.doc).slice(0, 30)}"`);
        if (o.notes) bits.push(`notes=[${o.notes.map((n) => n.text.slice(0, 12)).join('|')}]`);
        if (typeof o.title === 'string') bits.push(`title="${o.title}"`);
        return `{${bits.join(' ')}}`;
      }
      return String(p);
    })
    .join(', ');
}

type Actions = typeof import('../../src/renderer/src/actions');
type Store = typeof import('../../src/renderer/src/store');
type Controller = (typeof import('../../src/renderer/src/editor/controller'))['controller'];

export interface Rig {
  main: FakeMain;
  actions: Actions;
  store: Store;
  controller: Controller;
  getState: Store['getState'];
  setState: Store['setState'];
  /** 当前文章的 id（一定有的时候用）。 */
  current: () => string;
  /** 屏幕上（编辑器里）的正文。 */
  screen: () => string;
  /**
   * 给光标所在的那条消息标日期和时间：打开输入框，依次填成 times 里的样子（null 是没填全，也就是不标），再收起。
   * 走的是输入框走的那几步，只是没有那两个框（它们见 tests/e2e/chat.e2e.ts）。光标不在一条消息里：什么都不做，返回 false。
   */
  stamp: (...times: (string | null)[]) => boolean;
  dispose: () => Promise<void>;
}

/**
 * 启动一套全新的界面逻辑，接到一个全新的假主进程上。文件里已经有一个类别“日记”，并且保存过一次。
 * prepare 可以在界面启动之前往文件里放东西。
 */
export async function bootRenderer(prepare?: (main: FakeMain, category: string) => void | Promise<void>): Promise<Rig> {
  vi.resetModules(); // 界面这几层都是模块级的单例：每次测试都要重新加载一份
  const main = await FakeMain.create();
  const category = main.vault.addCategory('日记', Date.now()).id;
  await prepare?.(main, category);
  main.session.noteMutation();
  await main.session.save();
  main.session.takeSavedIds();
  (globalThis as unknown as { __jpMain: FakeMain }).__jpMain = main;

  const actions = await import('../../src/renderer/src/actions');
  const store = await import('../../src/renderer/src/store');
  const { controller } = await import('../../src/renderer/src/editor/controller');
  const { setTime, stripTimeEdit } = await import('../../src/renderer/src/editor/chat');
  await actions.bootApp();
  return {
    main,
    actions,
    store,
    controller,
    getState: store.getState,
    setState: store.setState,
    current: () => {
      const id = store.getState().currentId;
      if (!id) throw new Error('当前没有打开的文章');
      return id;
    },
    screen: () => controller.editor.getText({ blockSeparator: '\n' }),
    stamp: (...times) => {
      if (!controller.chatCommand('editTime')) return false;
      const { view } = controller.editor;
      for (const time of times) {
        const tr = setTime(view.state, time);
        if (tr) view.dispatch(tr);
      }
      view.updateState(stripTimeEdit(view.state));
      return true;
    },
    dispose: () => main.dispose(),
  };
}

/** 模拟用户在正文里打字（一次普通的输入）。 */
export function typeText(controller: Controller, text: string): void {
  const view = controller.editor.view;
  view.dispatch(view.state.tr.insertText(text));
}

const KEYS = { Enter: 13, Tab: 9, Backspace: 8, Delete: 46 };

/** 按一个键，交给编辑器的各个扩展处理。返回有没有哪个处理了它。 */
export function press(r: Rig, key: keyof typeof KEYS, shiftKey = false): boolean {
  const { view, state } = r.controller.editor;
  const event = { key, keyCode: KEYS[key], shiftKey, ctrlKey: false, altKey: false, metaKey: false, preventDefault() {} };
  return state.plugins.some((p) => p.props.handleKeyDown?.call(p, view, event as unknown as KeyboardEvent));
}

/** 输入法开始组字：浏览器先问过编辑器的各个扩展，再把拼音放到光标处（接着用 typeText）。 */
export function startComposing(r: Rig): void {
  const { view, state } = r.controller.editor;
  for (const p of state.plugins) p.props.handleDOMEvents?.compositionstart?.call(p, view, {} as CompositionEvent);
}

/** 屏幕上（编辑器里）某段文字在文档里的位置。 */
export function rangeOf(r: Rig, needle: string): { from: number; to: number } {
  let found: { from: number; to: number } | null = null;
  r.controller.editor.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // 行内的非文字节点（硬换行、引用）各占一个位置：拼的时候给它们留一个占位符，数出来的位置才对。
    const at = node.textBetween(0, node.content.size, '', LEAF_PLACEHOLDER).indexOf(needle);
    if (at >= 0 && !found) found = { from: pos + 1 + at, to: pos + 1 + at + needle.length };
    return false;
  });
  if (!found) throw new Error(`屏幕上没有“${needle}”`);
  return found;
}

/** 选中屏幕上的某段文字。 */
export function select(r: Rig, needle: string): void {
  r.controller.editor.commands.setTextSelection(rangeOf(r, needle));
}

/** 把光标放在某段文字的第 offset 个字符之后（0 就是它前面）。 */
export function caretIn(r: Rig, needle: string, offset: number): void {
  r.controller.editor.commands.setTextSelection(rangeOf(r, needle).from + offset);
}

/** 从某段文字的第 i 个字符之后，选到另一段文字的第 j 个字符之后。 */
export function selectFrom(r: Rig, a: string, i: number, b: string, j: number): void {
  r.controller.editor.commands.setTextSelection({ from: rangeOf(r, a).from + i, to: rangeOf(r, b).from + j });
}

/** 从头选到尾，像 ⇧⌘↓、鼠标拖过全文那样：选中的是全部文字。（⌘A 选中的是整个文档，编辑器对它们的处理不一样。） */
export function selectAllText(r: Rig): void {
  const { doc } = r.controller.editor.state;
  r.controller.editor.commands.setTextSelection({ from: Selection.atStart(doc).from, to: Selection.atEnd(doc).to });
}

/** 正文最外层的第 index 块：它的位置和节点。 */
export function blockAt(r: Rig, index: number): { pos: number; node: PMNode } {
  const { doc } = r.controller.editor.state;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += doc.child(i).nodeSize;
  return { pos, node: doc.child(index) };
}

/** 选中正文最外层的第 index 块（一个物体）。 */
export function pickFigure(r: Rig, index: number): void {
  const { view } = r.controller.editor;
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, blockAt(r, index).pos)));
}

/** 剪贴板上的两份：带格式的（html，内容另外给，这里只看是哪儿来的）和纯文字的（text）。没有的那份不写。 */
export interface Clip {
  html?: string;
  text?: string;
}
/** 这个软件里复制的。 */
const OURS: Clip = { html: '<p data-pm-slice="1 1 []">' };
/** 网页、Word 这样的地方复制的；text 是它自己给的纯文字。 */
export const fromWeb = (text: string): Clip => ({ html: '<p>', text });

/**
 * 在选区处粘贴（slice 是剪贴板上的内容解析出来的样子），步骤和 ProseMirror 处理粘贴时一样，走的是编辑器自己的那些插件。
 * 不写明 clip 的，是这个软件里复制的。
 */
export function paste(r: Rig, slice: Slice, clip: Clip = OURS): void {
  const { view } = r.controller.editor;
  const { plugins } = view.state;
  for (const p of plugins) slice = p.props.transformPasted?.call(p, slice, view, false) ?? slice;
  const clipboardData = { files: [], getData: (type: string) => (type === 'text/html' ? clip.html : type === 'text/plain' ? clip.text : '') ?? '' };
  if (plugins.some((p) => p.props.handlePaste?.call(p, view, { clipboardData } as unknown as ClipboardEvent, slice))) return;
  view.dispatch(view.state.tr.replaceSelection(slice)); // 没有谁接手，编辑器自己放
}

/** 粘贴，再改成带着原来的格式。 */
export function pasteRich(r: Rig, slice: Slice, clip?: Clip): void {
  paste(r, slice, clip);
  r.controller.setPasteStyle('rich');
}

/** 复制选中的内容（和放上剪贴板的一样，套着外面的层次），粘贴到 at() 挪到的地方。rich：再改成带着原来的格式。 */
export function copyPaste(r: Rig, at: () => void, rich = false): void {
  const { doc, selection } = r.controller.editor.state;
  at();
  (rich ? pasteRich : paste)(r, doc.slice(selection.from, selection.to, true));
}

/** 一个多级列表：空格隔开一项一项，前面有几个“•”就是第几级，例如 '•一 ••二 •三'。没有写明对齐方式，像网页来的那样。 */
export function levels(text: string): DocJson {
  const lines = text.split(' ');
  const next = (): number => (lines[0] ?? '').lastIndexOf('•') + 1;
  const take = (level: number): DocJson => {
    const items: DocJson[] = [];
    while (next() >= level) {
      const line = lines.shift()!.slice(level);
      const content: DocJson[] = [{ type: 'paragraph', ...(line && { content: [{ type: 'text', text: line }] }) }];
      if (next() > level) content.push(take(level + 1));
      items.push({ type: 'listItem', content });
    }
    return { type: 'bulletList', content: items };
  };
  return take(1);
}

export function paraDoc(...lines: string[]): DocJson {
  return {
    type: 'doc',
    content: (lines.length ? lines : ['']).map((t) =>
      t ? { type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text: t }] } : { type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN } },
    ),
  };
}
