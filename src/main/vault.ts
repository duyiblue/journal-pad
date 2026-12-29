/**
 * Vault：一个已解锁文件在内存里的全部状态，以及对它的所有修改操作。纯内存、不碰磁盘。
 *
 * 核心是“两份状态”：
 *   - saved   ：磁盘上那一版（上次按 Ctrl-S 时的样子）；
 *   - working ：用户眼前的样子。
 * 两者共享没改过的文章记录（同一个对象）。记录本身不可变，修改就是换一个新对象，
 * 所以“哪些文章有未保存的改动”只需比较对象是否相同。
 * 关闭文件而不保存 = 直接丢掉 working；保存 = 把 working 变成新的 saved。
 *
 * 历史记录（历次修改时间、可恢复的旧版本）只属于 saved 一侧，只在保存时增长。
 *
 * 批注跟着文章走，和正文分开记：写批注、改批注是没保存的改动（要存进文件、进恢复日志），但不算修改这篇文章——
 * 修改时间、修改次数、历史版本、字数都不变，恢复历史版本也不动批注。类别、标签、星、固有时间也都是这样。
 *
 * 图片按内容认，每一张只存一份。正文里的图片节点只记着它的 id；这里记着有哪些图片、各用哪把密钥（ImageRecord），
 * 它们的字节不在内存里，放在哪儿由 ImageStore 管。保存时只留还用得着的图片（各篇文章和它们的历史版本里用到的）。
 */

import { createHash, randomBytes } from 'node:crypto';
import { docAssets, isAssetId } from '../shared/assets';
import { citePlaces, docCites } from '../shared/cite';
import { JournalPadError } from '../shared/errors';
import { catalog, LANGS, t, type NameKind } from '../shared/i18n';
import { countText, docToText, EMPTY_DOC, hasContent, makeExcerpt } from '../shared/text';
import { isValidStamp, stampDay, toLocalStamp } from '../shared/time';
import type {
  ArticleHistory,
  ArticleInput,
  ArticleMeta,
  ArticlePatch,
  Category,
  DayWords,
  DocJson,
  FileSettings,
  Note,
  RecoveryInfo,
  Snippet,
  Stars,
  Tag,
} from '../shared/types';
import {
  checkImageRecord,
  checkNotes,
  encodePayload,
  isStars,
  packJson,
  PAYLOAD_VERSION,
  unpackJson,
  type ArticleEntry,
  type BlobRef,
  type ImageRecord,
  type IndexJson,
} from './storage/codec';
import { thinVersions } from './storage/retention';
import { refreshTimeZone } from './timeZone';

// ---------------------------------------------------------------------------
// 正文内容
// ---------------------------------------------------------------------------

/**
 * 一篇文章某一时刻的正文（文档 JSON）。逻辑上不可变；
 * 内部同时可以持有“JSON 字符串”和“压缩后的字节”两种形态，按需互相转换。
 * assets 是正文里用到的图片（id）：从文件里读出来的正文，取文件索引里记着的那一份；新写的正文，当场从文档里找出来。
 */
export class Content {
  private jsonStr: string | undefined;
  private packedBuf: Buffer | undefined;
  private packedCodec = 0;
  private citeIds: readonly string[] | undefined;

  private constructor(
    json: string | undefined,
    packed: Buffer | undefined,
    codec: number,
    readonly assets: readonly string[],
  ) {
    this.jsonStr = json;
    this.packedBuf = packed;
    this.packedCodec = codec;
  }

  static fromJson(json: string, assets: readonly string[]): Content {
    return new Content(json, undefined, 0, assets);
  }

  static fromPacked(buf: Buffer, codec: number, assets: readonly string[]): Content {
    return new Content(undefined, buf, codec, assets);
  }

  get json(): string {
    return this.jsonStr ?? unpackJson(this.packedBuf!, this.packedCodec);
  }

  pack(): { buf: Buffer; codec: number } {
    if (!this.packedBuf) {
      const p = packJson(this.jsonStr!);
      this.packedBuf = p.buf;
      this.packedCodec = p.codec;
    }
    return { buf: this.packedBuf, codec: this.packedCodec };
  }

  /** 正文里引用了哪些文章（id，每篇一次）。打开文件时每一篇都要看：绝大多数没有引用，先看有没有这个词，省得都解析一遍。 */
  get cites(): readonly string[] {
    if (!this.citeIds) {
      try {
        this.citeIds = this.json.includes('"citation"') ? docCites(this.parseStrict()) : NO_CITES;
      } catch {
        this.citeIds = NO_CITES; // 读不出来的正文，打开那一篇时会报错；不能在这里就让整个文件打不开
      }
    }
    return this.citeIds;
  }

  /** 已有压缩形态时，可以丢掉 JSON 字符串以节省内存。 */
  releaseJson(): void {
    if (this.packedBuf) this.jsonStr = undefined;
  }

  equals(other: Content): boolean {
    if (this === other) return true;
    if (
      this.packedBuf &&
      other.packedBuf &&
      this.packedCodec === other.packedCodec &&
      this.packedBuf.equals(other.packedBuf)
    ) {
      return true;
    }
    return this.json === other.json;
  }

  /** 还留着原始 JSON 字符串的（也就是这次运行里新写的、还没落盘的）内容，保存前自检用。 */
  get pendingJson(): string | undefined {
    return this.jsonStr;
  }

  /**
   * 解析成文档；读不出来就抛错。
   * 给界面看的内容必须走这里：悄悄当成空文档的话，用户一动笔就会把原文覆盖掉。
   */
  parseStrict(): DocJson {
    let doc: unknown;
    try {
      doc = JSON.parse(this.json);
    } catch (err) {
      if (err instanceof JournalPadError) throw err;
      doc = null;
    }
    if (!doc || typeof doc !== 'object' || (doc as DocJson).type !== 'doc') {
      throw new JournalPadError('CORRUPT', t().errors.articleUnreadable);
    }
    return doc as DocJson;
  }

  /** 宽松版本：读不出来就当作空文档。只用于检索这类“读不出来也不该报错”的场合。 */
  parse(): DocJson {
    try {
      return this.parseStrict();
    } catch {
      return structuredClone(EMPTY_DOC);
    }
  }
}

const textCache = new WeakMap<Content, string>();

/** 正文的纯文本（用于检索），按需计算并缓存。 */
export function contentText(content: Content): string {
  let text = textCache.get(content);
  if (text === undefined) {
    text = docToText(content.parse());
    textCache.set(content, text);
  }
  return text;
}

// ---------------------------------------------------------------------------
// 记录类型
// ---------------------------------------------------------------------------

export interface ArticleState {
  readonly id: string;
  readonly title: string;
  readonly categoryId: string;
  readonly tagIds: readonly string[];
  readonly stars: Stars;
  readonly inherent: string;
  readonly createdAt: number;
  readonly editedAt: number;
  readonly deletedAt: number | null;
  readonly words: number;
  readonly chars: number;
  readonly excerpt: string;
  readonly content: Content;
  readonly notes: readonly Note[];
}

interface VersionState {
  readonly t: number;
  readonly title: string;
  readonly words: number;
  readonly content: Content;
}

interface HistoryState {
  readonly modified: readonly number[];
  readonly versions: readonly VersionState[];
}

/** 写进索引的那几项“这一版是什么时候、第几次、由谁保存的”。 */
interface SaveMeta {
  app: string;
  savedAt: number;
  saveCount: number;
  rev: string;
  writer: string | null;
  writerSeq: number;
}

interface Snapshot {
  settings: FileSettings;
  categories: readonly Category[];
  tags: readonly Tag[];
  articles: Map<string, ArticleState>;
}

const NO_TIMES: readonly number[] = Object.freeze([]);
const NO_VERSIONS: readonly VersionState[] = Object.freeze([]);
const NO_ASSETS: readonly string[] = Object.freeze([]);
const NO_CITES: readonly string[] = Object.freeze([]);
const NO_NOTES: readonly Note[] = Object.freeze([]);
const NO_IMAGES: ReadonlySet<string> = new Set();

