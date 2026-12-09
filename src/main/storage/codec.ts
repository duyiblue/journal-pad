/**
 * 明文 payload 的布局（解密之后看到的东西）：
 *
 *    0.. 3  魔数 "JPDB"
 *    4.. 7  payload 版本（大端 u32，目前为 1）
 *    8..11  索引长度 L（大端 u32）
 *   12..15  保留（0）
 *   16..    索引：L 字节的 UTF-8 JSON
 *   之后    内容块区：各篇文章（及其历史版本）的正文，首尾相接
 *
 * 索引里保存所有元数据；正文通过 [偏移, 长度, 编码] 三元组引用内容块区。
 * 这样打开文件时只需解析索引，正文按需解压；保存时未改动的正文原样拷贝，不必重新序列化。
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';
import { APP_NAME } from '../../shared/brand';
import { JournalPadError } from '../../shared/errors';
import { isValidStamp } from '../../shared/time';
import type { Category, FileSettings, Tag } from '../../shared/types';

export const PAYLOAD_MAGIC = Buffer.from('JPDB', 'latin1');
export const PAYLOAD_VERSION = 1;
export const PAYLOAD_HEAD_SIZE = 16;

/** 内容块编码：0 = 原始 UTF-8 JSON；1 = raw deflate 压缩后的 UTF-8 JSON。 */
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
}

export interface ArticleEntry {
  id: string;
  title: string;
  cat: string;
  tags: string[];
  inherent: string;
  created: number;
  edited: number;
  deleted: number | null;
  words: number;
  chars: number;
  excerpt: string;
  modified: number[];
  blob: BlobRef;
  versions: VersionEntry[];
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
}

// ---------------------------------------------------------------------------
// 内容块
// ---------------------------------------------------------------------------

export function packJson(json: string): { buf: Buffer; codec: number } {
  const raw = Buffer.from(json, 'utf8');
  if (raw.length > MAX_DOC_BYTES) throw new JournalPadError('INVALID', '单篇文章内容过大');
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
      throw new JournalPadError('CORRUPT', '文章内容解压失败，文件可能已损坏');
    }
  }
  throw new JournalPadError('TOO_NEW', '文件使用了本版本不认识的内容编码，请升级软件');
}

// ---------------------------------------------------------------------------
// payload 编解码
// ---------------------------------------------------------------------------

export function encodePayload(index: IndexJson, blobs: readonly Buffer[]): Buffer[] {
  const indexBuf = Buffer.from(JSON.stringify(index), 'utf8');
  if (indexBuf.length > 0xffffffff) throw new JournalPadError('INVALID', '文件索引过大');
  const head = Buffer.alloc(PAYLOAD_HEAD_SIZE);
  PAYLOAD_MAGIC.copy(head, 0);
  head.writeUInt32BE(PAYLOAD_VERSION, 4);
  head.writeUInt32BE(indexBuf.length, 8);
  return [head, indexBuf, ...blobs];
}

export function decodePayload(payload: Buffer): { index: IndexJson; blobArea: Buffer } {
  if (payload.length < PAYLOAD_HEAD_SIZE || !payload.subarray(0, 4).equals(PAYLOAD_MAGIC)) {
    throw new JournalPadError('CORRUPT', '文件内容无法识别');
  }
  const version = payload.readUInt32BE(4);
  if (version > PAYLOAD_VERSION) {
    throw new JournalPadError('TOO_NEW', `这个文件由更新版本的${APP_NAME}创建，请升级软件后再打开`);
  }
  if (version !== PAYLOAD_VERSION) throw new JournalPadError('CORRUPT', '文件内容版本无法识别');
  const indexLen = payload.readUInt32BE(8);
  if (PAYLOAD_HEAD_SIZE + indexLen > payload.length) throw new JournalPadError('CORRUPT', '文件索引不完整');
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString('utf8', PAYLOAD_HEAD_SIZE, PAYLOAD_HEAD_SIZE + indexLen));
  } catch {
    throw new JournalPadError('CORRUPT', '文件索引无法解析');
  }
  const blobArea = payload.subarray(PAYLOAD_HEAD_SIZE + indexLen);
  return { index: validateIndex(parsed, blobArea.length), blobArea };
}

