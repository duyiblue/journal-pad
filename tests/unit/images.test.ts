/**
 * 图片的存取：文件格式（索引里的图片表）、Vault 记着的图片、文件里的图片区，以及恢复日志旁边的图片文件。
 * 存取只看图片开头的签名、不解码，所以这里的“图片”是签名加随机字节。
 */

import { chmod, copyFile, readdir, readFile, rename, stat, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { backupDaily } from '../../src/main/storage/atomic';
import { decodePayload, encodePayload, sealedLength, type ImageRecord, type IndexJson } from '../../src/main/storage/codec';
import { deriveKeys, FILE_HEADER_SIZE, FILE_PAD_BLOCK, openFile, parseFileHeader } from '../../src/main/storage/container';
import { OpenFile } from '../../src/main/storage/disk';
import { readHeader, readSealed } from '../../src/main/storage/jpFile';
import { assetId, parseJournal, Vault } from '../../src/main/vault';
import { docAssets, sniffImage } from '../../src/shared/assets';
import { JournalPadError } from '../../src/shared/errors';
import { docToLines, hasContent, LEAF_PLACEHOLDER } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { crash, doc, makeTempEnv, para, payloadOf, vaultOf, type TempEnv } from './helpers';

vi.mock('../../src/shared/assets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/shared/assets')>()),
  MAX_IMAGE_BYTES: 1024 * 1024, // 上限调小，不用真的造出几十 MB 的图片
}));

/** 对下一次“写 .jp 文件”动的手脚：fail 让它失败（错误码），hold 把它扣住。 */
const G = globalThis as unknown as { __jpImageWrite: { fail?: string; arrived?: () => void; hold?: Promise<void> } | null };
G.__jpImageWrite = null;
vi.mock('../../src/main/storage/atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/atomic')>();
  return {
    ...real,
    replaceFile: async (...args: Parameters<typeof real.replaceFile>) => {
      const holder = globalThis as unknown as typeof G;
      const next = args[0].endsWith('.jp') ? holder.__jpImageWrite : null;
      if (next) {
        holder.__jpImageWrite = null;
        next.arrived?.();
        await next.hold;
        if (next.fail) throw Object.assign(new Error('write failed'), { code: next.fail });
      }
      return real.replaceFile(...args);
    },
  };
});
/** 下一次写 .jp 文件失败。 */
function failNextWrite(code = 'ENOENT'): { restore: () => void } {
  G.__jpImageWrite = { fail: code };
  return { restore: () => void (G.__jpImageWrite = null) };
}
/** 扣住下一次写 .jp 文件：arrived 是已经走到那一步，release 放行。 */
function holdNextWrite(): { arrived: Promise<void>; release: () => void } {
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((r) => (arrived = r));
  const hold = new Promise<void>((r) => (release = r));
  G.__jpImageWrite = { arrived, hold };
  return { arrived: reached, release };
}

// noClone：假装磁盘不支持克隆（U 盘、别的系统），保存时只能把图片一张张搬过去。
const disk = { noClone: false };
vi.mock('../../src/main/storage/disk', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/disk')>();
  return { ...real, cloneFile: async (from: string, to: string) => !disk.noClone && real.cloneFile(from, to) };
});
/** 这台电脑的磁盘支不支持克隆（macOS 的系统盘一定支持）。 */
const CAN_CLONE = process.platform === 'darwin';

const PW = 'correct-horse-battery';
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

/** 一张“图片”：PNG 的签名，后面是由 seed 决定的字节。 */
function png(seed: number, size = 4000): Buffer {
  const out = Buffer.alloc(size);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(out);
  let x = seed * 2654435761;
  for (let i = 8; i < size; i++) {
    x = (Math.imul(x, 1103515245) + 12345) | 0;
    out[i] = (x >>> 16) & 0xff;
  }
  return out;
}

/** 一张“HEIC 照片”：开头是 HEIC 的签名。 */
function heic(seed: number, size = 4000): Buffer {
  const out = png(seed, size);
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(4), Buffer.from('mif1heic', 'latin1')]).copy(out);
  return out;
}

/** png(seed) 在 Vault 里的样子（字节不归它管）。 */
const record = (seed: number): ImageRecord => ({ id: assetId(png(seed)), type: 'image/png', size: 4000, key: String(seed).padEnd(43, 'k') });

const caption = (text: string): DocJson => (text ? { type: 'caption', content: [{ type: 'text', text }] } : { type: 'caption' });
const image = (src: string): DocJson => ({ type: 'image', attrs: { src, width: 800, height: 600 } });
const figure = (body: DocJson, text = ''): DocJson => ({ type: 'figure', attrs: { align: 'center', width: null }, content: [body, caption(text)] });
const cell = (text: string): DocJson => ({ type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [para(text)] });
const table = (...rows: string[][]): DocJson => ({
  type: 'table',
  attrs: { widths: null },
  content: rows.map((r) => ({ type: 'tableRow', content: r.map(cell) })),
});
/** 一段文字，后面跟着几张图。 */
const withImages = (...ids: string[]): DocJson => ({ type: 'doc', content: [para('看图'), ...ids.map((id) => figure(image(id), '题注'))] });

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof JournalPadError) return err.code;
    throw err;
  }
  return 'NO_ERROR';
}

async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return String((err as { code?: unknown }).code ?? err);
  }
  return 'NO_ERROR';
}

function newVault(): { v: Vault; cat: string } {
  const v = Vault.createEmpty(T0);
  return { v, cat: v.addCategory('日记', T0).id };
}

/** 往 Vault 里记几张图片，返回它们的 id。 */
function put(v: Vault, ...seeds: number[]): string[] {
  return seeds.map((seed) => {
    v.addImage(record(seed));
    return record(seed).id;
  });
}

function save(v: Vault, now: number): Buffer {
  const prepared = v.prepareSave(now, 'test');
  const payload = payloadOf(prepared);
  prepared.commit();
  return payload;
}

const indexOf = (payload: Buffer): IndexJson => decodePayload(payload, 2 ** 40).index;

// ---------------------------------------------------------------------------

describe('图片的格式，以及正文里的图片和表格', () => {
  it('凭开头的字节认格式；HEIC 单独认出来；别的不认', () => {
    expect(sniffImage(png(1))).toBe('image/png');
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]))).toBe('image/jpeg');
    expect(sniffImage(Buffer.from('GIF89a......'))).toBe('image/gif');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    const box = (...brands: string[]): Buffer => {
      const body = Buffer.from(`ftyp${brands[0]}\0\0\0\0${brands.join('')}`, 'latin1');
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length + 4);
      return Buffer.concat([size, body, Buffer.alloc(16)]);
    };
    expect(sniffImage(box('avif', 'mif1'))).toBe('image/avif');
    expect(sniffImage(box('mif1', 'avif'))).toBe('image/avif');
    expect(sniffImage(box('heic', 'mif1'))).toBe('image/heic');
    expect(sniffImage(heic(1))).toBe('image/heic');
    expect(sniffImage(Buffer.from('%PDF-1.7'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });

  it('正文里用到的图片：去重，按出现的先后；不是图片 id 的不算', () => {
    const a = assetId(png(1));
    const b = assetId(png(2));
    expect(docAssets(withImages(b, a, b))).toEqual([b, a]);
    expect(docAssets({ type: 'doc', content: [figure(image('../../etc/passwd'))] })).toEqual([]);
  });

  it('纯文本：图片自成一行（一个占位符），题注、每个单元格里的段落各是一行；有图片或表格的正文不是空的', () => {
    const d: DocJson = {
      type: 'doc',
      content: [para('前'), figure(image(assetId(png(1))), '海边'), figure(table(['甲', '乙'], ['', '丁'])), para('后')],
    };
    expect(docToLines(d)).toEqual(['前', LEAF_PLACEHOLDER, '海边', '甲', '乙', '', '丁', '', '后']);
    expect(hasContent({ type: 'doc', content: [figure(image(assetId(png(1))))] })).toBe(true);
    expect(hasContent({ type: 'doc', content: [figure(table([''], ['']))] })).toBe(true);
    expect(hasContent(doc('', ' '))).toBe(false);
  });
});

