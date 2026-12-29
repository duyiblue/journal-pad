/**
 * 明文 payload 的布局（正文块解密之后看到的东西）：
 *
 *    0.. 3  魔数 "JPDB"
 *    4.. 7  payload 版本（大端 u32，目前为 6）
 *    8..11  索引长度 L（大端 u32）
 *   12..15  保留（0）
 *   16..    索引：L 字节的 UTF-8 JSON
 *   之后    内容块区：各篇文章（及其历史版本）的正文，首尾相接
 *
 * 索引里保存所有元数据；正文通过 [偏移, 长度, 编码] 三元组引用内容块区。
 * 这样打开文件时只需解析索引，正文按需解压；保存时未改动的正文原样拷贝，不必重新序列化。
 *
 * 图片不在 payload 里，在文件的图片区（见 container.ts）；索引的 assets 记着每一张在哪儿、用哪把密钥解。
 * 批注在索引里，跟着各自的文章：它们不是正文，也没有历史版本。
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { JournalPadError } from '../../shared/errors';
import { isAssetId, isImageType, type ImageType } from '../../shared/assets';
import { t, type Messages } from '../../shared/i18n';
import { isValidStamp } from '../../shared/time';
import { NOTE_MAX_CHARS, STARS, type Category, type FileSettings, type Note, type NotePassage, type Stars, type Tag } from '../../shared/types';
import { FILE_PAD_BLOCK, sealedImageSize } from './container';

export const PAYLOAD_MAGIC = Buffer.from('JPDB', 'latin1');
export const PAYLOAD_VERSION = 6;
/**
 * 能读的最早的版本。版本 4 多了批注（articles 里的 notes），版本 5 多了聊天记录里标在消息上的日期和时间（正文里 chatMessage 的 time），
 * 版本 6 多了星（articles 里的 stars），没有别的变化：更早的文件就是没有这几样东西的文件。
 */
const OLDEST_PAYLOAD_VERSION = 3;
export const PAYLOAD_HEAD_SIZE = 16;

/** 内容块编码：0 = 原样的 UTF-8 JSON；1 = raw deflate 压缩后的 UTF-8 JSON。 */
export const CODEC_RAW = 0;
export const CODEC_DEFLATE = 1;

/** 单篇文章正文 JSON 的上限，纯粹是防御性的。 */
export const MAX_DOC_BYTES = 64 * 1024 * 1024;

export type BlobRef = [offset: number, length: number, codec: number];

export interface VersionEntry {
  t: number;
  title: string;
  words: number;
  blob: BlobRef;
  /** 这一版正文里用到的图片；没有就省略。 */
  assets?: string[];
}

export interface ArticleEntry {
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
  modified: number[];
  blob: BlobRef;
  /**
   * 正文里用到的图片；没有就省略。保存时据此只留还用得着的图片，不必解开每一篇正文去找。
   * 正文里有的就写上，哪怕文件里没有那张图（找不到了）：以后把它重新放进来，才知道这里也用着它。
   */
  assets?: string[];
  /** 批注，按写的先后；没有就省略。 */
  notes?: Note[];
  versions: VersionEntry[];
}

/** 一张图片：索引、恢复日志里记的都是这几样。字节另外存放，封成一段（见 container.ts 的 sealImage），凭 key 解开。 */
export interface ImageRecord {
  /** 原图字节 SHA-256 的前 16 字节，base64url。 */
  readonly id: string;
  readonly type: ImageType;
  /** 原图有多少字节。 */
  readonly size: number;
  /** HEIC 照片的那一段里，原图后面还跟着一份 JPEG（显示时用它），这是它的字节数；别的格式没有。 */
  readonly jpeg?: number;
  /** 这一段的密钥：32 字节随机数，base64url。 */
  readonly key: string;
}