/** 恢复日志里的正文（JSON 字符串）用到的图片。 */
function assetsOfJson(json: string): string[] {
  try {
    return docAssets(JSON.parse(json) as DocJson);
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 恢复日志的数据形态
// ---------------------------------------------------------------------------

export interface JournalArticle {
  id: string;
  title: string;
  cat: string;
  tags: string[];
  /** 几颗星；没有星就省略。 */
  stars?: Stars;
  inherent: string;
  created: number;
  edited: number;
  deleted: number | null;
  words: number;
  chars: number;
  excerpt: string;
  /** 文档 JSON 字符串；省略表示正文与上次保存时相同。 */
  doc?: string;
  /** 全部批注；没有就省略。 */
  notes?: Note[];
}

export interface JournalData {
  v: 1;
  fileId: string;
  baseRev: string;
  baseSaveCount: number;
  baseSavedAt: number;
  writtenAt: number;
  /** 写这份日志的那一次“打开”的标识，以及当时已经做了多少步修改（见 Vault.isJournalSuperseded）。 */
  session?: string;
  seq?: number;
  /** 写日志时文件所在的路径（由 FileSession 填写）。文件被移动之后，靠它判断日志该归谁。 */
  path?: string;
  settings?: FileSettings;
  categories?: Category[];
  tags?: Tag[];
  articles: JournalArticle[];
  /** 已从回收站永久删除（但磁盘上那一版里还有）的文章。 */
  purged: string[];
  /**
   * 日志里的正文用到、磁盘上那一版文件里却还没有的图片。图片本身不在日志里（太大，不能每隔一两秒就重写一遍），
   * 而是一张一个文件，放在日志旁边（见 FileSession）；解开它们的密钥只在这里有。
   */
  assets?: ImageRecord[];
}

/** 这次保存里新打包的一块正文：它在文件里的位置，以及它本来的样子。 */
export interface FreshBlob {
  ref: BlobRef;
  json: string;
}

/** 一份内容的 id：字节 SHA-256 的前 16 字节，base64url。所以同一张图只会有一份。 */
export function assetId(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest().subarray(0, 16).toString('base64url');
}

/** 要写进文件的一版内容。它是拍下来的快照：之后 vault 里再怎么改，都与它无关。 */
export interface SaveContent {
  /** 用得着的图片（正文、历史版本里用到的），每张一次。 */
  images: readonly ImageRecord[];
  /**
   * 没有文章用着、但这次打开期间还认得的图片：撤销、粘贴可能把它们找回来。文件里要是有，就继续带着，只是索引里不提；
   * 下次打开就没有谁认得它们了，它们占的地方成了空地。用过它的文章都被永久删除了的不在内：那些跟着文章一起消失。
   */
  spare: readonly ImageRecord[];
  /** 图片在文件里都摆好之后，生成正文块的 payload。at：每张图片从图片区的第几个字节开始。 */
  build: (at: ReadonlyMap<string, number>) => BuiltPayload;
}

export interface BuiltPayload {
  /** 要加密写入的 payload（分段）。 */
  parts: Buffer[];
  articleCount: number;
  /** 保存前自检时，要逐一确认“从文件里读回来和原来一模一样”的内容。 */
  fresh: FreshBlob[];
}

export interface PreparedSave extends SaveContent {
  /** 这次保存涉及（相对上一版有改动）的文章 id：保存之后它们的“有改动”标记会变。 */
  touched: string[];
  /** 文件成功落盘之后调用，把内存状态切换到“已保存”。 */
  commit: () => void;
}

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const MAX_NAME_LEN = 60;
const MAX_TITLE_LEN = 300;
const MAX_TAGS_PER_ARTICLE = 64;
const MAX_DOC_JSON_CHARS = 20_000_000;

function newId(bytes = 9): string {
  return randomBytes(bytes).toString('base64url');
}

/** 把控制字符和行分隔符换成空格（标题、名称都必须是单行文本）。 */
function stripControl(s: string): string {
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    out += c < 0x20 || c === 0x7f || c === 0x2028 || c === 0x2029 ? ' ' : s[i];
  }
  return out;
}

function cleanName(name: unknown, kind: NameKind): string {
  if (typeof name !== 'string') throw new JournalPadError('INVALID', t().errors.nameInvalid(kind));
  const n = stripControl(name).replace(/\s+/g, ' ').trim();
  if (!n) throw new JournalPadError('INVALID', t().errors.nameEmpty(kind));
  if ([...n].length > MAX_NAME_LEN) throw new JournalPadError('INVALID', t().errors.nameTooLong(kind, MAX_NAME_LEN));
  return n;
}

function nameKey(name: string): string {
  return name.normalize('NFKC').toLowerCase();
}

function cleanTitle(title: unknown): string {
  if (typeof title !== 'string') throw new JournalPadError('INVALID', t().errors.titleInvalid);
  const clean = stripControl(title);
  return [...clean].length > MAX_TITLE_LEN ? [...clean].slice(0, MAX_TITLE_LEN).join('') : clean;
}

function sameTagSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((t) => set.has(t));
}