describe('Vault：有哪些图片', () => {
  it('同一张图只记一份；放进来本身不算改动', () => {
    const { v } = newVault();
    const [a] = put(v, 1);
    v.addImage({ ...record(1), key: 'x'.repeat(43) });
    expect(v.getImage(a!)).toEqual(record(1)); // 还是先放进来的那一份
    expect(codeOf(() => v.getImage('AAAAAAAAAAAAAAAAAAAAAA'))).toBe('NOT_FOUND');
    expect(codeOf(() => v.getImage('../x'))).toBe('NOT_FOUND');
    save(v, T0 + 1);
    put(v, 3);
    expect(v.isDirty).toBe(false);
  });

  it('保存时只写正文用得着的图片；两篇文章用同一张，也只有一份', () => {
    const { v, cat } = newVault();
    const [a, b, unused] = put(v, 1, 2, 3) as [string, string, string];
    const x = v.createArticle({ categoryId: cat, doc: withImages(a, b) }, T0).id;
    const y = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const payload = save(v, T0 + 1);

    const index = indexOf(payload);
    expect(index.assets).toEqual([
      { ...record(1), at: 0 },
      { ...record(2), at: FILE_PAD_BLOCK },
    ]);
    expect(index.articles.find((e) => e.id === x)!.assets).toEqual([a, b]);
    expect(index.articles.find((e) => e.id === y)!.assets).toEqual([a]);

    const r = vaultOf(payload);
    expect(r.getImage(a)).toEqual(record(1));
    expect(r.hasImage(b)).toBe(true);
    expect(r.hasImage(unused)).toBe(false);
    expect(r.getDoc(x)).toEqual(withImages(a, b));
  });

  it('换掉的图片留在历史版本里；文章被永久删除之后，下次保存就不再写它', () => {
    const { v, cat } = newVault();
    const [a, b] = put(v, 1, 2) as [string, string];
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    save(v, T0 + 1);
    v.updateArticle(x, { doc: withImages(b) }, T0 + 2);
    const r = vaultOf(save(v, T0 + 3));
    const [old] = r.getHistory(x).versions;
    expect(r.getVersionDoc(x, old!.t).doc).toEqual(withImages(a));
    expect(r.hasImage(a)).toBe(true); // 只有旧版本还用着它

    v.trash([x], T0 + 4);
    v.purgeTrashed([x]);
    expect(indexOf(save(v, T0 + 5)).assets).toEqual([]);
    expect(v.hasImage(a)).toBe(false); // 永久删除：图片和它的密钥一起忘掉了
  });

  it('照片从甲篇粘贴到乙篇，甲篇永久删除，乙篇里又暂时去掉：乙篇还可能撤销，图片不能跟着甲篇一起忘掉', () => {
    const { v, cat } = newVault();
    const [a] = put(v, 1) as [string];
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const y = v.createArticle({ categoryId: cat, doc: doc('乙') }, T0).id;
    save(v, T0 + 1);
    v.updateArticle(y, { doc: withImages(a) }, T0 + 2);
    v.trash([x], T0 + 3);
    v.purgeTrashed([x]);
    v.updateArticle(y, { doc: doc('乙') }, T0 + 4);
    expect(indexOf(save(v, T0 + 5)).assets).toEqual([]);
    expect(v.hasImage(a)).toBe(true);
    v.updateArticle(y, { doc: withImages(a) }, T0 + 6); // 撤销
    expect(indexOf(save(v, T0 + 7)).assets.map((e) => e.id)).toEqual([a]);
    // 乙篇也永久删除，才真的没有谁用过它了
    v.trash([y], T0 + 8);
    v.purgeTrashed([y]);
    save(v, T0 + 9);
    expect(v.hasImage(a)).toBe(false);
  });

  it('要保存的内容是拍下来的快照：之后再怎么改，生成的还是那一刻的', () => {
    const { v, cat } = newVault();
    const [a, b] = put(v, 1, 2) as [string, string];
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const prepared = v.prepareSave(T0 + 1, 'test');
    v.updateArticle(x, { doc: withImages(b) }, T0 + 2);
    v.addCategory('后来的类别', T0 + 2);
    const r = vaultOf(payloadOf(prepared));
    expect(r.getDoc(x)).toEqual(withImages(a));
    expect([r.hasImage(a), r.hasImage(b), r.categories.length]).toEqual([true, false, 1]);
  });

  it('只放了一张图片（或者一个空表格）的新文章不是空白草稿：算改动，会写进文件', () => {
    const { v, cat } = newVault();
    save(v, T0);
    const x = v.createArticle({ categoryId: cat }, T0 + 1).id;
    expect(v.isBlankDraft(x)).toBe(true);
    v.updateArticle(x, { doc: withImages(...put(v, 1)) }, T0 + 2);
    expect(v.isBlankDraft(x)).toBe(false);
    const y = v.createArticle({ categoryId: cat }, T0 + 3).id;
    v.updateArticle(y, { doc: { type: 'doc', content: [figure(table([''], ['']))] } }, T0 + 4);
    expect(v.isBlankDraft(y)).toBe(false);
    expect(v.dirtyArticleCount).toBe(2);
    expect(vaultOf(save(v, T0 + 5)).articleCount).toBe(2);
  });

  it('正文里的图片找不到了（比如恢复时没能找回）：照样保存，正文原样留着', () => {
    const { v, cat } = newVault();
    const ghost = assetId(png(9));
    const x = v.createArticle({ categoryId: cat, doc: withImages(ghost) }, T0).id;
    const payload = save(v, T0 + 1);
    expect(indexOf(payload).assets).toEqual([]);
    expect(vaultOf(payload).getDoc(x)).toEqual(withImages(ghost));
  });

  it('找不到了的图片从别处重新放了进来：原来用着它的文章也算数，永久删除别处的那篇，它也不会跟着消失', () => {
    const { v, cat } = newVault();
    const x = v.createArticle({ categoryId: cat, doc: withImages(record(1).id) }, T0).id; // 图片不在
    const r = vaultOf(save(v, T0 + 1));
    put(r, 1);
    const y = r.createArticle({ categoryId: cat, doc: withImages(record(1).id) }, T0 + 2).id;
    save(r, T0 + 3);
    r.trash([y], T0 + 4);
    r.purgeTrashed([y]);
    const index = indexOf(save(r, T0 + 5));
    expect(index.articles.map((e) => e.id)).toEqual([x]);
    expect(index.assets.map((e) => e.id)).toEqual([record(1).id]);
    expect(r.hasImage(record(1).id)).toBe(true);
  });
});

describe('文件格式：图片表的校验', () => {
  /** 一个带两张图片的索引；图片区正好放得下它们。 */
  function base(): { index: IndexJson; blobArea: Buffer; a: string } {
    const { v, cat } = newVault();
    const [a, b] = put(v, 1, 2) as [string, string];
    v.createArticle({ categoryId: cat, doc: withImages(a, b) }, T0);
    return { ...decodePayload(save(v, T0 + 1), 2 * FILE_PAD_BLOCK), a };
  }

  it('格式、大小、密钥、位置不对，重复、重叠、超出图片区：一律当作损坏；文章用着文件里没有的图片是可以的', () => {
    const { index, blobArea, a } = base();
    const reload = (index: object, imageBytes = 2 * FILE_PAD_BLOCK): string =>
      codeOf(() => decodePayload(Buffer.concat(encodePayload(index as never, [blobArea])), imageBytes));
    const [one, two] = index.assets as [IndexJson['assets'][0], IndexJson['assets'][0]];
    const first = (patch: object): object => ({ ...index, assets: [{ ...one, ...patch }, two] });
    expect(reload(index)).toBe('NO_ERROR');
    expect(reload(first({ type: 'image/tiff' }))).toBe('CORRUPT');
    expect(reload(first({ size: 0 }))).toBe('CORRUPT');
    expect(reload(first({ key: 'short' }))).toBe('CORRUPT');
    expect(reload(first({ at: 100 }))).toBe('CORRUPT'); // 不是 64 KiB 的整数倍
    expect(reload(first({ at: -FILE_PAD_BLOCK }))).toBe('CORRUPT');
    expect(reload(first({ at: undefined }))).toBe('CORRUPT');
    expect(reload(first({ size: FILE_PAD_BLOCK }))).toBe('CORRUPT'); // 伸进了后一张的地方
    expect(reload(index, FILE_PAD_BLOCK)).toBe('CORRUPT'); // 图片区没有那么长
    expect(reload(index, 3 * FILE_PAD_BLOCK)).toBe('NO_ERROR'); // 有空地是可以的
    expect(reload({ ...index, assets: [one, two, { ...one, at: 2 * FILE_PAD_BLOCK }] }, 3 * FILE_PAD_BLOCK)).toBe('CORRUPT');
    expect(reload({ ...index, assets: [two] })).toBe('NO_ERROR'); // 第一张找不到了，文章还用着它
    const article = index.articles[0]!;
    expect(reload({ ...index, articles: [{ ...article, assets: [a, '../x'] }] })).toBe('CORRUPT');
    const { assets: _drop, ...noTable } = index;
    expect(reload(noTable)).toBe('CORRUPT');
    // HEIC 照片后面一定跟着一份 JPEG，别的格式一定没有
    expect(reload(first({ type: 'image/heic' }))).toBe('CORRUPT');
    expect(reload(first({ type: 'image/heic', jpeg: 1000 }))).toBe('NO_ERROR');
    expect(reload(first({ jpeg: 1000 }))).toBe('CORRUPT');
    expect(reload(first({ type: 'image/heic', jpeg: FILE_PAD_BLOCK }))).toBe('CORRUPT'); // 算上 JPEG 就伸进了后一张的地方
  });

  it('旧版本的 payload 打不开', () => {
    const { index, blobArea } = base();
    const parts = encodePayload({ ...index, v: 2 }, [blobArea]);
    parts[0]!.writeUInt32BE(2, 4);
    expect(codeOf(() => decodePayload(Buffer.concat(parts), 2 * FILE_PAD_BLOCK))).toBe('CORRUPT');
  });
});