/** 文件里的一张图片：再加上它在图片区里的位置。 */
export interface AssetEntry extends ImageRecord {
  /** 那一段从图片区的第几个字节开始（FILE_PAD_BLOCK 的整数倍）；长度由 sealedLength 算出来。 */
  readonly at: number;
}

/** 一张图片加密好的那一段有多长。 */
export function sealedLength(image: ImageRecord): number {
  return sealedImageSize(image.size + (image.jpeg ?? 0));
}

export interface IndexJson {
  v: number;
  /** 写入该文件的软件版本，仅供排查问题。 */
  app: string;
  fileId: string;
  createdAt: number;
  savedAt: number;
  saveCount: number;
  /** 每次保存都会变的随机标识，用来把恢复日志和它所基于的那一版文件对应起来。 */
  rev: string;
  /**
   * 这一版是哪一次“打开”写下的（随机标识），以及当时那次打开已经做了多少步修改。
   * 恢复日志里也记着同样的两项：同一次打开写的日志，如果步数不超过这里的 wseq，
   * 说明日志里的内容在这次保存时已经全部写进文件了，不必再提示恢复。
   */
  writer?: string;
  wseq?: number;
  settings: FileSettings;
  categories: Category[];
  tags: Tag[];
  articles: ArticleEntry[];
  assets: AssetEntry[];
}

// ---------------------------------------------------------------------------
// 内容块
// ---------------------------------------------------------------------------

export function packJson(json: string): { buf: Buffer; codec: number } {
  const raw = Buffer.from(json, 'utf8');
  if (raw.length > MAX_DOC_BYTES) throw new JournalPadError('INVALID', t().errors.docTooLarge);
  if (raw.length < 64) return { buf: raw, codec: CODEC_RAW };
  const packed = deflateRawSync(raw, { level: 6 });
  return packed.length < raw.length ? { buf: packed, codec: CODEC_DEFLATE } : { buf: raw, codec: CODEC_RAW };
}

export function unpackJson(buf: Buffer, codec: number): string {
  if (codec === CODEC_RAW) return buf.toString('utf8');
  if (codec === CODEC_DEFLATE) {
    try {
      return inflateRawSync(buf, { maxOutputLength: MAX_DOC_BYTES }).toString('utf8');
    } catch {
      throw new JournalPadError('CORRUPT', t().errors.inflateFailed);
    }
  }
  throw new JournalPadError('TOO_NEW', t().errors.unknownCodec);
}

// ---------------------------------------------------------------------------
// payload 编解码
// ---------------------------------------------------------------------------

export function encodePayload(index: IndexJson, blobs: readonly Buffer[]): Buffer[] {
  const indexBuf = Buffer.from(JSON.stringify(index), 'utf8');
  if (indexBuf.length > 0xffffffff) throw new JournalPadError('INVALID', t().errors.indexTooLarge);
  const head = Buffer.alloc(PAYLOAD_HEAD_SIZE);
  PAYLOAD_MAGIC.copy(head, 0);
  head.writeUInt32BE(PAYLOAD_VERSION, 4);
  head.writeUInt32BE(indexBuf.length, 8);
  return [head, indexBuf, ...blobs];
}

/** imageBytes：文件的图片区有多长（在文件头里），索引里的图片都得落在里面。 */
export function decodePayload(payload: Buffer, imageBytes: number): { index: IndexJson; blobArea: Buffer } {
  const end = PAYLOAD_HEAD_SIZE + (payload.length >= PAYLOAD_HEAD_SIZE ? payload.readUInt32BE(8) : 0);
  const blobArea = payload.subarray(Math.min(end, payload.length));
  return { index: readIndex(payload.subarray(0, end), blobArea.length, imageBytes), blobArea };
}

/**
 * encodePayload 的结果（还没拼成一整块）读回来：保存前自检用，不必为此再拼出一份同样大的内存。
 * blob(ref)：内容块区里 ref 指的那一段。
 */