function sameNamedList(a: readonly Category[], b: readonly Category[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  return a.every((x, i) => {
    const y = b[i]!;
    return x.id === y.id && x.name === y.name && x.createdAt === y.createdAt;
  });
}

function sameSettings(a: FileSettings, b: FileSettings): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** 批注都过了 checkNotes 这一关，字段齐全、先后一样，所以写成 JSON 比就行。 */
function sameNotes(a: readonly Note[], b: readonly Note[]): boolean {
  return a === b || (a.length === b.length && JSON.stringify(a) === JSON.stringify(b));
}

/** 标题和正文都一样。只有它们变了才算修改过文章，别的（类别、标签、星、日期、批注）都不算。 */
function sameText(a: ArticleState, b: ArticleState): boolean {
  return a.title === b.title && a.content.equals(b.content);
}

function sameArticle(a: ArticleState, b: ArticleState): boolean {
  return (
    a.categoryId === b.categoryId &&
    a.stars === b.stars &&
    a.inherent === b.inherent &&
    a.deletedAt === b.deletedAt &&
    sameTagSet(a.tagIds, b.tagIds) &&
    sameNotes(a.notes, b.notes) &&
    sameText(a, b)
  );
}

const noteWordsCache = new WeakMap<readonly Note[], number>();

/** 一篇文章的批注一共多少字。 */
function noteWords(notes: readonly Note[]): number {
  if (notes.length === 0) return 0;
  let words = noteWordsCache.get(notes);
  if (words === undefined) {
    words = notes.reduce((n, note) => n + countText(note.text).words, 0);
    noteWordsCache.set(notes, words);
  }
  return words;
}

/**
 * 界面交来的正文：序列化，并顺便算出纯文本、用到的图片，以及它有没有“东西”（有字，或者有引用、图片、表格；
 * 只放了一张图片的新文章不是空白草稿，离开它的时候不能把它连同那张图片一起清掉）。
 */
function serializeDoc(doc: unknown): { json: string; text: string; assets: string[]; ink: boolean } {
  if (!doc || typeof doc !== 'object' || (doc as DocJson).type !== 'doc') {
    throw new JournalPadError('INVALID', t().errors.docInvalid);
  }
  let json: string;
  try {
    json = JSON.stringify(doc);
  } catch {
    throw new JournalPadError('INVALID', t().errors.docUnserializable);
  }
  if (json.length > MAX_DOC_JSON_CHARS) throw new JournalPadError('INVALID', t().errors.docTooLarge);
  return { json, text: docToText(doc as DocJson), assets: docAssets(doc as DocJson), ink: hasContent(doc as DocJson) };
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

export class Vault {
  readonly fileId: string;
  readonly createdAt: number;
  savedAt: number;
  saveCount: number;
  rev: string;

  /** 每次修改操作加一；用来判断恢复日志是否需要重写。 */
  mutationCount = 0;
  /** 兜底修复（悬空的类别/标签引用）真正动过数据的次数。平时永远是 0。 */
  repairCount = 0;
  /** 这一次“打开”的随机标识：会写进恢复日志，也会写进这次打开期间保存的文件。 */
  readonly sessionId = newId();

  /** 磁盘上那一版是哪次打开写下的，以及当时那次打开的 mutationCount。 */
  private savedWriter: string | null;
  private savedWriterSeq: number;

  private s: Snapshot;
  private w: Snapshot;
  private hist: Map<string, HistoryState>;
  private readonly dirtyIds = new Set<string>();
  /**
   * 这次打开期间新建、之后类别/标签/星/固有时间都没被动过的文章。
   * 其中标题和正文也都还空着的，叫“空白草稿”：它不算改动（不提示保存、不进恢复日志、不写进文件），
   * 用户离开它时可以悄悄清掉。一旦写了字或改了属性，它就是一篇普通的新文章。
   */
  private readonly drafts = new Set<string>();
  /** 这个文件里的图片：从文件里读出来的，加上这次打开期间放进来的（哪怕后来又不用了：撤销还可能把它找回来）。 */
  private readonly images: Map<string, ImageRecord>;
  /** 磁盘上那一版文件里有的图片。 */
  private savedImages: Set<string>;
  /** 这次打开期间，每篇文章的正文里出现过的图片（后来去掉了的也算：撤销还可能把它找回来）。 */
  private readonly seenImages = new Map<string, Set<string>>();

  private constructor(init: {
    fileId: string;
    createdAt: number;
    savedAt: number;
    saveCount: number;
    rev: string;
    writer: string | null;
    writerSeq: number;
    saved: Snapshot;
    hist: Map<string, HistoryState>;
    images: Map<string, ImageRecord>;
  }) {
    this.fileId = init.fileId;
    this.createdAt = init.createdAt;
    this.savedAt = init.savedAt;
    this.saveCount = init.saveCount;
    this.rev = init.rev;
    this.savedWriter = init.writer;
    this.savedWriterSeq = init.writerSeq;
    this.s = init.saved;
    this.w = {
      settings: init.saved.settings,
      categories: init.saved.categories,
      tags: init.saved.tags,
      articles: new Map(init.saved.articles),
    };
    this.hist = init.hist;
    this.images = init.images;
    this.savedImages = new Set(init.images.keys());
  }

  static createEmpty(now: number): Vault {
    return new Vault({
      fileId: newId(12),
      createdAt: now,
      savedAt: 0,
      saveCount: 0,
      rev: newId(),
      writer: null,
      writerSeq: 0,
      saved: { settings: {}, categories: [], tags: [], articles: new Map() },
      hist: new Map(),
      images: new Map(),
    });
  }

  /** 从解开的正文块（见 codec.ts 的 decodePayload）重建。 */
  static fromIndex(index: IndexJson, blobArea: Buffer): Vault {
    const slice = (ref: BlobRef): Buffer => blobArea.subarray(ref[0], ref[0] + ref[1]);
    const images = new Map<string, ImageRecord>();
    for (const { at: _at, ...image } of index.assets) images.set(image.id, image);
    const contents = new Map<string, Content>();
    // 几处引用同一块正文时（比如只改了标题的那一版），它们用到的图片当然也一样。
    const contentAt = (ref: BlobRef, used: readonly string[] = NO_ASSETS): Content => {
      const key = `${ref[0]}:${ref[1]}:${ref[2]}`;
      let c = contents.get(key);
      if (!c) {
        c = Content.fromPacked(slice(ref), ref[2], used);
        contents.set(key, c);
      }
      return c;
    };
    const articles = new Map<string, ArticleState>();
    const hist = new Map<string, HistoryState>();
    for (const a of index.articles) {
      articles.set(a.id, {
        id: a.id,
        title: a.title,
        categoryId: a.cat,
        tagIds: a.tags,
        stars: a.stars ?? 0,
        inherent: a.inherent,
        createdAt: a.created,
        editedAt: a.edited,
        deletedAt: a.deleted,
        words: a.words,
        chars: a.chars,
        excerpt: a.excerpt,
        content: contentAt(a.blob, a.assets),
        notes: a.notes ?? NO_NOTES,
      });
      hist.set(a.id, {
        modified: a.modified,
        versions: a.versions.map((v) => ({ t: v.t, title: v.title, words: v.words, content: contentAt(v.blob, v.assets) })),
      });
    }
    return new Vault({
      fileId: index.fileId,
      createdAt: index.createdAt,
      savedAt: index.savedAt,
      saveCount: index.saveCount,
      rev: index.rev,
      writer: index.writer ?? null,
      writerSeq: index.wseq ?? 0,
      saved: { settings: index.settings, categories: index.categories, tags: index.tags, articles },
      hist,
      images,
    });
  }

  // ---- 读取 ----------------------------------------------------------------

  get categories(): readonly Category[] {
    return this.w.categories;
  }

  get tags(): readonly Tag[] {
    return this.w.tags;
  }

  get settings(): FileSettings {
    return this.w.settings;
  }

  private isBlank(a: ArticleState): boolean {
    return a.title === '' && a.chars === 0 && a.notes.length === 0 && a.deletedAt === null && this.drafts.has(a.id);
  }

  /** 这篇文章是不是“空白草稿”（新建之后从来没有过内容、也没改过任何属性）。 */
  isBlankDraft(id: string): boolean {
    const a = this.w.articles.get(id);
    return !!a && this.isBlank(a);
  }

  private blankDraftCount(): number {
    let n = 0;
    for (const id of this.drafts) if (this.isBlankDraft(id)) n++;
    return n;
  }

  /** 有没有值得保存的改动。空白草稿不算。 */
  get isDirty(): boolean {
    return (
      this.dirtyIds.size > this.blankDraftCount() ||
      this.w.categories !== this.s.categories ||
      this.w.tags !== this.s.tags ||
      this.w.settings !== this.s.settings
    );
  }

  get articleCount(): number {
    return this.w.articles.size;
  }

  get dirtyArticleCount(): number {
    return this.dirtyIds.size - this.blankDraftCount();
  }

  /** 相对上次保存有出入（新建、修改、永久删除）的文章 id，空白草稿也在内。 */
  dirtyArticleIds(): string[] {
    return [...this.dirtyIds];
  }

  hasArticle(id: string): boolean {
    return this.w.articles.has(id);
  }

  getState(id: string): ArticleState {
    const a = this.w.articles.get(id);
    if (!a) throw new JournalPadError('NOT_FOUND', t().errors.articleNotFound);
    return a;
  }

  states(): IterableIterator<ArticleState> {
    return this.w.articles.values();
  }

  toMeta(a: ArticleState): ArticleMeta {
    const saved = this.s.articles.get(a.id);
    const h = this.hist.get(a.id);
    return {
      id: a.id,
      title: a.title,
      categoryId: a.categoryId,
      tagIds: [...a.tagIds],
      stars: a.stars,
      inherent: a.inherent,
      createdAt: a.createdAt,
      editedAt: a.editedAt,
      deletedAt: a.deletedAt,
      words: a.words,
      chars: a.chars,
      excerpt: a.excerpt,
      noteCount: a.notes.length,
      noteWords: noteWords(a.notes),
      cites: a.content.cites.filter((id) => id !== a.id),
      modifiedCount: h?.modified.length ?? 0,
      versionCount: h?.versions.length ?? 0,
      dirty: saved !== a && !this.isBlank(a),
      isNew: !saved,
    };
  }

  getMeta(id: string): ArticleMeta {
    return this.toMeta(this.getState(id));
  }

  listMetas(): ArticleMeta[] {
    const out: ArticleMeta[] = [];
    for (const a of this.w.articles.values()) out.push(this.toMeta(a));
    return out;
  }

  getDoc(id: string): DocJson {
    return this.getState(id).content.parseStrict();
  }

  getNotes(id: string): Note[] {
    return [...this.getState(id).notes];
  }

  getHistory(id: string): ArticleHistory {
    const a = this.getState(id);
    const h = this.hist.get(id);
    return {
      createdAt: a.createdAt,
      modified: [...(h?.modified ?? NO_TIMES)],
      versions: (h?.versions ?? NO_VERSIONS).map((v) => ({ t: v.t, title: v.title, words: v.words })),
      savedWords: this.s.articles.get(id)?.words ?? null,
    };
  }

  getVersionDoc(id: string, time: number): { title: string; doc: DocJson } {
    this.getState(id);
    const v = this.hist.get(id)?.versions.find((x) => x.t === time);
    if (!v) throw new JournalPadError('NOT_FOUND', t().errors.versionNotFound);
    return { title: v.title, doc: v.content.parseStrict() };
  }

  /** ids 这些文章里引用 target 的每一处（见 InvokeApi.getCitePlaces）。已经不在了的文章是空的。 */
  citePlaces(target: string, ids: readonly string[]): Snippet[][] {
    const find = (id: string): ArticleState | null => this.w.articles.get(id) ?? null;
    return ids.map((id) => citePlaces(find(id)?.content.parse() ?? EMPTY_DOC, target, find));
  }

  /**
   * 每天实际写了多少字，只算 ids 这些文章；按日期从旧到新。
   *
   * 不另外记账，从历史版本推算：一篇文章先后的样子是各个旧版本、上次保存的那一版、眼前还没保存的这一版，
   * 每一个比前一个多（少）的字数，算在它最后一次改动的那天。一篇文章同一天里的几次合起来，算净增或净减。
   * 旧版本会自动精简，但每天最后一个总是留着的（见 retention.ts），所以按天算出来的不受影响。
   * 批注也是那天写下的字：每一条算在写它的那天（后来改过也不挪）。
   */
  writingLog(ids: readonly string[]): DayWords[] {
    refreshTimeZone();
    const days = new Map<string, DayWords>();
    for (const id of ids) {
      const cur = this.w.articles.get(id);
      if (!cur || this.isBlank(cur)) continue;
      const saved = this.s.articles.get(id);
      const states = (this.hist.get(id)?.versions ?? NO_VERSIONS).map((v) => ({ t: v.t, words: v.words }));
      if (saved) states.push({ t: saved.editedAt, words: saved.words });
      if (cur !== saved) states.push({ t: cur.editedAt, words: cur.words });

      /** 这篇文章每天净增的字数（减少了就是负的）。 */
      const net = new Map<string, number>();
      let before = 0;
      for (const { t: time, words } of states) {
        const day = stampDay(toLocalStamp(time));
        net.set(day, (net.get(day) ?? 0) + words - before);
        before = words;
      }
      /** 这篇文章每天写了多少字的批注。 */
      const noted = new Map<string, number>();
      for (const note of cur.notes) {
        const day = stampDay(toLocalStamp(note.createdAt));
        noted.set(day, (noted.get(day) ?? 0) + countText(note.text).words);
      }
      for (const day of new Set([...net.keys(), ...noted.keys()])) {
        const total = days.get(day) ?? { day, added: 0, removed: 0, entries: 0 };
        const n = net.get(day) ?? 0;
        total.added += Math.max(n, 0) + (noted.get(day) ?? 0);
        total.removed += Math.max(-n, 0);
        total.entries++;
        days.set(day, total);
      }
    }
    return [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1));
  }

  // ---- 图片 ----------------------------------------------------------------

  /**
   * 记下一张放进来的图片（字节已经由 FileSession 存好了）。
   * 放进来本身不算改动：正文里用上它（界面插入图片节点，同步过来）才算；一直没用上的不会写进文件。
   */
  addImage(image: ImageRecord): void {
    if (!this.images.has(image.id)) this.images.set(image.id, image);
  }

  /** 不再认这张图片（它的字节找不到了，或者放弃了全部修改）。以后要是又放进来一次，就是一张新图片。 */
  forgetImage(id: string): void {
    this.images.delete(id);
    this.savedImages.delete(id);
  }

  hasImage(id: string): boolean {
    return this.images.has(id);
  }

  getImage(id: string): ImageRecord {
    const image = isAssetId(id) ? this.images.get(id) : undefined;
    if (!image) throw new JournalPadError('NOT_FOUND', t().errors.imageNotFound);
    return image;
  }

  /**
   * 这份正文用到了文件里还没有的图片：就算文字和文件里的一模一样，也得再保存一次。
   * （一张图片找不到了，照原样重新放一次，正文就是这样。）
   */
  private usesUnsavedImage(content: Content): boolean {
    return content.assets.some((id) => this.images.has(id) && !this.savedImages.has(id));
  }

  // ---- 修改：文章 -----------------------------------------------------------

  /** 和文件里的那一版（saved）没有差别，不需要再保存。 */
  private matchesFile(a: ArticleState, saved: ArticleState): boolean {
    return sameArticle(a, saved) && !this.usesUnsavedImage(a.content);
  }

  /** 一篇文章用过的图片：现在的正文、历史版本里的，加上这次打开期间出现过的。 */
  private everUsedBy(id: string): Set<string> {
    const out = new Set(this.seenImages.get(id));
    const versions = this.hist.get(id)?.versions ?? NO_VERSIONS;
    for (const c of [this.s.articles.get(id)?.content, this.w.articles.get(id)?.content, ...versions.map((v) => v.content)]) {
      for (const image of c?.assets ?? NO_ASSETS) out.add(image);
    }
    return out;
  }

  /** 用过它的文章都已经永久删除了的图片。 */
  private orphanedImages(): Set<string> {
    const out = new Set<string>();
    for (const id of new Set([...this.s.articles.keys(), ...this.seenImages.keys()])) {
      if (!this.w.articles.has(id)) for (const image of this.everUsedBy(id)) out.add(image);
    }
    if (out.size) for (const id of this.w.articles.keys()) for (const image of this.everUsedBy(id)) out.delete(image);
    return out;
  }

  private put(next: ArticleState): ArticleState {
    if (next.content.assets.length) this.seenImages.set(next.id, new Set([...(this.seenImages.get(next.id) ?? []), ...next.content.assets]));
    const saved = this.s.articles.get(next.id);
    let rec = next;
    if (saved && this.matchesFile(next, saved)) {
      rec = saved; // 改回了和磁盘上一模一样的内容：直接换回已保存的那个对象，这篇文章就不再算“有改动”。
    } else if (saved && sameText(next, saved)) {
      rec = { ...next, editedAt: saved.editedAt }; // 标题和正文改回去了，改过的是别的（比如写了批注）：不算修改过
    }
    this.w.articles.set(rec.id, rec);
    if (rec === saved) this.dirtyIds.delete(rec.id);
    else this.dirtyIds.add(rec.id);
    return rec;
  }

  private requireCategory(id: unknown): string {
    if (typeof id !== 'string' || !this.w.categories.some((c) => c.id === id)) {
      throw new JournalPadError('INVALID', t().errors.categoryNotFound);
    }
    return id;
  }

  private cleanTagIds(ids: unknown): string[] {
    if (!Array.isArray(ids)) throw new JournalPadError('INVALID', t().errors.tagListInvalid);
    const known = new Set(this.w.tags.map((t) => t.id));
    const out: string[] = [];
    for (const id of ids) {
      if (typeof id !== 'string' || !known.has(id)) throw new JournalPadError('INVALID', t().errors.tagNotFound);
      if (!out.includes(id)) out.push(id);
    }
    if (out.length > MAX_TAGS_PER_ARTICLE) throw new JournalPadError('INVALID', t().errors.tooManyTags);
    return out;
  }

  createArticle(
    input: { categoryId: string; inherent?: string; title?: string; doc?: DocJson; tagIds?: string[] },
    now: number,
  ): ArticleMeta {
    const categoryId = this.requireCategory(input.categoryId);
    const tagIds = input.tagIds ? this.cleanTagIds(input.tagIds) : [];
    refreshTimeZone();
    const inherent = input.inherent ?? toLocalStamp(now);
    if (!isValidStamp(inherent)) throw new JournalPadError('INVALID', t().errors.inherentInvalid);
    const { json, text, assets, ink } = serializeDoc(input.doc ?? EMPTY_DOC);
    const stats = countText(text);
    let id = newId();
    while (this.w.articles.has(id) || this.s.articles.has(id)) id = newId();
    const content = Content.fromJson(json, assets);
    textCache.set(content, text);
    const rec = this.put({
      id,
      title: cleanTitle(input.title ?? ''),
      categoryId,
      tagIds,
      stars: 0,
      inherent,
      createdAt: now,
      editedAt: now,
      deletedAt: null,
      words: stats.words,
      chars: stats.chars,
      excerpt: makeExcerpt(text),
      content,
      notes: NO_NOTES,
    });
    // 只有一上来就是空白的才算“空白草稿”；带着内容或标题建出来的，以后清空了也是一篇普通文章。
    if (rec.title === '' && !ink) this.drafts.add(id);
    this.mutationCount++;
    return this.toMeta(rec);
  }

  /** 更新标题、正文、批注。标题或正文确实变了才会刷新修改时间：写批注不算修改文章。 */
  updateArticle(id: string, input: ArticleInput, now: number): ArticleMeta {
    const cur = this.getState(id);
    let next: ArticleState = cur;
    if (input.title !== undefined) {
      const title = cleanTitle(input.title);
      if (title !== cur.title) next = { ...next, title };
    }
    if (input.doc !== undefined) {
      const { json, text, assets } = serializeDoc(input.doc);
      if (json !== cur.content.json) {
        const stats = countText(text);
        // 如果正好改回了磁盘上那一版的内容，直接复用同一个对象（省空间，也便于判断“没有改动”）。
        const savedContent = this.s.articles.get(id)?.content;
        const fresh = Content.fromJson(json, assets);
        const content = savedContent && savedContent.json === json && !this.usesUnsavedImage(fresh) ? savedContent : fresh;
        textCache.set(content, text);
        next = { ...next, content, words: stats.words, chars: stats.chars, excerpt: makeExcerpt(text) };
      }
    }
    if (next !== cur) next = { ...next, editedAt: now };
    if (input.notes !== undefined) {
      const notes = checkNotes(input.notes);
      if (!notes) throw new JournalPadError('INVALID', t().errors.notesInvalid);
      if (!sameNotes(notes, cur.notes)) next = { ...next, notes };
    }
    if (next === cur) return this.toMeta(cur);
    // 有过内容（或标题、批注）的新文章从此是一篇普通文章。之后即使又被清空，也不再当作可以悄悄清掉的草稿：
    // 界面那边它的撤销历史里还留着那些内容，用户可能回来找。
    if (this.drafts.has(id) && (next.title !== '' || next.notes.length > 0 || hasContent(next.content.parse()))) this.drafts.delete(id);
    const rec = this.put(next);
    this.mutationCount++;
    return this.toMeta(rec);
  }

  /** 修改类别、标签、星、固有时间。这些不算“修改内容”，不影响修改时间。 */
  setMeta(id: string, patch: ArticlePatch): ArticleMeta {
    const cur = this.getState(id);
    let next: ArticleState = cur;
    if (patch.categoryId !== undefined && patch.categoryId !== cur.categoryId) {
      next = { ...next, categoryId: this.requireCategory(patch.categoryId) };
    }
    if (patch.tagIds !== undefined) {
      const tagIds = this.cleanTagIds(patch.tagIds);
      if (!sameTagSet(tagIds, cur.tagIds) || tagIds.some((t, i) => t !== cur.tagIds[i])) next = { ...next, tagIds };
    }
    if (patch.stars !== undefined && patch.stars !== cur.stars) {
      if (!isStars(patch.stars)) throw new JournalPadError('INVALID', t().errors.starsInvalid);
      next = { ...next, stars: patch.stars };
    }
    if (patch.inherent !== undefined && patch.inherent !== cur.inherent) {
      if (!isValidStamp(patch.inherent)) throw new JournalPadError('INVALID', t().errors.inherentInvalid);
      next = { ...next, inherent: patch.inherent };
    }
    if (next === cur) return this.toMeta(cur);
    this.drafts.delete(id); // 用户动过它的属性：不再是可以悄悄清掉的草稿
    const rec = this.put(next);
    this.mutationCount++;
    return this.toMeta(rec);
  }

  /** 移入回收站。 */
  trash(ids: readonly string[], now: number): ArticleMeta[] {
    const out: ArticleMeta[] = [];
    for (const id of ids) {
      const cur = this.w.articles.get(id);
      if (!cur || cur.deletedAt !== null) continue;
      this.drafts.delete(id);
      out.push(this.toMeta(this.put({ ...cur, deletedAt: now })));
    }
    if (out.length) this.mutationCount++;
    return out;
  }

  /** 从回收站还原。 */
  restore(ids: readonly string[]): ArticleMeta[] {
    const out: ArticleMeta[] = [];
    for (const id of ids) {
      const cur = this.w.articles.get(id);
      if (!cur || cur.deletedAt === null) continue;
      out.push(this.toMeta(this.put({ ...cur, deletedAt: null })));
    }
    if (out.length) this.mutationCount++;
    return out;
  }

  /** 永久删除（连同历史版本；保存之后不可恢复）。返回实际删掉的 id。 */
  purge(ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
      if (!this.w.articles.delete(id)) continue;
      this.drafts.delete(id);
      if (this.s.articles.has(id)) this.dirtyIds.add(id);
      else this.dirtyIds.delete(id);
      out.push(id);
    }
    if (out.length) this.mutationCount++;
    return out;
  }

  /**
   * 永久删除其中**此刻在回收站里**的那些，返回实际删掉的 id。界面上的“永久删除”“清空回收站”走这里：
   * 要删哪些是界面在用户确认之前定下的，而确认之前（或者界面还没收到回话的时候）文章可能已经被还原——
   * 不在回收站里的文章，不能因为一份过时的名单被永久删除。
   */
  purgeTrashed(ids: readonly string[]): string[] {
    return this.purge(ids.filter((id) => this.w.articles.get(id)?.deletedAt != null));
  }

  /**
   * 清掉其中仍是“空白草稿”的那些，返回实际清掉的 id。
   * 界面在用户离开一篇新建的文章时调用：是不是空白由这里按当前内容判断，
   * 所以“刚敲的字还在路上”时也不会误删（那些字先到，草稿就不再空白）。
   */
  discardBlankDrafts(ids: readonly string[]): string[] {
    return this.purge(ids.filter((id) => this.isBlankDraft(id)));
  }

  // ---- 修改：类别与标签 -----------------------------------------------------

  private setCategories(list: readonly Category[]): void {
    this.w.categories = sameNamedList(list, this.s.categories) ? this.s.categories : list;
    this.mutationCount++;
  }

  private setTags(list: readonly Tag[]): void {
    this.w.tags = sameNamedList(list, this.s.tags) ? this.s.tags : list;
    this.mutationCount++;
  }

  private assertNameFree(list: readonly Category[], name: string, kind: NameKind, exceptId?: string): void {
    const key = nameKey(name);
    if (list.some((x) => x.id !== exceptId && nameKey(x.name) === key)) {
      throw new JournalPadError('INVALID', t().errors.nameTaken(kind));
    }
  }

  private newListId(list: readonly Category[]): string {
    let id = newId(6);
    while (list.some((x) => x.id === id)) id = newId(6);
    return id;
  }

  addCategory(name: string, now: number): Category {
    const n = cleanName(name, 'category');
    this.assertNameFree(this.w.categories, n, 'category');
    const cat: Category = { id: this.newListId(this.w.categories), name: n, createdAt: now };
    this.setCategories([...this.w.categories, cat]);
    return cat;
  }

  renameCategory(id: string, name: string): void {
    const n = cleanName(name, 'category');
    if (!this.w.categories.some((c) => c.id === id)) throw new JournalPadError('NOT_FOUND', t().errors.categoryNotFound);
    this.assertNameFree(this.w.categories, n, 'category', id);
    this.setCategories(this.w.categories.map((c) => (c.id === id ? { ...c, name: n } : c)));
  }

  /** 删除类别。如果还有文章（含回收站里的）属于它，必须指定这些文章改归到哪个类别。 */
  deleteCategory(id: string, reassignTo?: string): ArticleMeta[] {
    if (!this.w.categories.some((c) => c.id === id)) throw new JournalPadError('NOT_FOUND', t().errors.categoryNotFound);
    const members: ArticleState[] = [];
    for (const a of this.w.articles.values()) if (a.categoryId === id) members.push(a);
    const changed: ArticleMeta[] = [];
    if (members.length > 0) {
      if (reassignTo === undefined || reassignTo === id) {
        throw new JournalPadError('INVALID', t().errors.categoryNotEmpty);
      }
      const target = this.requireCategory(reassignTo);
      for (const a of members) changed.push(this.toMeta(this.put({ ...a, categoryId: target })));
    }
    this.setCategories(this.w.categories.filter((c) => c.id !== id));
    return changed;
  }

  reorderCategories(ids: readonly string[]): void {
    this.setCategories(reorder(this.w.categories, ids));
  }

  addTag(name: string, now: number): Tag {
    const n = cleanName(name, 'tag');
    this.assertNameFree(this.w.tags, n, 'tag');
    const tag: Tag = { id: this.newListId(this.w.tags), name: n, createdAt: now };
    this.setTags([...this.w.tags, tag]);
    return tag;
  }

  renameTag(id: string, name: string): void {
    const n = cleanName(name, 'tag');
    if (!this.w.tags.some((tag) => tag.id === id)) throw new JournalPadError('NOT_FOUND', t().errors.tagNotFound);
    this.assertNameFree(this.w.tags, n, 'tag', id);
    this.setTags(this.w.tags.map((t) => (t.id === id ? { ...t, name: n } : t)));
  }

  /** 删除标签，并把它从所有文章上摘掉。 */
  deleteTag(id: string): ArticleMeta[] {
    if (!this.w.tags.some((tag) => tag.id === id)) throw new JournalPadError('NOT_FOUND', t().errors.tagNotFound);
    const changed: ArticleMeta[] = [];
    for (const a of [...this.w.articles.values()]) {
      if (!a.tagIds.includes(id)) continue;
      changed.push(this.toMeta(this.put({ ...a, tagIds: a.tagIds.filter((t) => t !== id) })));
    }
    this.setTags(this.w.tags.filter((t) => t.id !== id));
    return changed;
  }

  reorderTags(ids: readonly string[]): void {
    this.setTags(reorder(this.w.tags, ids));
  }

  /**
   * 丢弃所有未保存的改动，回到上次保存时的状态。
   *
   * 不要夹在 prepareSave() 和它的 commit() 之间调用：那样保存成功之后，内存里是旧内容、文件里是新内容，
   * 旧内容还会被标成“有未保存的修改”。FileSession 让“放弃修改”和保存排同一条队，保证不会这样交错。
   */
  revert(): void {
    this.w = {
      settings: this.s.settings,
      categories: this.s.categories,
      tags: this.s.tags,
      articles: new Map(this.s.articles),
    };
    this.dirtyIds.clear();
    this.drafts.clear();
    this.seenImages.clear(); // 界面也重新来过，撤销历史都不在了
    this.mutationCount++;
  }

  // ---- 保存 ----------------------------------------------------------------

  /**
   * 拍下要写入磁盘的内容。此时内存状态还没有变；
   * 只有文件确实写成功、调用了 commit() 之后，working 才成为新的 saved。
   * 这样写盘失败（磁盘满、无权限……）时，未保存的改动和脏标记都原样保留。
   * without：这些图片当作没有（字节找不到了，见 FileSession.writeFile）。
   */
  prepareSave(now: number, appVersion: string, without: ReadonlySet<string> = NO_IMAGES): PreparedSave {
    refreshTimeZone(); // 精简旧版本要看它们各是哪一天的
    // 兜底：万一内存里出现了悬空引用（所有修改入口都会校验，按理不会发生），
    // 先就地修好再保存。“任何时候都能把当前内容存下来”比“发现不一致就拒绝保存”重要。
    if (this.repairReferences(now)) this.mutationCount++;
    const settings = this.w.settings;
    const categories = this.w.categories;
    const tags = this.w.tags;
    const articles = new Map(this.w.articles);
    // 空白草稿不写进文件：它留在内存里，等用户真的写了东西再说。
    for (const id of this.drafts) if (this.isBlankDraft(id)) articles.delete(id);
    const touched = [...this.dirtyIds].filter((id) => articles.has(id) || this.s.articles.has(id));

    const nextHist = new Map<string, HistoryState>();
    for (const [id, cur] of articles) {
      const saved = this.s.articles.get(id);
      const old = this.hist.get(id);
      let modified = old?.modified ?? NO_TIMES;
      let versions = old?.versions ?? NO_VERSIONS;
      if (!saved) {
        modified = [cur.editedAt];
      } else if (cur !== saved && !sameText(cur, saved)) {
        const lastT = versions.length > 0 ? versions[versions.length - 1]!.t : Number.NEGATIVE_INFINITY;
        versions = [
          ...versions,
          { t: Math.max(saved.editedAt, lastT + 1), title: saved.title, words: saved.words, content: saved.content },
        ];
        modified = [...modified, cur.editedAt];
      }
      versions = thinVersions(versions, now);
      nextHist.set(id, old && old.modified === modified && old.versions === versions ? old : { modified, versions });
    }

    const orphans = this.orphanedImages();
    const rev = newId();
    const saveCount = this.saveCount + 1;
    const writerSeq = this.mutationCount; // 这一刻为止的所有修改都在这次保存里
    const content = this.contentOf({ settings, categories, tags, articles }, nextHist, { without, orphans }, {
      app: appVersion,
      savedAt: now,
      saveCount,
      rev,
      writer: this.sessionId,
      writerSeq,
    });

    return {
      ...content,
      touched,
      commit: () => {
        // 永久删除了：图片和它的密钥也一起忘掉。（写盘期间又被粘贴到别处的除外；再算一遍要赶在换成新的 saved 之前。）
        const stillOrphans = this.orphanedImages();
        for (const id of orphans) if (stillOrphans.has(id)) this.images.delete(id);
        for (const id of [...this.seenImages.keys()]) if (!this.w.articles.has(id)) this.seenImages.delete(id);
        for (const id of articles.keys()) this.drafts.delete(id); // 已经进了文件，就是普通文章了
        this.s = { settings, categories, tags, articles };
        this.hist = nextHist;
        this.savedAt = now;
        this.saveCount = saveCount;
        this.rev = rev;
        this.savedWriter = this.sessionId;
        this.savedWriterSeq = writerSeq;
        this.savedImages = new Set(content.images.map((image) => image.id));
        // 保存期间（写盘是异步的）用户可能又改了东西：重新对比一遍。
        this.dirtyIds.clear();
        for (const [id, rec] of this.w.articles) if (rec !== articles.get(id)) this.put(rec);
        for (const id of articles.keys()) if (!this.w.articles.has(id)) this.dirtyIds.add(id);
        if (sameNamedList(this.w.categories, categories)) this.w.categories = categories;
        if (sameNamedList(this.w.tags, tags)) this.w.tags = tags;
        if (sameSettings(this.w.settings, settings)) this.w.settings = settings;
        for (const [id, a] of articles) {
          a.content.releaseJson();
          for (const v of nextHist.get(id)?.versions ?? NO_VERSIONS) v.content.releaseJson();
        }
        this.mutationCount++;
      },
    };
  }

  /**
   * “上次保存的那一版”的内容。修改密码时使用：
   * 换一把密钥重写磁盘文件，但不把尚未保存的改动带进去。
   */
  savedContent(appVersion: string, without: ReadonlySet<string> = NO_IMAGES): SaveContent {
    return this.contentOf(this.s, this.hist, { without, orphans: NO_IMAGES }, {
      app: appVersion,
      savedAt: this.savedAt,
      saveCount: this.saveCount,
      rev: this.rev,
      writer: this.savedWriter,
      writerSeq: this.savedWriterSeq,
    });
  }

  /** without：当作没有的图片；orphans：以后没有谁再用得着的图片，不必带着（见 SaveContent.spare）。 */
  private contentOf(
    snap: Snapshot,
    hist: Map<string, HistoryState>,
    { without, orphans }: { without: ReadonlySet<string>; orphans: ReadonlySet<string> },
    meta: SaveMeta,
  ): SaveContent {
    const used = new Map<string, ImageRecord>();
    const add = (c: Content): void => {
      for (const id of c.assets) {
        const image = this.images.get(id);
        // 图片不在（比如恢复日志旁边的图片文件丢了）：正文里那个图片节点显示成“图片缺失”。
        if (image && !without.has(id)) used.set(id, image);
      }
    };
    for (const [id, a] of snap.articles) {
      add(a.content);
      for (const v of hist.get(id)?.versions ?? NO_VERSIONS) add(v.content);
    }
    const images = [...used.values()];
    const spare = [...this.images.values()].filter(({ id }) => !used.has(id) && !orphans.has(id) && !without.has(id));
    return { images, spare, build: (at) => this.buildPayload(snap, hist, meta, images, at) };
  }

  private buildPayload(
    snap: Snapshot,
    hist: Map<string, HistoryState>,
    meta: SaveMeta,
    images: readonly ImageRecord[],
    at: ReadonlyMap<string, number>,
  ): BuiltPayload {
    const blobs: Buffer[] = [];
    const placed = new Map<Content, BlobRef>();
    const fresh: FreshBlob[] = [];
    let offset = 0;
    const place = (c: Content): BlobRef => {
      let ref = placed.get(c);
      if (!ref) {
        const json = c.pendingJson;
        const { buf, codec } = c.pack();
        ref = [offset, buf.length, codec];
        placed.set(c, ref);
        blobs.push(buf);
        offset += buf.length;
        if (json !== undefined) fresh.push({ ref, json });
      }
      return ref;
    };
    /** 一份正文用到的图片；一张也没有就是 undefined（索引里省略）。 */
    const imagesOf = (c: Content): string[] | undefined => (c.assets.length ? [...c.assets] : undefined);

    const entries: ArticleEntry[] = [];
    for (const [id, cur] of snap.articles) {
      const h = hist.get(id);
      entries.push({
        id,
        title: cur.title,
        cat: cur.categoryId,
        tags: [...cur.tagIds],
        stars: cur.stars || undefined,
        inherent: cur.inherent,
        created: cur.createdAt,
        edited: cur.editedAt,
        deleted: cur.deletedAt,
        words: cur.words,
        chars: cur.chars,
        excerpt: cur.excerpt,
        modified: [...(h?.modified ?? NO_TIMES)],
        blob: place(cur.content),
        assets: imagesOf(cur.content),
        notes: cur.notes.length ? [...cur.notes] : undefined,
        versions: (h?.versions ?? NO_VERSIONS).map((v) => ({
          t: v.t,
          title: v.title,
          words: v.words,
          blob: place(v.content),
          assets: imagesOf(v.content),
        })),
      });
    }

    const index: IndexJson = {
      v: PAYLOAD_VERSION,
      app: meta.app,
      fileId: this.fileId,
      createdAt: this.createdAt,
      savedAt: meta.savedAt,
      saveCount: meta.saveCount,
      rev: meta.rev,
      settings: snap.settings,
      categories: [...snap.categories],
      tags: [...snap.tags],
      articles: entries,
      assets: images.map(({ key, ...image }) => ({ ...image, at: at.get(image.id)!, key })),
    };
    if (meta.writer !== null) {
      index.writer = meta.writer;
      index.wseq = meta.writerSeq;
    }
    return { parts: encodePayload(index, blobs), articleCount: entries.length, fresh };
  }

  // ---- 崩溃恢复 -------------------------------------------------------------

  /** 导出“相对上次保存的全部改动”，写进恢复日志。 */
  exportJournal(now: number): JournalData {
    const articles: JournalArticle[] = [];
    const purged: string[] = [];
    const assets = new Map<string, ImageRecord>();
    for (const id of this.dirtyIds) {
      const cur = this.w.articles.get(id);
      const saved = this.s.articles.get(id);
      if (!cur) {
        if (saved) purged.push(id);
        continue;
      }
      if (this.isBlank(cur)) continue; // 空白草稿没有什么可恢复的
      const entry: JournalArticle = {
        id,
        title: cur.title,
        cat: cur.categoryId,
        tags: [...cur.tagIds],
        inherent: cur.inherent,
        created: cur.createdAt,
        edited: cur.editedAt,
        deleted: cur.deletedAt,
        words: cur.words,
        chars: cur.chars,
        excerpt: cur.excerpt,
      };
      if (cur.stars) entry.stars = cur.stars;
      if (!saved || cur.content !== saved.content) entry.doc = cur.content.json;
      if (cur.notes.length) entry.notes = [...cur.notes];
      // 正文用到、文件里却还没有的图片：要另外存一份在日志旁边。
      for (const asset of cur.content.assets) {
        const image = this.images.get(asset);
        if (image && !this.savedImages.has(asset)) assets.set(asset, image);
      }
      articles.push(entry);
    }
    const data: JournalData = {
      v: 1,
      fileId: this.fileId,
      baseRev: this.rev,
      baseSaveCount: this.saveCount,
      baseSavedAt: this.savedAt,
      writtenAt: now,
      session: this.sessionId,
      seq: this.mutationCount,
      articles,
      purged,
    };
    if (this.w.settings !== this.s.settings) data.settings = this.w.settings;
    if (this.w.categories !== this.s.categories) data.categories = [...this.w.categories];
    if (this.w.tags !== this.s.tags) data.tags = [...this.w.tags];
    if (assets.size) data.assets = [...assets.values()];
    return data;
  }

  describeJournal(j: JournalData): RecoveryInfo {
    return {
      writtenAt: j.writtenAt,
      articleCount: j.articles.length + j.purged.length,
      otherChanges: j.settings !== undefined || j.categories !== undefined || j.tags !== undefined,
      baseMatches: j.baseRev === this.rev,
      baseSavedAt: j.baseSavedAt,
    };
  }

  /**
   * 这份日志是否已经被磁盘上这一版文件“盖过”了：
   * 日志和文件出自同一次打开，而且写日志时的修改步数不超过保存时的步数——
   * 那么日志里的内容在那次保存时已经全部写进了文件（保存成功后、日志还没删干净就断电时会遇到）。
   * 这时再提示“恢复”，只会让人把更旧的文字找回来。
   */
  isJournalSuperseded(j: JournalData): boolean {
    return (
      j.session !== undefined &&
      j.seq !== undefined &&
      this.savedWriter !== null &&
      j.session === this.savedWriter &&
      j.seq <= this.savedWriterSeq
    );
  }

  /**
   * 恢复日志里的改动是否其实都已经在磁盘上那一版里了
   * （例如保存成功之后、删除日志之前断电）。是的话就不必打扰用户。
   */
  journalIsNoop(j: JournalData): boolean {
    // 文字都一样，图片却不是文件里的那一份（找不到了、坏了，重新放进来的）。
    if (j.assets?.some((image) => this.images.get(image.id)?.key !== image.key)) return false;
    if (j.settings && !sameSettings(j.settings, this.s.settings)) return false;
    if (j.categories && !sameNamedList(j.categories, this.s.categories)) return false;
    if (j.tags && !sameNamedList(j.tags, this.s.tags)) return false;
    for (const id of j.purged) if (this.s.articles.has(id)) return false;
    for (const a of j.articles) {
      const saved = this.s.articles.get(a.id);
      if (!saved) return false;
      if (
        a.title !== saved.title ||
        a.cat !== saved.categoryId ||
        (a.stars ?? 0) !== saved.stars ||
        a.inherent !== saved.inherent ||
        a.deleted !== saved.deletedAt ||
        !sameTagSet(a.tags, saved.tagIds) ||
        !sameNotes(a.notes ?? NO_NOTES, saved.notes)
      ) {
        return false;
      }
      if (a.doc !== undefined && a.doc !== saved.content.json) return false;
    }
    return true;
  }

  /**
   * 把恢复日志里的改动重新套到 working 上（结果仍是“未保存”状态，由用户决定是否保存）。
   *
   * 日志正好基于磁盘上这一版时，结果就是崩溃前的样子。
   * 基于另一版时（文件在崩溃之后被换成了别的版本），只把日志里提到的东西加进来，
   * 不动日志没提到的文章：类别表、标签表按“并集”合并，而不是整张替换。
   * found：日志用到的图片里，在它旁边找到了的那些（id）；没找到的，正文里那张图显示成“图片缺失”。
   * 文件里已经有的图片不用日志旁边的那一份（文件里的坏了，FileSession 会先让这里忘掉它）。
   */
  applyJournal(j: JournalData, now: number, found: { has(id: string): boolean } = new Set<string>()): { applied: number; skipped: number } {
    if (j.fileId !== this.fileId) throw new JournalPadError('INVALID', t().errors.recoveryWrongFile);
    for (const image of j.assets ?? []) if (found.has(image.id)) this.addImage(image);
    const sameBase = j.baseRev === this.rev;
    const catMap = new Map<string, string>();
    const tagMap = new Map<string, string>();
    if (j.settings) this.w.settings = sameSettings(j.settings, this.s.settings) ? this.s.settings : j.settings;
    if (j.categories) {
      const next = sameBase ? j.categories : mergeNamed(this.s.categories, j.categories, catMap);
      this.w.categories = sameNamedList(next, this.s.categories) ? this.s.categories : next;
    }
    if (j.tags) {
      const next = sameBase ? j.tags : mergeNamed(this.s.tags, j.tags, tagMap);
      this.w.tags = sameNamedList(next, this.s.tags) ? this.s.tags : next;
    }

    let applied = 0;
    let skipped = 0;
    for (const a of j.articles) {
      const saved = this.s.articles.get(a.id);
      let content: Content;
      let stats = { words: a.words, chars: a.chars, excerpt: a.excerpt };
      if (a.doc !== undefined) content = Content.fromJson(a.doc, assetsOfJson(a.doc));
      else if (saved) {
        // 日志说“正文和保存的一样”：正文取文件里的，字数、摘要也跟着文件里的走。
        content = saved.content;
        stats = { words: saved.words, chars: saved.chars, excerpt: saved.excerpt };
      } else {
        skipped++;
        continue;
      }
      this.put({
        id: a.id,
        title: a.title,
        categoryId: catMap.get(a.cat) ?? a.cat,
        tagIds: [...new Set(a.tags.map((t) => tagMap.get(t) ?? t))],
        stars: a.stars ?? 0,
        inherent: a.inherent,
        createdAt: a.created,
        editedAt: a.edited,
        deletedAt: a.deleted,
        ...stats,
        content,
        notes: a.notes ?? NO_NOTES,
      });
      applied++;
    }
    for (const id of j.purged) {
      if (this.w.articles.delete(id)) {
        if (this.s.articles.has(id)) this.dirtyIds.add(id);
        else this.dirtyIds.delete(id);
        applied++;
      }
    }
    this.repairReferences(now);
    this.mutationCount++;
    return { applied, skipped };
  }

  /**
   * 恢复日志如果基于另一版文件，可能出现文章引用了不存在的类别/标签。
   * 这里兜底：类别不存在的文章归入“恢复的文章”，不存在的标签直接摘掉。
   * 返回是否真的修了东西（同时 repairCount 加一，调用方据此决定要不要整体刷新界面）。
   */
  private repairReferences(now: number): boolean {
    const catIds = new Set(this.w.categories.map((c) => c.id));
    const tagIds = new Set(this.w.tags.map((t) => t.id));
    let rescueId: string | undefined;
    let repaired = false;
    for (const a of [...this.w.articles.values()]) {
      const badCat = !catIds.has(a.categoryId);
      const badTags = !a.tagIds.every((t) => tagIds.has(t));
      if (!badCat && !badTags) continue;
      repaired = true;
      let categoryId = a.categoryId;
      if (badCat) {
        if (!rescueId) {
          // 以前修过一次（当时的界面语言可能是另一种）：沿用那个类别，不再建第二个。
          const names = new Set(LANGS.map((lang) => nameKey(catalog(lang).vault.rescueCategory)));
          const existing = this.w.categories.find((c) => names.has(nameKey(c.name)));
          if (existing) rescueId = existing.id;
          else {
            const cat: Category = {
              id: this.newListId(this.w.categories),
              name: t().vault.rescueCategory,
              createdAt: now,
            };
            this.w.categories = [...this.w.categories, cat];
            rescueId = cat.id;
          }
          catIds.add(rescueId);
        }
        categoryId = rescueId;
      }
      this.put({ ...a, categoryId, tagIds: a.tagIds.filter((t) => tagIds.has(t)) });
    }
    if (repaired) this.repairCount++;
    return repaired;
  }
}