// ---------------------------------------------------------------------------
// 索引校验
//
// 文件通过了认证才会走到这里，所以内容理应是本软件写出的。这里仍然逐字段检查，
// 是为了在出现程序缺陷或版本错配时，尽早给出明确的错误，而不是带着怪数据继续运行。
// ---------------------------------------------------------------------------

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function bad(what: string): never {
  throw new JournalPadError('CORRUPT', `文件索引不合法（${what}）`);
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
  if (!Array.isArray(v) || v.length !== 3) bad('内容引用');
  const [off, len, codec] = v as unknown[];
  if (!isCount(off) || !isCount(len) || !isCount(codec) || off + len > areaLen) bad('内容引用越界');
  if (codec !== CODEC_RAW && codec !== CODEC_DEFLATE) bad('内容编码');
  return [off, len, codec];
}

function checkNamed(v: unknown, what: string): Category {
  if (!isObj(v) || !isId(v.id) || typeof v.name !== 'string' || v.name.length === 0 || !isTime(v.createdAt)) bad(what);
  return { id: v.id as string, name: v.name as string, createdAt: v.createdAt as number };
}

export function validateIndex(raw: unknown, blobAreaLen: number): IndexJson {
  if (!isObj(raw)) bad('根对象');
  if (raw.v !== PAYLOAD_VERSION) bad('版本');
  if (!isId(raw.fileId)) bad('文件标识');
  if (!isTime(raw.createdAt) || !isTime(raw.savedAt) || !isCount(raw.saveCount)) bad('文件时间');
  if (typeof raw.rev !== 'string' || raw.rev.length === 0 || raw.rev.length > 64) bad('修订标识');
  if (!Array.isArray(raw.categories) || !Array.isArray(raw.tags) || !Array.isArray(raw.articles)) bad('列表');

  const categories = raw.categories.map((c) => checkNamed(c, '类别'));
  const tags: Tag[] = raw.tags.map((t) => checkNamed(t, '标签'));
  const catIds = new Set(categories.map((c) => c.id));
  const tagIds = new Set(tags.map((t) => t.id));
  if (catIds.size !== categories.length) bad('类别重复');
  if (tagIds.size !== tags.length) bad('标签重复');

  const seen = new Set<string>();
  const articles: ArticleEntry[] = raw.articles.map((a) => {
    if (!isObj(a) || !isId(a.id)) bad('文章');
    if (seen.has(a.id as string)) bad('文章重复');
    seen.add(a.id as string);
    if (typeof a.title !== 'string') bad('文章标题');
    if (typeof a.cat !== 'string' || !catIds.has(a.cat)) bad('文章类别');
    if (!Array.isArray(a.tags) || !a.tags.every((t) => typeof t === 'string' && tagIds.has(t))) bad('文章标签');
    if (!isValidStamp(a.inherent)) bad('文章固有时间');
    if (!isTime(a.created) || !isTime(a.edited)) bad('文章时间');
    if (a.deleted !== null && !isTime(a.deleted)) bad('文章删除时间');
    if (!isCount(a.words) || !isCount(a.chars) || typeof a.excerpt !== 'string') bad('文章统计');
    if (!Array.isArray(a.modified) || !a.modified.every(isTime)) bad('文章修改记录');
    if (!Array.isArray(a.versions)) bad('文章历史版本');
    const versions: VersionEntry[] = a.versions.map((v) => {
      if (!isObj(v) || !isTime(v.t) || typeof v.title !== 'string' || !isCount(v.words)) bad('历史版本');
      return { t: v.t as number, title: v.title as string, words: v.words as number, blob: checkBlob(v.blob, blobAreaLen) };
    });
    return {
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
  };
  if (raw.writer !== undefined || raw.wseq !== undefined) {
    if (!isId(raw.writer) || !isCount(raw.wseq)) bad('写入者标识');
    index.writer = raw.writer as string;
    index.wseq = raw.wseq as number;
  }
  return index;
}