export function decodeParts(parts: readonly Buffer[], imageBytes: number): { index: IndexJson; blob: (ref: BlobRef) => Buffer } {
  const [head, indexBuf, ...blobs] = parts;
  const starts: number[] = [];
  let areaLen = 0;
  for (const b of blobs) {
    starts.push(areaLen);
    areaLen += b.length;
  }
  const index = readIndex(Buffer.concat([head ?? Buffer.alloc(0), indexBuf ?? Buffer.alloc(0)]), areaLen, imageBytes);
  const blob = (ref: BlobRef): Buffer => {
    if (blobs.length === 0) return Buffer.alloc(0);
    // 正文是一块一块放进去的：找到 ref 开始的那一块（二分查找）。跨了块的 ref 取出来会短一截，比对时自然对不上。
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= ref[0]) lo = mid;
      else hi = mid - 1;
    }
    const at = ref[0] - starts[lo]!;
    return blobs[lo]!.subarray(at, at + ref[1]);
  };
  return { index, blob };
}

/** payload 开头的 16 字节加上索引：认出版本，解析并校验索引。blobAreaLen 是后面的内容块区有多长，imageBytes 是文件的图片区有多长。 */
function readIndex(start: Buffer, blobAreaLen: number, imageBytes: number): IndexJson {
  if (start.length < PAYLOAD_HEAD_SIZE || !start.subarray(0, 4).equals(PAYLOAD_MAGIC)) {
    throw new JournalPadError('CORRUPT', t().errors.payloadUnrecognized);
  }
  const version = start.readUInt32BE(4);
  if (version > PAYLOAD_VERSION) {
    throw new JournalPadError('TOO_NEW', t().errors.tooNew);
  }
  if (version < OLDEST_PAYLOAD_VERSION) throw new JournalPadError('CORRUPT', t().errors.payloadVersionUnknown);
  const indexLen = start.readUInt32BE(8);
  if (PAYLOAD_HEAD_SIZE + indexLen > start.length) throw new JournalPadError('CORRUPT', t().errors.indexIncomplete);
  let parsed: unknown;
  try {
    parsed = JSON.parse(start.toString('utf8', PAYLOAD_HEAD_SIZE, PAYLOAD_HEAD_SIZE + indexLen));
  } catch {
    throw new JournalPadError('CORRUPT', t().errors.indexUnparsable);
  }
  return validateIndex(parsed, blobAreaLen, imageBytes);
}

// ---------------------------------------------------------------------------
// 索引校验
//
// 文件通过了认证才会走到这里，所以内容理应是本软件写出的。这里仍然逐字段检查，
// 是为了在出现程序缺陷或版本错配时，尽早给出明确的错误，而不是带着怪数据继续运行。
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** 32 字节的 base64url。 */
const IMAGE_KEY_RE = /^[A-Za-z0-9_-]{43}$/;

/** 索引里出问题的是哪一部分（说明文字见 i18n 的 errors.indexPart）。 */
type IndexPart = keyof Messages['errors']['indexPart'];

function bad(part: IndexPart): never {
  const e = t().errors;
  throw new JournalPadError('CORRUPT', e.indexInvalid(e.indexPart[part]));
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isTime(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0;
}

function isCount(v: unknown): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0;
}

function isId(v: unknown): v is string {
  return typeof v === 'string' && ID_RE.test(v);
}

function checkBlob(v: unknown, areaLen: number): BlobRef {
  if (!Array.isArray(v) || v.length !== 3) bad('contentRef');
  const [off, len, codec] = v as unknown[];
  if (!isCount(off) || !isCount(len) || !isCount(codec) || off + len > areaLen) bad('contentRange');
  if (codec !== CODEC_RAW && codec !== CODEC_DEFLATE) bad('contentCodec');
  return [off, len, codec];
}