/**
 * 把日志里的类别/标签表并进文件里的那张表（两者不是同一版时使用）。
 *   - 同一个标识：以日志为准（可能改过名）；新名字和别的条目撞了就保留原名；
 *   - 文件里没有的：加到末尾；
 *   - 标识不同但同名：视为同一个，日志里对它的引用改指向文件里的那个（记在 remap 里）。
 * 文件里有、日志里没有的一律保留——宁可多留，不能让没被日志提到的文章丢掉类别或标签。
 */
function mergeNamed(base: readonly Category[], incoming: readonly Category[], remap: Map<string, string>): Category[] {
  const out = [...base];
  const indexOf = new Map(out.map((x, i) => [x.id, i]));
  const ownerOf = new Map(out.map((x) => [nameKey(x.name), x.id]));
  for (const item of incoming) {
    const at = indexOf.get(item.id);
    const owner = ownerOf.get(nameKey(item.name));
    if (at !== undefined) {
      if (owner === undefined || owner === item.id) {
        ownerOf.delete(nameKey(out[at]!.name));
        ownerOf.set(nameKey(item.name), item.id);
        out[at] = item;
      }
    } else if (owner !== undefined) {
      remap.set(item.id, owner);
    } else {
      indexOf.set(item.id, out.length);
      ownerOf.set(nameKey(item.name), item.id);
      out.push(item);
    }
  }
  return out;
}