describe('Vault：恢复日志里的图片', () => {
  it('日志只列出文件里还没有的图片，连同密钥；恢复时只认在日志旁边找到了的', () => {
    const { v, cat } = newVault();
    const [a] = put(v, 1) as [string];
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const base = save(v, T0 + 1);
    const [b, c] = put(v, 2, 3) as [string, string];
    v.updateArticle(x, { doc: withImages(a, b, c) }, T0 + 2);

    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(T0 + 3))));
    expect(journal.assets).toEqual([record(2), record(3)]);

    const r = vaultOf(base);
    r.applyJournal(journal, T0 + 4, new Set([b]));
    expect(r.getDoc(x)).toEqual(withImages(a, b, c));
    expect(r.getImage(b)).toEqual(record(2));
    expect(r.hasImage(c)).toBe(false); // 没找到：显示成“图片缺失”
    expect(r.getImage(a)).toEqual(record(1));
  });

  it('日志里的图片表格式不对：整份日志不认', () => {
    const { v, cat } = newVault();
    v.createArticle({ categoryId: cat, doc: withImages(...put(v, 1)) }, T0);
    const raw = JSON.parse(JSON.stringify(v.exportJournal(T0))) as { assets: object[] };
    expect(codeOf(() => parseJournal(raw))).toBe('NO_ERROR');
    expect(codeOf(() => parseJournal({ ...raw, assets: [{ ...raw.assets[0], id: '../x' }] }))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal({ ...raw, assets: [{ ...raw.assets[0], key: undefined }] }))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal({ ...raw, assets: 'x' }))).toBe('CORRUPT');
  });
});