/** 校验一张图片的记录（索引、恢复日志里都有）；不合法就返回 null。 */
export function checkImageRecord(v: unknown): ImageRecord | null {
  if (!isObj(v) || !isAssetId(v.id) || !isImageType(v.type) || !isCount(v.size) || v.size === 0) return null;
  if (typeof v.key !== 'string' || !IMAGE_KEY_RE.test(v.key)) return null;
  const record: ImageRecord = { id: v.id, type: v.type, size: v.size, key: v.key };
  // 后面跟着 JPEG 的只有 HEIC，而 HEIC 一定跟着（没有它就显示不出来）。
  if (v.type !== 'image/heic') return v.jpeg === undefined ? record : null;
  return isCount(v.jpeg) && v.jpeg > 0 ? { ...record, jpeg: v.jpeg } : null;
}

function checkPassage(v: unknown): NotePassage | null {
  if (!isObj(v) || typeof v.quote !== 'string' || v.quote === '' || typeof v.before !== 'string' || typeof v.after !== 'string') return null;
  if (v.at !== null && !isCount(v.at)) return null;
  return { quote: v.quote, before: v.before, after: v.after, at: v.at };
}

/** 是不是一个合法的星数（索引、恢复日志、界面交来的都从这里过）。 */
export function isStars(v: unknown): v is Stars {
  return STARS.includes(v as Stars);
}

/** 校验一份批注（索引、恢复日志、界面交来的都是同样的写法）；有一条不合法就返回 null。 */
export function checkNotes(v: unknown): Note[] | null {
  if (!Array.isArray(v)) return null;
  const notes: Note[] = [];
  const ids = new Set<string>();
  for (const x of v as unknown[]) {
    if (!isObj(x) || !isId(x.id) || ids.has(x.id) || !isTime(x.createdAt) || !isTime(x.editedAt)) return null;
    if (typeof x.text !== 'string' || x.text.trim() === '' || x.text.length > NOTE_MAX_CHARS) return null;
    const passage = x.passage === null ? null : checkPassage(x.passage);
    if (x.passage !== null && !passage) return null;
    ids.add(x.id);
    notes.push({ id: x.id, text: x.text, createdAt: x.createdAt, editedAt: x.editedAt, passage });
  }
  return notes;
}

/** 图片表：每一张都合法、都在图片区里面，互不重复，也互不重叠。 */
function checkAssets(list: readonly unknown[], imageBytes: number): AssetEntry[] {
  const assets = list.map((x): AssetEntry => {
    const record = checkImageRecord(x);
    const at = (x as { at?: unknown } | null)?.at;
    if (!record || !isCount(at) || at % FILE_PAD_BLOCK !== 0) bad('asset');
    return { ...record, at };
  });
  if (new Set(assets.map((x) => x.id)).size !== assets.length) bad('duplicateAsset');
  let end = 0;
  for (const x of [...assets].sort((a, b) => a.at - b.at)) {
    if (x.at < end) bad('assetRange');
    end = x.at + sealedLength(x);
  }
  if (end > imageBytes) bad('assetRange');
  return assets;
}

/** 一份正文用到的图片列表。 */
function checkAssetList(v: unknown, part: IndexPart): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.every(isAssetId)) bad(part);
  return [...new Set(v as string[])];
}

function checkNamed(v: unknown, what: 'category' | 'tag'): Category {
  if (!isObj(v) || !isId(v.id) || typeof v.name !== 'string' || v.name.length === 0 || !isTime(v.createdAt)) bad(what);
  return { id: v.id as string, name: v.name as string, createdAt: v.createdAt as number };
}