function reorder<T extends { id: string }>(list: readonly T[], ids: readonly string[]): T[] {
  if (!Array.isArray(ids) || ids.length !== list.length || new Set(ids).size !== ids.length) {
    throw new JournalPadError('INVALID', t().errors.orderInvalid);
  }
  const byId = new Map(list.map((x) => [x.id, x]));
  return ids.map((id) => {
    const item = byId.get(id);
    if (!item) throw new JournalPadError('INVALID', t().errors.orderInvalid);
    return item;
  });
}

// ---------------------------------------------------------------------------
// 恢复日志的解析与校验
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function parseJournal(raw: unknown): JournalData {
  const fail = (): never => {
    throw new JournalPadError('CORRUPT', t().errors.recoveryInvalid);
  };
  const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
  const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  const isId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v);
  const named = (v: unknown): Category[] => {
    if (!Array.isArray(v)) return fail();
    const list = v.map((x) => {
      if (!isObj(x) || !isId(x.id) || typeof x.name !== 'string' || !x.name || !isTime(x.createdAt)) return fail();
      return { id: x.id, name: x.name, createdAt: x.createdAt };
    });
    if (new Set(list.map((x) => x.id)).size !== list.length) return fail();
    return list;
  };

  if (!isObj(raw) || raw.v !== 1 || !isId(raw.fileId) || typeof raw.baseRev !== 'string') return fail();
  if (!isCount(raw.baseSaveCount) || !isTime(raw.baseSavedAt) || !isTime(raw.writtenAt)) return fail();
  if (!Array.isArray(raw.articles) || !Array.isArray(raw.purged) || !raw.purged.every(isId)) return fail();

  const articles: JournalArticle[] = raw.articles.map((a) => {
    if (!isObj(a) || !isId(a.id) || typeof a.title !== 'string' || !isId(a.cat)) return fail();
    if (!Array.isArray(a.tags) || !a.tags.every(isId) || !isValidStamp(a.inherent)) return fail();
    if (!isTime(a.created) || !isTime(a.edited) || (a.deleted !== null && !isTime(a.deleted))) return fail();
    if (!isCount(a.words) || !isCount(a.chars) || typeof a.excerpt !== 'string') return fail();
    if (a.doc !== undefined && typeof a.doc !== 'string') return fail();
    const entry: JournalArticle = {
      id: a.id,
      title: a.title,
      cat: a.cat,
      tags: a.tags as string[],
      inherent: a.inherent,
      created: a.created,
      edited: a.edited,
      deleted: (a.deleted as number | null) ?? null,
      words: a.words,
      chars: a.chars,
      excerpt: a.excerpt,
    };
    if (a.stars !== undefined) entry.stars = isStars(a.stars) ? a.stars : fail();
    if (typeof a.doc === 'string') entry.doc = a.doc;
    if (a.notes !== undefined) entry.notes = checkNotes(a.notes) ?? fail();
    return entry;
  });

  const data: JournalData = {
    v: 1,
    fileId: raw.fileId,
    baseRev: raw.baseRev,
    baseSaveCount: raw.baseSaveCount,
    baseSavedAt: raw.baseSavedAt,
    writtenAt: raw.writtenAt,
    articles,
    purged: raw.purged as string[],
  };
  if (raw.session !== undefined || raw.seq !== undefined) {
    if (!isId(raw.session) || !isCount(raw.seq)) return fail();
    data.session = raw.session;
    data.seq = raw.seq;
  }
  if (raw.path !== undefined) {
    if (typeof raw.path !== 'string' || raw.path.length === 0 || raw.path.length > 8192) return fail();
    data.path = raw.path;
  }
  if (raw.settings !== undefined) {
    if (!isObj(raw.settings)) return fail();
    data.settings = raw.settings as FileSettings;
  }
  if (raw.categories !== undefined) data.categories = named(raw.categories);
  if (raw.tags !== undefined) data.tags = named(raw.tags);
  if (raw.assets !== undefined) {
    if (!Array.isArray(raw.assets)) return fail();
    data.assets = raw.assets.map((x) => checkImageRecord(x) ?? fail());
  }
  return data;
}