describe('FileSession：图片', () => {
  let t: TempEnv;
  let background: string[];
  beforeEach(async () => {
    disk.noClone = false;
    background = [];
    t = await makeTempEnv();
    t.env.onBackgroundError = (where) => background.push(where);
  });
  afterEach(async () => {
    await t.cleanup();
  });

  const listDir = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).sort();
  /** 日志旁边的图片文件。 */
  const beside = async (): Promise<string[]> => (await listDir(t.env.recoveryDir)).filter((n) => n.endsWith('.jpa'));
  const add = async (s: FileSession, seed: number, size?: number): Promise<string> => (await s.addImage(png(seed, size))).id;
  const bytesOf = async (s: FileSession, id: string, original = false): Promise<Buffer> => Buffer.from((await s.readImage(id, original)).bytes);
  const opens = async (s: FileSession, id: string, seed: number, size?: number): Promise<boolean> => (await bytesOf(s, id)).equals(png(seed, size));

  /** 磁盘上那个文件现在的样子：索引、图片区。 */
  async function onDisk(path = t.file(), password = PW): Promise<{ index: IndexJson; area: Buffer; size: number }> {
    const file = await OpenFile.open(path);
    try {
      const header = await readHeader(file);
      const keys = await deriveKeys(password, header.salt, header.kdf);
      const { index } = decodePayload(openFile(await readSealed(file, header), keys), header.imageBytes);
      return { index, area: await file.read(FILE_HEADER_SIZE, header.imageBytes), size: file.size };
    } finally {
      await file.close();
    }
  }

  /** 新建文件，放一篇带一张图的文章，保存。 */
  async function seed(): Promise<{ s: FileSession; cat: string; id: string; a: string }> {
    const s = await FileSession.create(t.file(), PW, t.env);
    const cat = s.vault.addCategory('日记', T0).id;
    const a = await add(s, 1);
    const id = s.vault.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    s.noteMutation();
    await s.save();
    return { s, cat, id, a };
  }

  /** 往文章里加一张新图片（没有保存），把恢复日志写到最新。 */
  async function addUnsaved(s: FileSession, id: string, seed: number, keep: string[]): Promise<string> {
    const b = await add(s, seed);
    s.vault.updateArticle(id, { doc: withImages(...keep, b) }, T0 + seed);
    s.noteMutation();
    await s.flushJournal();
    return b;
  }

  // ---- 放进来 ---------------------------------------------------------------

  it('同一张图放几次只存一份；不认识的格式、太大的图片放不进来', async () => {
    const { s, a } = await seed();
    const b = await add(s, 2);
    expect(await add(s, 2)).toBe(b);
    expect(await add(s, 1)).toBe(a); // 文件里已经有的，不再另存
    expect(await beside()).toHaveLength(1);
    expect(await rejection(s.addImage(Buffer.from('not an image')))).toBe('INVALID');
    expect(await rejection(s.addImage(png(3, 1024 * 1024 + 1)))).toBe('INVALID');
    expect(await rejection(s.readImage('AAAAAAAAAAAAAAAAAAAAAA'))).toBe('NOT_FOUND');
    expect(s.info().dirty).toBe(false);
    await s.close('discard');
    expect(await rejection(s.addImage(png(4)))).toBe('NO_SESSION');
  });

  it('磁盘上看不到图片的原始字节；一直没用上的图片不写进文件，关闭时清掉', async () => {
    const { s, id, a } = await seed();
    const probe = (seed: number): Buffer => png(seed).subarray(100, 132);
    expect((await readFile(t.file())).includes(probe(1))).toBe(false);
    await add(s, 2);
    const [name] = await beside();
    const raw = await readFile(join(t.env.recoveryDir, name!));
    expect(raw.includes(probe(2))).toBe(false);
    expect(raw.length % FILE_PAD_BLOCK).toBe(0);
    s.vault.updateArticle(id, { title: '改个标题' }, T0 + 1);
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    expect(await beside()).toEqual([name]); // 还留着：重做可能用上它
    await s.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  it('HEIC 照片：文件里是原图，一字节不差；显示用的是跟着它的 JPEG', async () => {
    const { s, id, a } = await seed();
    const photo = heic(5, 90_000);
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), png(6, 70_000)]);
    expect(await rejection(s.addImage(photo))).toBe('INVALID'); // 没有能显示的那一份
    expect(await rejection(s.addImage(png(7), jpeg))).toBe('INVALID');
    const info = await s.addImage(photo, jpeg);
    expect(info).toEqual({ id: assetId(photo), type: 'image/heic' });
    const check = async (from: FileSession): Promise<void> => {
      expect(await from.readImage(info.id)).toEqual({ type: 'image/jpeg', bytes: new Uint8Array(jpeg) });
      expect(await from.readImage(info.id, true)).toEqual({ type: 'image/heic', bytes: new Uint8Array(photo) });
    };
    await check(s);
    s.vault.updateArticle(id, { doc: withImages(a, info.id) }, T0 + 1);
    await s.save();
    await check(s);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    await check(again);
    expect(again.vault.getImage(info.id)).toMatchObject({ size: photo.length, jpeg: jpeg.length });
    await again.close('discard');
  });

  // ---- 保存 ----------------------------------------------------------------

  it('保存时原有的图片原地不动，只在后面接上新的；读回来都一字节不差', async () => {
    const { s, id, a } = await seed();
    const before = await onDisk();
    expect(before.area.length).toBe(FILE_PAD_BLOCK);
    const b = await add(s, 2, 150_000);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    const after = await onDisk();
    expect(after.area.subarray(0, FILE_PAD_BLOCK).equals(before.area)).toBe(true);
    expect(after.area.length).toBe(4 * FILE_PAD_BLOCK);
    expect(after.size % FILE_PAD_BLOCK).toBe(0);
    expect(await beside()).toEqual([]);

    // 只改文字：图片区一个字节都不变。新文件是从旧文件克隆来的（创建时间跟着旧文件；从头写的是现在）
    const { birthtimeMs } = await stat(t.file());
    s.vault.updateArticle(id, { title: '换个标题' }, T0 + 2);
    await s.save();
    expect((await onDisk()).area.equals(after.area)).toBe(true);
    if (CAN_CLONE) expect((await stat(t.file())).birthtimeMs).toBe(birthtimeMs);
    for (const x of [s, await FileSession.open(t.file(), PW, t.env)]) {
      expect(await opens(x, a, 1)).toBe(true);
      expect(await opens(x, b, 2, 150_000)).toBe(true);
      await x.close('discard');
    }
    expect((await listDir(t.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('磁盘不支持克隆：图片一张张搬过去，封好的那一段原样不变，也不留空地', async () => {
    disk.noClone = true;
    const { s, cat, id, a } = await seed();
    const [b, c] = [await add(s, 2, 150_000), await add(s, 3)];
    const other = s.vault.createArticle({ categoryId: cat, doc: withImages(b) }, T0 + 1).id;
    s.vault.updateArticle(id, { doc: withImages(a, c) }, T0 + 1);
    await s.save();
    const before = await onDisk();
    const cut = (disk: { index: IndexJson; area: Buffer }, id: string): Buffer => {
      const x = disk.index.assets.find((x) => x.id === id)!;
      return disk.area.subarray(x.at, x.at + sealedLength(x));
    };
    s.vault.trash([other], T0 + 2);
    s.vault.purgeTrashed([other]);
    await s.save();
    const after = await onDisk();
    expect(after.index.assets.map((x) => x.id)).toEqual([a, c]);
    expect(after.area.length).toBe(2 * FILE_PAD_BLOCK);
    for (const x of [a, c]) expect(cut(after, x).equals(cut(before, x))).toBe(true);
    expect(await opens(s, a, 1)).toBe(true);
    expect(await opens(s, c, 3)).toBe(true);
    await s.close('discard');
  });

  it.skipIf(!CAN_CLONE)('图片删掉以后空出来的地方：不多就先放着，多了就在保存时收回来，文件变小', async () => {
    const s = await FileSession.create(t.file(), PW, t.env);
    const cat = s.vault.addCategory('日记', T0).id;
    const entries: string[] = [];
    const ids: string[] = [];
    for (let i = 1; i <= 8; i++) {
      ids.push(await add(s, i));
      entries.push(s.vault.createArticle({ categoryId: cat, doc: withImages(ids.at(-1)!) }, T0).id);
    }
    await s.save();
    const purge = async (id: string): Promise<{ index: IndexJson; area: Buffer; size: number }> => {
      s.vault.trash([id], T0 + 1);
      s.vault.purgeTrashed([id]);
      await s.save();
      return onDisk();
    };
    const full = await onDisk();
    expect(full.area.length).toBe(8 * FILE_PAD_BLOCK);
    const one = await purge(entries[0]!); // 空地 1，还在用的 7
    expect(one.index.assets).toHaveLength(7);
    expect(one.area.equals(full.area)).toBe(true); // 密钥已经从索引里消失，那一段再也解不开了
    const two = await purge(entries[1]!); // 空地 2，还在用的 6：超过四分之一
    expect(two.index.assets).toHaveLength(6);
    expect(two.area.length).toBe(6 * FILE_PAD_BLOCK);
    expect(two.size).toBe(full.size - 2 * FILE_PAD_BLOCK);
    for (let i = 3; i <= 8; i++) expect(await opens(s, ids[i - 1]!, i)).toBe(true);
    await s.close('discard');
  });

  it('最后一个用着它的历史版本也精简掉了的图片，又被撤销找了回来：一直取得出来，崩溃也恢复得出来，保存又写回文件', async () => {
    for (const noClone of [false, true]) {
      disk.noClone = noClone;
      const { s, id, a } = await seed();
      const b = await add(s, 2);
      const write = async (doc: DocJson): Promise<void> => {
        s.vault.updateArticle(id, { doc }, (t.clock.now += 60_000));
        await s.save();
      };
      await write(withImages(a, b));
      await write(withImages(a));
      await write(withImages(a, a)); // 同一个小时里存了三次：一天以后只留最后一次的
      t.clock.now += 2 * 86_400_000;
      await write(withImages(a));
      expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
      expect(await opens(s, b, 2)).toBe(true);
      await write(withImages(a, a, a));
      expect(await opens(s, b, 2)).toBe(true);

      s.vault.updateArticle(id, { doc: withImages(a, b) }, t.clock.now + 1); // 撤销
      s.noteMutation();
      await s.flushJournal();
      expect(await beside()).toHaveLength(1);
      const crashed = await FileSession.open(t.file(), PW, t.env); // 要是在这里崩溃了
      crashed.applyRecovery();
      expect(await opens(crashed, b, 2)).toBe(true);
      await crash(crashed);

      await s.save();
      expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
      expect(await beside()).toEqual([]);
      await s.close('discard');
      const again = await FileSession.open(t.file(), PW, t.env);
      expect(await opens(again, b, 2)).toBe(true);
      await again.close('discard');
      await unlink(t.file());
    }
  });

  it('只开着现在这一版文件，旧的随手关掉；文件里没有图片时一个都不开（外接硬盘才推得出来）', async () => {
    const opened: OpenFile[] = [];
    const open = OpenFile.open.bind(OpenFile);
    const spy = vi.spyOn(OpenFile, 'open').mockImplementation(async (path) => {
      opened.push(await open(path));
      return opened.at(-1)!;
    });
    const stillOpen = (): number => opened.filter((f) => !(f as unknown as { closed: boolean }).closed).length;
    try {
      for (const noClone of [false, true]) {
        disk.noClone = noClone;
        const { s, cat, a } = await seed();
        for (let i = 2; i <= 6; i++) {
          const id = s.vault.createArticle({ categoryId: cat, doc: withImages(await add(s, i)) }, T0).id;
          await s.save();
          s.vault.trash([id], T0 + 1);
          s.vault.purgeTrashed([id]);
          await s.save();
          expect(stillOpen()).toBe(1);
        }
        expect(await opens(s, a, 1)).toBe(true);
        const all = [...s.vault.states()].map((x) => x.id);
        s.vault.trash(all, T0 + 2);
        s.vault.purgeTrashed(all);
        await s.save();
        expect(stillOpen()).toBe(0);
        expect((await onDisk()).area.length).toBe(0);
        await s.close('discard');
        const again = await FileSession.open(t.file(), PW, t.env);
        expect(stillOpen()).toBe(0);
        await again.close('discard');
        await unlink(t.file());
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('文字变短了：文件跟着变短，后面不留旧的内容', async () => {
    for (const noClone of [false, true]) {
      disk.noClone = noClone;
      const { s, id, a } = await seed();
      const size = (await onDisk()).size;
      // 压缩不了的一大段文字（历史版本不留：同一篇文章另外建、再永久删除）
      const long = s.vault.createArticle({ categoryId: s.vault.categories[0]!.id, doc: doc(png(9, 300_000).toString('base64')) }, T0).id;
      await s.save();
      expect((await onDisk()).size).toBeGreaterThan(size + 200_000);
      s.vault.trash([long], T0 + 1);
      s.vault.purgeTrashed([long]);
      await s.save();
      expect((await onDisk()).size).toBe(size);
      expect(await opens(s, a, 1)).toBe(true);
      void id;
      await s.close('discard');
      await unlink(t.file());
    }
  });

  it('文件被删掉、被换成别的内容之后仍然保存：图片一张不少', async () => {
    const { s, id, a } = await seed();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();

    await unlink(t.file()); // 没有改动，按原样重新写出来
    expect(await rejection(s.save())).toBe('FILE_MISSING');
    expect(await opens(s, a, 1)).toBe(true); // 文件不在了，图片照样看得到
    await s.save({ force: true });
    let again = await FileSession.open(t.file(), PW, t.env);
    expect([await opens(again, a, 1), await opens(again, b, 2)]).toEqual([true, true]);
    await again.close('discard');

    // 换成了另一个文件，而且这边有改动
    const other = await FileSession.create(t.file('别的.jp'), PW, t.env);
    await other.close('discard');
    await rename(t.file('别的.jp'), t.file());
    s.vault.updateArticle(id, { title: '改过' }, T0 + 2);
    expect(await rejection(s.save())).toBe('EXTERNAL_CHANGE');
    await s.save({ force: true });
    again = await FileSession.open(t.file(), PW, t.env);
    expect(again.vault.getMeta(id).title).toBe('改过');
    expect([await opens(again, a, 1), await opens(again, b, 2)]).toEqual([true, true]);
    await again.close('discard');
    await s.close('discard');
    expect(background).toEqual([]);
  });

  it('别的程序直接往文件里写，把图片冲掉了：文字照样存得下，冲掉的图片说一声', async () => {
    const { s, id, a } = await seed();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    const c = await add(s, 3);
    s.vault.updateArticle(id, { doc: withImages(a, b, c), title: '都改了' }, T0 + 2);
    // 不是换成另一个文件，而是写在原来那一份上：第一张图片还在原处，第二张和后面的都没有了
    const raw = await readFile(t.file());
    raw[70] = raw[70]! ^ 1;
    await writeFile(t.file(), raw.subarray(0, FILE_HEADER_SIZE + FILE_PAD_BLOCK + 100));
    expect(await rejection(s.save())).toBe('EXTERNAL_CHANGE');
    await s.save({ force: true });
    expect(background).toEqual(['image']);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.vault.getMeta(id).title).toBe('都改了');
    expect([await opens(again, a, 1), again.vault.hasImage(b), await opens(again, c, 3)]).toEqual([true, false, true]);
    await again.close('discard');
  });

  it('一直开着的文件失效了（外接硬盘拔掉又插回来）：文件还在原处就接着用；原处已经换了别的文件，就不当成它来读', async () => {
    const { s, id, a } = await seed();
    /** 开着的那个句柄从底下关掉：之后用它读什么都会出错，和磁盘被拔掉时一样。 */
    const unplug = async (): Promise<void> => {
      const { file } = (s as unknown as { images: { file: { handle: { close(): Promise<void> } } } }).images;
      await file.handle.close();
    };
    await unplug();
    expect(await Promise.all([opens(s, a, 1), opens(s, a, 1), opens(s, a, 1)])).toEqual([true, true, true]); // 几处同时在读
    await unplug();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    expect([await opens(s, a, 1), await opens(s, b, 2)]).toEqual([true, true]);

    await unplug();
    const other = await FileSession.create(t.file('别的.jp'), PW, t.env);
    await other.close('discard');
    await rename(t.file('别的.jp'), t.file());
    expect(await rejection(s.readImage(a))).toBe('EBADF');
    await s.close('discard');
    expect(await rejection(s.readImage(a))).toBe('NO_SESSION');
  });

  /** 开着的那个文件从此读什么都出错，path 上也什么都没有：硬盘拔掉了。返回“插回来”。 */
  async function pullDisk(s: FileSession): Promise<() => Promise<void>> {
    const { file } = (s as unknown as { images: { file: { handle: { close(): Promise<void> } } } }).images;
    await file.handle.close();
    await rename(s.path, `${s.path}.away`);
    return () => rename(`${s.path}.away`, s.path);
  }

  it('硬盘拔掉再也没插回来：文字和还没保存的图片照样能另存到别处，拿不到的图片说一声', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const old = t.file();
    await pullDisk(s);
    expect(await rejection(s.save())).toBe('FILE_MISSING');
    const target = t.file('救出来的.jp');
    await s.saveAs(target);
    expect(background).toEqual(['image']);
    expect(s.info().dirty).toBe(false);
    expect((await onDisk(target)).index.assets.map((x) => x.id)).toEqual([b]);
    expect(await opens(s, b, 2)).toBe(true);
    await s.close('discard');
    // 原来的文件里什么都没少
    const back = await FileSession.open(`${old}.away`, PW, t.env);
    expect(await opens(back, a, 1)).toBe(true);
    await back.close('discard');
  });

  it('硬盘拔掉时怎么保存都不成，但一张图片都不会因此忘掉：插回来之后照样存得全', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const plugBack = await pullDisk(s);
    const write = failNextWrite(); // 盘不在，写也写不进去
    expect(await rejection(s.save({ force: true }))).toBe('ENOENT');
    write.restore();
    expect(background).toEqual([]);
    await plugBack();
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect([await opens(s, a, 1), await opens(s, b, 2)]).toEqual([true, true]);
    await s.close('discard');
  });

  it('硬盘拿到别的电脑上改过又插回来，这边仍然保存：图片从改过的那一版里找得回来', async () => {
    const { s, id, a } = await seed();
    const plugBack = await pullDisk(s);
    const other = await FileSession.open(`${t.file()}.away`, PW, { ...t.env, recoveryDir: join(t.dir, 'other') });
    other.vault.updateArticle(id, { title: '在别的电脑上改的' }, T0 + 1);
    await other.save();
    await other.close('discard');
    await plugBack();
    s.vault.updateArticle(id, { title: '这边改的' }, T0 + 2);
    expect(await rejection(s.save())).toBe('EXTERNAL_CHANGE');
    await s.save({ force: true });
    expect(background).toEqual([]);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.vault.getMeta(id).title).toBe('这边改的');
    expect(await opens(again, a, 1)).toBe(true);
    await again.close('discard');
  });

  it('磁盘上有一小块坏了，一张图片读不出来：不能克隆的盘上也存得下去，只少了那一张，说一声', async () => {
    const { s, id, a } = await seed();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    const { index } = await onDisk();
    const bad = FILE_HEADER_SIZE + index.assets.find((x) => x.id === b)!.at;
    const real = OpenFile.prototype.read;
    const spy = vi.spyOn(OpenFile.prototype, 'read').mockImplementation(function (this: OpenFile, pos: number, length: number) {
      return pos === bad && (this as unknown as { path: string }).path === t.file() ? Promise.reject(Object.assign(new Error('bad sector'), { code: 'EIO' })) : real.call(this, pos, length);
    });
    try {
      s.vault.updateArticle(id, { title: '能克隆就原样带着' }, T0 + 2);
      await s.save();
      expect(background).toEqual([]);
      disk.noClone = true;
      s.vault.updateArticle(id, { title: '克隆不了' }, T0 + 3);
      await s.save();
    } finally {
      spy.mockRestore();
    }
    expect(background).toEqual(['image']);
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    expect(await opens(s, a, 1)).toBe(true);
    await s.close('discard');
  });

  it.skipIf(!CAN_CLONE)('收回空地没做成（磁盘不够、有一张读不出来……）：照平常那样保存，图片一张不少，这次打开期间不再试', async () => {
    const s = await FileSession.create(t.file(), PW, t.env);
    const cat = s.vault.addCategory('日记', T0).id;
    const entries: string[] = [];
    const ids: string[] = [];
    for (let i = 1; i <= 6; i++) {
      ids.push(await add(s, i));
      entries.push(s.vault.createArticle({ categoryId: cat, doc: withImages(ids.at(-1)!) }, T0).id);
    }
    await s.save();
    s.vault.trash(entries.slice(0, 3), T0 + 1);
    s.vault.purgeTrashed(entries.slice(0, 3));
    const write = failNextWrite('ENOSPC');
    await s.save(); // 第一次写（重新摆图片区）没成，马上改成克隆
    write.restore();
    expect(background).toEqual(['tidy']);
    expect((await onDisk()).area.length).toBe(6 * FILE_PAD_BLOCK);
    s.vault.updateArticle(entries[5]!, { title: '又改了' }, T0 + 2);
    await s.save();
    expect((await onDisk()).area.length).toBe(6 * FILE_PAD_BLOCK);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    again.vault.updateArticle(entries[5]!, { title: '重新打开之后' }, T0 + 3);
    await again.save(); // 下次打开再试：这回收回来了
    expect((await onDisk()).area.length).toBe(3 * FILE_PAD_BLOCK);
    for (let i = 4; i <= 6; i++) expect(await opens(again, ids[i - 1]!, i)).toBe(true);
    await again.close('discard');
  });

  it.skipIf(!CAN_CLONE)('收回空地的那次保存写到一半，文件被别的程序换掉了：不盖它，照实说，不当成“收不回空地”再写一遍', async () => {
    const s = await FileSession.create(t.file(), PW, t.env);
    const cat = s.vault.addCategory('日记', T0).id;
    const entries: string[] = [];
    for (let i = 1; i <= 6; i++) entries.push(s.vault.createArticle({ categoryId: cat, doc: withImages(await add(s, i)) }, T0).id);
    await s.save();
    const theirs = t.file('别处.jp');
    await copyFile(t.file(), theirs);
    const other = await FileSession.open(theirs, PW, t.env);
    other.vault.updateArticle(entries[5]!, { title: '别处改的' }, T0 + 1);
    await other.save();
    await other.close('discard');
    const theirBytes = await readFile(theirs);

    s.vault.trash(entries.slice(0, 3), T0 + 1);
    s.vault.purgeTrashed(entries.slice(0, 3));
    const write = holdNextWrite();
    const saving = rejection(s.save());
    await write.arrived;
    await rename(theirs, t.file());
    write.release();
    expect(await saving).toBe('EXTERNAL_CHANGE');
    expect(background).toEqual([]);
    expect((await readFile(t.file())).equals(theirBytes)).toBe(true);
    await s.save({ force: true }); // 用户决定盖掉它：这一回空地照样收回来
    expect((await onDisk()).area.length).toBe(3 * FILE_PAD_BLOCK);
    await s.close('discard');
  });

  it('保存写得很慢（U 盘上的大文件）：这期间写的字照样记进恢复日志，图片也照样放得进来，不必等它写完', async () => {
    const { s, id, a } = await seed();
    s.vault.updateArticle(id, { title: '保存的内容' }, T0 + 1);
    const write = holdNextWrite();
    const saving = s.save();
    await write.arrived;
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 2);
    await s.flushJournal();
    const crashed = await FileSession.open(t.file(), PW, t.env); // 要是写到这里停电了
    crashed.applyRecovery();
    expect(crashed.vault.getMeta(id).title).toBe('保存的内容');
    expect(crashed.vault.getDoc(id)).toEqual(withImages(a, b));
    expect(await opens(crashed, b, 2)).toBe(true);
    await crash(crashed);

    write.release();
    await saving;
    expect(s.info().dirty).toBe(true); // 写盘期间改的不在这次保存里
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    expect(await opens(s, b, 2)).toBe(true);
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await s.close('discard');
  });

  it('一张图片在磁盘上坏了：只有它打不开，文字和别的图片照常，保存也照常', async () => {
    const { s, id, a } = await seed();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    await s.close('discard');
    const raw = await readFile(t.file());
    raw[FILE_HEADER_SIZE + 500] = raw[FILE_HEADER_SIZE + 500]! ^ 1; // 第一张图片的那一段
    await writeFile(t.file(), raw);

    for (const noClone of [false, true]) {
      disk.noClone = noClone;
      const damaged = await FileSession.open(t.file(), PW, t.env);
      expect(await rejection(damaged.readImage(a))).toBe('CORRUPT');
      expect(await opens(damaged, b, 2)).toBe(true);
      damaged.vault.updateArticle(id, { title: `不克隆：${noClone}` }, T0 + 2);
      await damaged.save();
      expect(await opens(damaged, b, 2)).toBe(true);
      expect(await rejection(damaged.readImage(a))).toBe('CORRUPT'); // 坏的还是坏的，但也没有被悄悄丢掉
      await damaged.close('discard');
      expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    }
  });

  it('写盘失败：原文件一个字节都没动，图片还都看得到，之后再保存就好了', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed();
    const b = await add(s, 2);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    const before = await readFile(t.file());
    await chmod(t.dir, 0o500);
    try {
      expect(await rejection(s.save())).toBe('EACCES');
    } finally {
      await chmod(t.dir, 0o700);
    }
    expect((await readFile(t.file())).equals(before)).toBe(true);
    expect((await listDir(t.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect([await opens(s, a, 1), await opens(s, b, 2)]).toEqual([true, true]);
    expect(s.info().dirty).toBe(true);
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    await s.close('discard');
  });

  it('保存正在进行时照样能看图片，不管它在文件里还是还没保存过', async () => {
    const { s, id, a } = await seed();
    const ids = [a];
    for (let round = 0; round < 6; round++) {
      disk.noClone = round % 2 === 1;
      ids.push(await add(s, 10 + round));
      s.vault.updateArticle(id, { doc: withImages(...ids) }, T0 + round + 1);
      const saving = s.save();
      const reads: Promise<boolean>[] = [];
      let done = false;
      void saving.then(() => (done = true));
      while (!done) {
        for (const [i, x] of ids.entries()) reads.push(opens(s, x, i === 0 ? 1 : 9 + i));
        await new Promise((r) => setImmediate(r));
      }
      await saving;
      expect((await Promise.all(reads)).every(Boolean)).toBe(true);
    }
    await s.close('discard');
  });

  it('文件的权限不变（只读的文件也存得进去）；在访达里锁定的文件存不进去，但可以另存为', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed();
    for (const mode of [0o640, 0o444]) {
      await chmod(t.file(), mode);
      s.vault.updateArticle(id, { title: `权限 ${mode}` }, T0 + mode);
      await s.save();
      expect((await stat(t.file())).mode & 0o777).toBe(mode);
    }
    if (process.platform !== 'darwin') return void (await s.close('discard'));
    const { execFileSync } = await import('node:child_process');
    execFileSync('/usr/bin/chflags', ['uchg', t.file()]);
    try {
      t.clock.now += 86_400_000; // 第二天：保存之前还要先备份
      s.vault.updateArticle(id, { title: '锁定之后改的' }, t.clock.now);
      expect(await rejection(s.save())).toBe('EPERM');
      expect((await listDir(t.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
      await s.saveAs(t.file('另存.jp'));
      expect(await opens(s, a, 1)).toBe(true);
      expect(await listDir(t.dir)).toEqual(['app', 'diary.jp', '另存.jp']);
    } finally {
      execFileSync('/usr/bin/chflags', ['nouchg', t.file()]);
    }
    await s.close('discard');
  });

  // ---- 没保存的图片 ----------------------------------------------------------

  it('崩溃之后重新打开：没保存的图片跟着恢复回来；保存之后日志和图片文件都清掉', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    expect(await beside()).toHaveLength(1); // a 已经在文件里，只有 b 要另存
    // —— 崩溃 ——
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toMatchObject({ articleCount: 1 });
    expect(again.vault.hasImage(b)).toBe(false); // 用户还没决定
    again.applyRecovery();
    expect(again.vault.getDoc(id)).toEqual(withImages(a, b));
    expect(await opens(again, b, 2)).toBe(true);
    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
    const final = await FileSession.open(t.file(), PW, t.env);
    expect(await opens(final, b, 2)).toBe(true);
    await final.close('discard');
  });

  it('崩溃之后恢复日志一时读不出来：它旁边没保存的图片跟它一起留着，这次放的新图、正常关闭都不碰它们，下次照样恢复', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await crash(s);
    await chmod(s.journalPath, 0);
    const blind = await FileSession.open(t.file(), PW, t.env);
    expect(blind.recoveryInfo).toBeNull();
    expect(background).toEqual(['unread']);
    await addUnsaved(blind, id, 3, [a]); // 写自己的日志时，会清掉旁边不认得的图片
    await blind.close('discard');
    expect(await beside()).toHaveLength(1);

    for (const name of await listDir(t.env.recoveryDir)) await chmod(join(t.env.recoveryDir, name), 0o600);
    const again = await FileSession.open(t.file(), PW, t.env);
    again.applyRecovery();
    expect(again.vault.getDoc(id)).toEqual(withImages(a, b));
    expect(await opens(again, b, 2)).toBe(true);
    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
  });

  it('一张图只写一次；正文不再用它了也先留着，重做、保存都还找得到', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const [name] = await beside();
    const ino = async (): Promise<number> => (await stat(join(t.env.recoveryDir, name!))).ino;
    const first = await ino();
    s.vault.updateArticle(id, { doc: { ...withImages(a, b), content: [...withImages(a, b).content!, para('又写了一段')] } }, T0 + 10);
    s.noteMutation();
    await s.flushJournal();
    expect(await ino()).toBe(first); // 没有重写
    s.vault.updateArticle(id, { doc: withImages(a, a) }, T0 + 11); // 撤销
    s.noteMutation();
    await s.flushJournal();
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    expect(await ino()).toBe(first);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 12); // 重做
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(await beside()).toEqual([]);
    expect(await opens(s, b, 2)).toBe(true);
    await s.close('discard');
  });

  it('上次崩溃留下、日志里没有提到的图片文件：下次写日志或者关闭时清掉', async () => {
    const { s, id, a } = await seed();
    await add(s, 7); // 放进来了，正文还没用上，就崩溃了
    expect(await beside()).toHaveLength(1);
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    const b = await addUnsaved(again, id, 2, [a]);
    expect(await beside()).toHaveLength(1);
    expect(await opens(again, b, 2)).toBe(true);
    await again.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    void s;
  });

  it('崩溃之后文件又被移走，没有日志认领的图片文件：过些日子打开随便哪个文件时清掉；有日志的、刚放进来的不动', async () => {
    const { s, id, a } = await seed();
    await addUnsaved(s, id, 2, [a]); // 有日志认领
    const claimed = await listDir(t.env.recoveryDir);
    const orphan = (n: number): string => join(t.env.recoveryDir, `${String(n).padStart(32, '0')}.${'f'.repeat(32)}.jpa`);
    for (const n of [1, 2]) await writeFile(orphan(n), 'x');
    const longAgo = new Date(Date.now() - 30 * 86_400_000);
    for (const p of [orphan(1), ...claimed.map((n) => join(t.env.recoveryDir, n))]) await utimes(p, longAgo, longAgo);
    const other = await FileSession.create(t.file('别的.jp'), PW, t.env);
    await other.close('discard');
    const again = await FileSession.open(t.file('别的.jp'), PW, t.env);
    await expect.poll(() => listDir(t.env.recoveryDir)).toEqual([...claimed, orphan(2).split('/').pop()!].sort());
    await again.close('discard');
    await s.close('discard');
  });

  it('没保存过的图片文件被别的程序删掉了：文字照常保存，说一声，文件里不提它', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const c = await addUnsaved(s, id, 3, [a, b]);
    const names = await beside();
    const ofB = join(t.env.recoveryDir, names.find((n) => n.includes('.'))!);
    await unlink(ofB);
    const kept = (await rejection(s.readImage(b))) === 'ENOENT' ? c : b;
    s.vault.updateArticle(id, { title: '照样存得下' }, T0 + 5);
    await s.save();
    expect(background).toEqual(['image']);
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, kept]);
    expect(s.vault.getDoc(id)).toEqual(withImages(a, b, c)); // 正文没有动，丢了的那张显示成“图片缺失”
    expect(s.lostImages([a, b, c])).toEqual([kept === c ? b : c]);
    await s.close('discard');
  });

  it('界面问哪些图片取不到了：用过它的文章都永久删除了的，存盘之前还在，存了盘就没有了；别的都在', async () => {
    const { s, cat, id, a } = await seed();
    const unused = await add(s, 2);
    const b = await add(s, 3);
    const other = s.vault.createArticle({ categoryId: cat, doc: withImages(b) }, T0).id;
    s.vault.trash([id], T0 + 1);
    s.vault.purgeTrashed([id]);
    s.noteMutation();
    const never = 'AAAAAAAAAAAAAAAAAAAAAA';
    expect(s.lostImages([a, unused, b, never])).toEqual([never]);
    // 正写着盘，别的文章又用上了它：这一版文件里已经没有它，也取不到了；下次保存时说一声
    const write = holdNextWrite();
    const saving = s.save();
    await write.arrived;
    s.vault.updateArticle(other, { doc: withImages(b, a) }, T0 + 2);
    write.release();
    await saving;
    expect(s.lostImages([a, unused, b, never])).toEqual([a, never]);
    expect(await rejection(s.readImage(a))).toBe('NOT_FOUND');
    expect(background).toEqual([]);
    await s.save();
    expect(background).toEqual(['image']);
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([b]);
    await s.close('discard');
  });

  it('恢复文件夹一时读不了：保存不成，但不会把里面的图片当作丢了；读得了之后照样存进去', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await chmod(t.env.recoveryDir, 0);
    try {
      expect(await rejection(s.save())).toBe('EACCES');
    } finally {
      await chmod(t.env.recoveryDir, 0o700);
    }
    expect(background).not.toContain('image');
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    await s.close('discard');
  });

  it('没保存过的图片文件还在、只是一时读不出来：保存不成，但不会把它当成坏了的丢掉，读得出来之后照样存进去；另存为才不等它', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed(); // 文件里已经有一张图：文件开着，别处都是好的
    const b = await addUnsaved(s, id, 2, [a]);
    const ofB = join(t.env.recoveryDir, (await beside())[0]!);
    await chmod(ofB, 0);
    expect(await rejection(s.save())).toBe('EACCES');
    expect(background).toEqual([]);
    await chmod(ofB, 0o600);
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(await opens(s, b, 2)).toBe(true);

    const c = await addUnsaved(s, id, 3, [a, b]);
    await chmod(join(t.env.recoveryDir, (await beside())[0]!), 0);
    await s.saveAs(t.file('别处.jp')); // 用户不等了：能存多少存多少，少了的说一声
    expect(background).toEqual(['image']);
    expect((await onDisk(t.file('别处.jp'))).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(s.vault.hasImage(c)).toBe(false);
    await s.close('discard');
  });

  it('文件里坏了一张（不能克隆的盘上）的同时，还有一张没保存过的一时读不出来：坏的那张不要了，没保存过的那张也不因此丢掉', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const ofB = join(t.env.recoveryDir, (await beside())[0]!);
    const bad = FILE_HEADER_SIZE + (await onDisk()).index.assets[0]!.at;
    const real = OpenFile.prototype.read;
    const spy = vi.spyOn(OpenFile.prototype, 'read').mockImplementation(function (this: OpenFile, pos: number, length: number) {
      return pos === bad && (this as unknown as { path: string }).path === t.file() ? Promise.reject(Object.assign(new Error('bad sector'), { code: 'EIO' })) : real.call(this, pos, length);
    });
    disk.noClone = true;
    await chmod(ofB, 0);
    try {
      expect(await rejection(s.save())).toBe('EACCES');
      expect(s.vault.hasImage(a) && s.vault.hasImage(b)).toBe(true); // 没存成，就什么都没有忘掉
      await chmod(ofB, 0o600);
      await s.save();
    } finally {
      spy.mockRestore();
    }
    expect(background).toEqual(['image']);
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([b]);
    expect(await opens(s, b, 2)).toBe(true);
    await s.close('discard');
  });

  it('找不到了的图片，照原样重新放一次（正文和存过的一模一样）：算有改动，存得进文件；中途崩溃也恢复得出来', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const [name] = await beside();
    await unlink(join(t.env.recoveryDir, name!));
    await s.save();
    expect(background).toEqual(['image']);
    expect(s.info().dirty).toBe(false);

    const readd = async (from: FileSession): Promise<void> => {
      expect(await add(from, 2)).toBe(b);
      from.vault.updateArticle(id, { doc: withImages(a) }, T0 + 10); // 删掉“图片缺失”
      from.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 11); // 在原处放上同一张
      expect(from.info().dirty).toBe(true);
    };
    await readd(s);
    s.noteMutation();
    await s.flushJournal();
    await crash(s);
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).not.toBeNull(); // 文字没有差别，图片有
    await again.discardRecovery();
    await readd(again); // 重新打开之后再放，也一样
    await again.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(again.vault.getHistory(id).versions).toHaveLength(1); // 文字没变，不多出历史版本
    await again.close('discard');
  });

  it('找不到了的图片，正好在保存还在写盘时重新放好：没赶上这一次，但仍然算有改动', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const [name] = await beside();
    await unlink(join(t.env.recoveryDir, name!));
    await s.save(); // b 不见了
    s.vault.setMeta(id, { inherent: '2026-12-01T08:00:00' });
    const write = holdNextWrite();
    const saving = s.save();
    await write.arrived;
    expect(await add(s, 2)).toBe(b);
    s.vault.updateArticle(id, { doc: withImages(a) }, T0 + 5);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 6); // 正文和正在写的那一版一模一样
    write.release();
    await saving;
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    expect(s.info().dirty).toBe(true);
    await s.save();
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    expect(await opens(s, b, 2)).toBe(true);
    await s.close('discard');
  });

  it('文件里的一张图片坏了，重新放一次同一张：换成好的，崩溃也恢复得出来', async () => {
    const { s, id, a } = await seed();
    await s.close('discard');
    const raw = await readFile(t.file());
    raw[FILE_HEADER_SIZE + 500] = raw[FILE_HEADER_SIZE + 500]! ^ 1;
    await writeFile(t.file(), raw);
    const damaged = await FileSession.open(t.file(), PW, t.env);
    expect(await rejection(damaged.readImage(a))).toBe('CORRUPT');
    expect(await add(damaged, 1)).toBe(a);
    expect(await opens(damaged, a, 1)).toBe(true);
    damaged.vault.updateArticle(id, { doc: withImages(a, a) }, T0 + 1);
    damaged.vault.updateArticle(id, { doc: withImages(a) }, T0 + 2);
    damaged.noteMutation();
    await damaged.flushJournal();
    await crash(damaged);
    const again = await FileSession.open(t.file(), PW, t.env);
    again.applyRecovery();
    expect(await opens(again, a, 1)).toBe(true);
    await again.save();
    await again.close('discard');
    const final = await FileSession.open(t.file(), PW, t.env);
    expect(await opens(final, a, 1)).toBe(true);
    await final.close('discard');
  });

  it('放进来的图片文件残缺了（大小不对）：当作找不到了，不会一直存不下去', async () => {
    const { s, id, a } = await seed();
    await addUnsaved(s, id, 2, [a]);
    const [name] = await beside();
    await writeFile(join(t.env.recoveryDir, name!), 'x');
    await s.save();
    expect(background).toEqual(['image']);
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a]);
    await s.close('discard');
  });

  it('文件开着的时候改了名，又从新名字打开一次：后开的不会把先开的恢复数据、没保存的图片当成崩溃留下的', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const moved = join(t.dir, '换了名字.jp');
    await rename(t.file(), moved);
    const second = await FileSession.open(moved, PW, t.env);
    expect(second.recoveryInfo).toBeNull();
    await second.close('discard');
    expect(await opens(s, b, 2)).toBe(true);
    await s.save({ force: true });
    expect((await onDisk()).index.assets.map((x) => x.id)).toEqual([a, b]);
    await s.close('discard');
  });

  it('放弃恢复、放弃修改：没保存的图片文件当场删掉', async () => {
    const { s, id, a } = await seed();
    await addUnsaved(s, id, 2, [a]);
    const again = await FileSession.open(t.file(), PW, t.env);
    await again.discardRecovery();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);

    const c = await addUnsaved(again, id, 3, [a]);
    expect(await beside()).toHaveLength(1);
    await again.revert();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(await rejection(again.readImage(c))).toBe('NOT_FOUND');
    expect(await opens(again, a, 1)).toBe(true);
    // 放弃之后再放同一张进来，照样可以
    expect(await opens(again, await addUnsaved(again, id, 3, [a]), 3)).toBe(true);
    await again.save();
    await again.close('discard');
    void s;
  });

  // ---- 修改密码、另存为、移动 ---------------------------------------------------

  it('修改密码：图片不用重新加密，文件里、日志旁边的都原封不动；崩溃后用新密码照样恢复', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const area = (await onDisk()).area;
    const [name] = await beside();
    const raw = await readFile(join(t.env.recoveryDir, name!));
    const before = await listDir(t.env.recoveryDir);
    await s.changePassword(PW, 'new-password-123');
    const after = await listDir(t.env.recoveryDir);
    expect(after).toHaveLength(2);
    expect(after.filter((n) => before.includes(n))).toEqual([name]); // 日志换了名字（新的盐），图片没有动
    expect((await readFile(join(t.env.recoveryDir, name!))).equals(raw)).toBe(true);
    expect((await onDisk(t.file(), 'new-password-123')).area.equals(area)).toBe(true);
    expect(await rejection(FileSession.open(t.file(), PW, t.env))).toBe('BAD_PASSWORD');
    // —— 崩溃 ——
    const again = await FileSession.open(t.file(), 'new-password-123', t.env);
    again.applyRecovery();
    expect([await opens(again, a, 1), await opens(again, b, 2)]).toEqual([true, true]);
    await again.save();
    await again.close('discard');
    const final = await FileSession.open(t.file(), 'new-password-123', t.env);
    expect([await opens(final, a, 1), await opens(final, b, 2)]).toEqual([true, true]);
    await final.close('discard');
  });

  it('文件移动之后，还没决定要不要恢复就修改密码：图片照样带过去', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await crash(s);
    const moved = join(t.dir, '换了名字.jp');
    await rename(t.file(), moved);
    const pending = await FileSession.open(moved, PW, t.env);
    expect(pending.recoveryInfo).not.toBeNull();
    await pending.changePassword(PW, 'new-password-123');
    await pending.close('keep');
    expect(await listDir(t.env.recoveryDir)).toHaveLength(2); // 只剩新名字下的日志和图片
    const again = await FileSession.open(moved, 'new-password-123', t.env);
    again.applyRecovery();
    expect(await opens(again, b, 2)).toBe(true);
    await again.close('discard');
  });

  it('日志提到的图片在它旁边找不到：照样能修改密码，恢复出来那张显示成“图片缺失”', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await crash(s);
    const [name] = await beside();
    await unlink(join(t.env.recoveryDir, name!));
    const pending = await FileSession.open(t.file(), PW, t.env);
    await pending.changePassword(PW, 'new-password-123');
    pending.applyRecovery();
    expect(pending.vault.getDoc(id)).toEqual(withImages(a, b));
    expect(await rejection(pending.readImage(b))).toBe('NOT_FOUND');
    await pending.save();
    await pending.close('discard');
  });

  it('崩溃之后文件被移动：日志和旁边的图片都跟着文件走，旧名字下的随后清掉', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await crash(s);
    const moved = join(t.dir, '换了名字.jp');
    await rename(t.file(), moved);
    const again = await FileSession.open(moved, PW, t.env);
    again.applyRecovery();
    expect(await opens(again, b, 2)).toBe(true); // 图片还在旧名字下
    await again.flushJournal();
    const names = await listDir(t.env.recoveryDir);
    expect(names).toHaveLength(2);
    const owner = again.journalPath.split('/').pop()!.split('.')[0]!;
    expect(names.every((n) => n.startsWith(owner))).toBe(true);
    expect(await opens(again, b, 2)).toBe(true);
    await again.close('discard');
  });

  it('崩溃之后文件被移动，恢复出来的图片马上又从正文里撤掉了：旧名字下的清掉之后，重做还找得到它', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    await crash(s);
    const moved = join(t.dir, '换了名字.jp');
    await rename(t.file(), moved);
    const again = await FileSession.open(moved, PW, t.env);
    again.applyRecovery();
    again.vault.updateArticle(id, { doc: withImages(a, a) }, T0 + 5); // 日志还没来得及写，图片就不在正文里了
    await again.flushJournal();
    expect(await opens(again, b, 2)).toBe(true);
    again.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 6);
    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(await opens(again, b, 2)).toBe(true);
    await again.close('discard');
  });

  it('另存为：新文件里图片都在，原文件不变；没用上的图片跟过去，旧名字下的都清掉', async () => {
    for (const noClone of [false, true]) {
      disk.noClone = noClone;
      const { s, id, a } = await seed();
      const original = await readFile(t.file());
      const b = await addUnsaved(s, id, 2, [a]);
      const undone = await add(s, 3); // 放进来又撤销了
      const target = t.file(`另一个${noClone}.jp`);
      await s.saveAs(target);
      expect((await readFile(t.file())).equals(original)).toBe(true);
      expect((await onDisk(target)).index.assets.map((x) => x.id)).toEqual([a, b]);
      const owner = s.journalPath.split('/').pop()!.split('.')[0]!;
      const left = await listDir(t.env.recoveryDir);
      expect(left).toHaveLength(1);
      expect(left[0]!.startsWith(owner)).toBe(true);
      s.vault.updateArticle(id, { doc: withImages(a, b, undone) }, T0 + 9); // 重做
      await s.save();
      for (const [x, n] of [[a, 1], [b, 2], [undone, 3]] as const) expect(await opens(s, x, n)).toBe(true);
      await s.close('discard');
      expect(await listDir(t.env.recoveryDir)).toEqual([]);
      const old = await FileSession.open(t.file(), PW, t.env);
      expect(await opens(old, a, 1)).toBe(true);
      await old.close('discard');
      await unlink(t.file());
    }
  });

  // ---- 备份 ----------------------------------------------------------------

  it('每天的备份里图片都在，照样打得开', async () => {
    for (const noClone of [false, true]) {
      disk.noClone = noClone;
      const { s, id, a } = await seed();
      t.clock.now += 86_400_000;
      s.vault.updateArticle(id, { title: '第二天' }, t.clock.now);
      await s.save();
      const names = await listDir(s.backupDir);
      expect(names).toHaveLength(1);
      const copy = t.file(`恢复${noClone}.jp`);
      await copyFile(join(s.backupDir, names[0]!), copy);
      const restored = await FileSession.open(copy, PW, t.env);
      expect(restored.vault.getMeta(id).title).toBe('');
      expect(await opens(restored, a, 1)).toBe(true);
      await restored.close('discard');
      await s.close('discard');
      await unlink(t.file());
    }
  });

  it('备份只能整份拷贝时，按总大小少留几份，最近的一份总是留着；能克隆就不受这个限制', async () => {
    const source = t.file('source.jp');
    await writeFile(source, Buffer.alloc(1000, 1));
    const dir = join(t.dir, 'backups');
    disk.noClone = true;
    for (let day = 1; day <= 9; day++) await backupDaily(source, dir, `2026-12-0${day}`, 3500);
    expect(await listDir(dir)).toEqual(['2026-12-07.jp', '2026-12-08.jp', '2026-12-09.jp']);
    await backupDaily(source, dir, '2026-12-10', 10);
    expect(await listDir(dir)).toEqual(['2026-12-10.jp']);
    if (!CAN_CLONE) return;
    disk.noClone = false;
    for (let day = 11; day <= 20; day++) await backupDaily(source, dir, `2026-12-${day}`, 10);
    expect(await listDir(dir)).toHaveLength(7);
  });

  it('文件头里的图片区长度，和索引、实际大小都对得上', async () => {
    const { s, id, a } = await seed();
    const b = await add(s, 2, 200_000);
    s.vault.updateArticle(id, { doc: withImages(a, b) }, T0 + 1);
    await s.save();
    const raw = await readFile(t.file());
    const { imageBytes } = parseFileHeader(raw);
    const { index } = await onDisk();
    expect(imageBytes).toBe(index.assets.reduce((n, x) => n + sealedLength(x), 0));
    // 少了一截（没拷完整）：打不开，不会当成好的
    await writeFile(t.file('cut.jp'), raw.subarray(0, raw.length - FILE_PAD_BLOCK));
    expect(await rejection(FileSession.open(t.file('cut.jp'), PW, t.env))).toBe('CORRUPT');
    await writeFile(t.file('cut.jp'), raw.subarray(0, FILE_HEADER_SIZE + 1000));
    expect(await rejection(FileSession.open(t.file('cut.jp'), PW, t.env))).toBe('CORRUPT');
    await s.close('discard');
  });
});