export function validateIndex(raw: unknown, blobAreaLen: number, imageBytes: number): IndexJson {
  if (!isObj(raw)) bad('root');
  if (!isCount(raw.v) || raw.v < OLDEST_PAYLOAD_VERSION || raw.v > PAYLOAD_VERSION) bad('version');
  if (!isId(raw.fileId)) bad('fileId');
  if (!isTime(raw.createdAt) || !isTime(raw.savedAt) || !isCount(raw.saveCount)) bad('fileTimes');
  if (typeof raw.rev !== 'string' || raw.rev.length === 0 || raw.rev.length > 64) bad('rev');
  if (!Array.isArray(raw.categories) || !Array.isArray(raw.tags) || !Array.isArray(raw.articles) || !Array.isArray(raw.assets)) bad('lists');

  const assets = checkAssets(raw.assets, imageBytes);

  const categories = raw.categories.map((c) => checkNamed(c, 'category'));
  const tags: Tag[] = raw.tags.map((t) => checkNamed(t, 'tag'));
  const catIds = new Set(categories.map((c) => c.id));
  const tagIds = new Set(tags.map((t) => t.id));
  if (catIds.size !== categories.length) bad('duplicateCategory');
  if (tagIds.size !== tags.length) bad('duplicateTag');

  const seen = new Set<string>();
  const articles: ArticleEntry[] = raw.articles.map((a) => {
    if (!isObj(a) || !isId(a.id)) bad('article');
    if (seen.has(a.id as string)) bad('duplicateArticle');
    seen.add(a.id as string);
    if (typeof a.title !== 'string') bad('articleTitle');
    if (typeof a.cat !== 'string' || !catIds.has(a.cat)) bad('articleCategory');
    if (!Array.isArray(a.tags) || !a.tags.every((t) => typeof t === 'string' && tagIds.has(t))) bad('articleTags');
    if (a.stars !== undefined && !isStars(a.stars)) bad('articleStars');
    if (!isValidStamp(a.inherent)) bad('articleInherent');
    if (!isTime(a.created) || !isTime(a.edited)) bad('articleTimes');
    if (a.deleted !== null && !isTime(a.deleted)) bad('articleDeleted');
    if (!isCount(a.words) || !isCount(a.chars) || typeof a.excerpt !== 'string') bad('articleStats');
    if (!Array.isArray(a.modified) || !a.modified.every(isTime)) bad('articleModified');
    if (!Array.isArray(a.versions)) bad('articleVersions');
    const versions: VersionEntry[] = a.versions.map((v) => {
      if (!isObj(v) || !isTime(v.t) || typeof v.title !== 'string' || !isCount(v.words)) bad('versionEntry');
      const entry: VersionEntry = { t: v.t as number, title: v.title as string, words: v.words as number, blob: checkBlob(v.blob, blobAreaLen) };
      const used = checkAssetList(v.assets, 'versionEntry');
      if (used) entry.assets = used;
      return entry;
    });
    const entry: ArticleEntry = {
      id: a.id as string,
      title: a.title as string,
      cat: a.cat as string,
      tags: [...new Set(a.tags as string[])],
      inherent: a.inherent as string,
      created: a.created as number,
      edited: a.edited as number,
      deleted: (a.deleted as number | null) ?? null,
      words: a.words as number,
      chars: a.chars as number,
      excerpt: a.excerpt as string,
      modified: a.modified as number[],
      blob: checkBlob(a.blob, blobAreaLen),
      versions,
    };
    if (a.stars) entry.stars = a.stars;
    const used = checkAssetList(a.assets, 'articleAssets');
    if (used) entry.assets = used;
    if (a.notes !== undefined) entry.notes = checkNotes(a.notes) ?? bad('articleNotes');
    return entry;
  });

  const index: IndexJson = {
    v: PAYLOAD_VERSION,
    app: typeof raw.app === 'string' ? raw.app : '',
    fileId: raw.fileId as string,
    createdAt: raw.createdAt as number,
    savedAt: raw.savedAt as number,
    saveCount: raw.saveCount as number,
    rev: raw.rev as string,
    settings: isObj(raw.settings) ? (raw.settings as FileSettings) : {},
    categories,
    tags,
    articles,
    assets,
  };
  if (raw.writer !== undefined || raw.wseq !== undefined) {
    if (!isId(raw.writer) || !isCount(raw.wseq)) bad('writer');
    index.writer = raw.writer as string;
    index.wseq = raw.wseq as number;
  }
  return index;
}
