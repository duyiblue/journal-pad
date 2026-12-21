/**
 * 图片的存取：文件格式（第 2 版的图片表）、Vault 里的图片仓库，以及恢复日志旁边的图片文件。
 * 存取只看图片开头的签名、不解码，所以这里的“图片”是签名加随机字节。
 * 上限调小了（见 vi.mock），这样不用真的造出上 G 的数据。
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { decodePayload, encodePayload } from '../../src/main/storage/codec';
import { newKeyMaterial, sealFile } from '../../src/main/storage/container';
import { assetId, parseJournal, Vault } from '../../src/main/vault';
import { docAssets, sniffImage } from '../../src/shared/assets';
import { JournalPadError } from '../../src/shared/errors';
import { docToLines, hasContent, LEAF_PLACEHOLDER } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { doc, FAST_KDF, makeTempEnv, para, type TempEnv } from './helpers';

vi.mock('../../src/shared/assets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/shared/assets')>()),
  MAX_IMAGE_BYTES: 64 * 1024,
  ASSET_LIMIT_BYTES: 100 * 1024,
}));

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

function newVault(): { v: Vault; cat: string } {
  const v = Vault.createEmpty(T0);
  return { v, cat: v.addCategory('日记', T0).id };
}

function save(v: Vault, now: number): Buffer {
  const prepared = v.prepareSave(now, 'test');
  prepared.commit();
  return Buffer.concat(prepared.parts);
}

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
    expect(sniffImage(box('heic', 'mif1'))).toBe('heic');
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

describe('Vault：图片仓库', () => {
  it('同一张图只存一份；不认识的格式、太大的图片放不进来；放进来本身不算改动', () => {
    const { v } = newVault();
    const a = v.addImage(png(1));
    expect(a.type).toBe('image/png');
    expect(v.addImage(png(1))).toEqual(a);
    expect(v.getAsset(a.id).bytes.equals(png(1))).toBe(true);
    expect(codeOf(() => v.addImage(Buffer.from('not an image')))).toBe('INVALID');
    expect(codeOf(() => v.addImage(png(2, 64 * 1024 + 1)))).toBe('INVALID');
    expect(codeOf(() => v.getAsset('AAAAAAAAAAAAAAAAAAAAAA'))).toBe('NOT_FOUND');
    expect(v.isDirty).toBe(true); // 只是因为新建了类别
    save(v, T0 + 1);
    v.addImage(png(3));
    expect(v.isDirty).toBe(false);
  });

  it('保存时只写正文用得着的图片；两篇文章用同一张，文件里也只有一份；读回来一字节不差', () => {
    const { v, cat } = newVault();
    const a = v.addImage(png(1)).id;
    const b = v.addImage(png(2)).id;
    const unused = v.addImage(png(3)).id;
    const x = v.createArticle({ categoryId: cat, doc: withImages(a, b) }, T0).id;
    const y = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const payload = save(v, T0 + 1);

    const { index } = decodePayload(payload);
    expect(index.assets.map((e) => e.id).sort()).toEqual([a, b].sort());
    expect(index.articles.find((e) => e.id === x)!.assets).toEqual([a, b]);
    expect(index.articles.find((e) => e.id === y)!.assets).toEqual([a]);

    const r = Vault.fromPayload(payload);
    expect(r.getAsset(a).bytes.equals(png(1))).toBe(true);
    expect(r.getAsset(b).bytes.equals(png(2))).toBe(true);
    expect(codeOf(() => r.getAsset(unused))).toBe('NOT_FOUND');
    expect(r.getDoc(x)).toEqual(withImages(a, b));
  });

  it('换掉的图片留在历史版本里；文章被永久删除之后，下次保存就不再写它', () => {
    const { v, cat } = newVault();
    const a = v.addImage(png(1)).id;
    const b = v.addImage(png(2)).id;
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    save(v, T0 + 1);
    v.updateArticle(x, { doc: withImages(b) }, T0 + 2);
    let r = Vault.fromPayload(save(v, T0 + 3));
    const [old] = r.getHistory(x).versions;
    expect(r.getVersionDoc(x, old!.t).doc).toEqual(withImages(a));
    expect(r.getAsset(a).bytes.equals(png(1))).toBe(true); // 只有旧版本还用着它

    v.trash([x], T0 + 4);
    v.purgeTrashed([x]);
    r = Vault.fromPayload(save(v, T0 + 5));
    expect(decodePayload(save(v, T0 + 6)).index.assets).toEqual([]);
    expect(codeOf(() => r.getAsset(a))).toBe('NOT_FOUND');
  });

  it('只放了一张图片（或者一个空表格）的新文章不是空白草稿：算改动，会写进文件', () => {
    const { v, cat } = newVault();
    save(v, T0);
    const x = v.createArticle({ categoryId: cat }, T0 + 1).id;
    expect(v.isBlankDraft(x)).toBe(true);
    v.updateArticle(x, { doc: withImages(v.addImage(png(1)).id) }, T0 + 2);
    expect(v.isBlankDraft(x)).toBe(false);
    const y = v.createArticle({ categoryId: cat }, T0 + 3).id;
    v.updateArticle(y, { doc: { type: 'doc', content: [figure(table([''], ['']))] } }, T0 + 4);
    expect(v.isBlankDraft(y)).toBe(false);
    expect(v.dirtyArticleCount).toBe(2);
    expect(Vault.fromPayload(save(v, T0 + 5)).articleCount).toBe(2);
  });

  it('正文里的图片找不到了（比如恢复时没能找回）：照样保存，文件里不提它，正文原样留着', () => {
    const { v, cat } = newVault();
    const ghost = assetId(png(9));
    const x = v.createArticle({ categoryId: cat, doc: withImages(ghost) }, T0).id;
    const payload = save(v, T0 + 1);
    expect(decodePayload(payload).index.articles.find((e) => e.id === x)!.assets).toBeUndefined();
    expect(Vault.fromPayload(payload).getDoc(x)).toEqual(withImages(ghost));
  });

  it('图片总量有上限：只算正文（含历史版本）用得着的；到了上限就放不进来', () => {
    const { v, cat } = newVault();
    const big = (seed: number): Buffer => png(seed, 40 * 1024);
    const x = v.createArticle({ categoryId: cat }, T0).id;
    const a = v.addImage(big(1)).id;
    v.addImage(big(2)); // 放进来但没用上：不算
    expect(v.assetBytes()).toBe(0);
    v.updateArticle(x, { doc: withImages(a) }, T0 + 1);
    expect(v.assetBytes()).toBe(40 * 1024);
    const b = v.addImage(big(3)).id;
    v.updateArticle(x, { doc: withImages(a, b, a) }, T0 + 2);
    expect(v.assetBytes()).toBe(80 * 1024);
    expect(codeOf(() => v.addImage(big(4)))).toBe('INVALID');
    // 已经在的图片再用一次不占地方
    expect(v.addImage(big(1)).id).toBe(a);
  });

  it('文件大到打不开之前，宁可不写', async () => {
    const km = await newKeyMaterial(PW, FAST_KDF);
    expect(codeOf(() => sealFile([{ length: 2 ** 31 } as unknown as Buffer], km))).toBe('INVALID');
  });
});

describe('文件格式：图片表的校验', () => {
  function base(): { index: ReturnType<typeof decodePayload>['index']; blobArea: Buffer; a: string } {
    const { v, cat } = newVault();
    const a = v.addImage(png(1)).id;
    v.createArticle({ categoryId: cat, doc: withImages(a) }, T0);
    return { ...decodePayload(save(v, T0 + 1)), a };
  }
  const reload = (index: object, blobArea: Buffer): string =>
    codeOf(() => decodePayload(Buffer.concat(encodePayload(index as never, [blobArea]))));

  it('格式不对、重复、文章提到不存在的图片、图片是压缩过的：一律当作损坏', () => {
    const { index, blobArea, a } = base();
    expect(reload(index, blobArea)).toBe('NO_ERROR');
    expect(reload({ ...index, assets: [{ ...index.assets[0], type: 'image/heic' }] }, blobArea)).toBe('CORRUPT');
    expect(reload({ ...index, assets: [index.assets[0], index.assets[0]] }, blobArea)).toBe('CORRUPT');
    expect(reload({ ...index, assets: [{ ...index.assets[0], blob: [...index.assets[0]!.blob.slice(0, 2), 1] }] }, blobArea)).toBe('CORRUPT');
    expect(reload({ ...index, assets: [] }, blobArea)).toBe('CORRUPT'); // 文章还提着 a
    const article = index.articles[0]!;
    expect(reload({ ...index, articles: [{ ...article, assets: [a, 'AAAAAAAAAAAAAAAAAAAAAA'] }] }, blobArea)).toBe('CORRUPT');
    const { assets: _drop, ...noTable } = index;
    expect(reload(noTable, blobArea)).toBe('CORRUPT');
  });

  it('第 1 版的文件打不开', () => {
    const { index, blobArea } = base();
    const parts = encodePayload({ ...index, v: 1 }, [blobArea]);
    parts[0]!.writeUInt32BE(1, 4);
    expect(codeOf(() => decodePayload(Buffer.concat(parts)))).toBe('CORRUPT');
  });
});

describe('Vault：恢复日志里的图片', () => {
  it('日志只列出文件里还没有的图片；凭日志旁边找回来的字节恢复，对不上 id 的不要', () => {
    const { v, cat } = newVault();
    const a = v.addImage(png(1)).id;
    const x = v.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    const base = save(v, T0 + 1);
    const b = v.addImage(png(2)).id;
    const c = v.addImage(png(3)).id;
    v.updateArticle(x, { doc: withImages(a, b, c) }, T0 + 2);

    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(T0 + 3))));
    expect(journal.assets).toEqual([
      { id: b, type: 'image/png' },
      { id: c, type: 'image/png' },
    ]);

    const r = Vault.fromPayload(base);
    r.applyJournal(journal, T0 + 4, new Map([[b, png(2)], [c, png(4)]]));
    expect(r.getDoc(x)).toEqual(withImages(a, b, c));
    expect(r.getAsset(b).bytes.equals(png(2))).toBe(true);
    expect(codeOf(() => r.getAsset(c))).toBe('NOT_FOUND'); // 字节和 id 对不上：显示成“图片缺失”
    expect(r.getAsset(a).bytes.equals(png(1))).toBe(true);
  });

  it('日志里的图片表格式不对：整份日志不认', () => {
    const { v, cat } = newVault();
    v.createArticle({ categoryId: cat, doc: withImages(v.addImage(png(1)).id) }, T0);
    const raw = JSON.parse(JSON.stringify(v.exportJournal(T0))) as { assets: unknown[] };
    expect(codeOf(() => parseJournal({ ...raw, assets: [{ id: '../x', type: 'image/png' }] }))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal({ ...raw, assets: 'x' }))).toBe('CORRUPT');
  });
});

describe('FileSession：图片', () => {
  let t: TempEnv;
  beforeEach(async () => {
    t = await makeTempEnv();
  });
  afterEach(async () => {
    await t.cleanup();
  });

  const listDir = async (dir: string): Promise<string[]> => (await readdir(dir).catch(() => [] as string[])).sort();
  const images = async (): Promise<string[]> => (await listDir(t.env.recoveryDir)).filter((n) => n.endsWith('.jpa'));

  /** 新建文件，放一篇带一张图的文章，保存。 */
  async function seed(): Promise<{ s: FileSession; id: string; a: string }> {
    const s = await FileSession.create(t.file(), PW, t.env);
    const cat = s.vault.addCategory('日记', T0).id;
    const a = s.vault.addImage(png(1)).id;
    const id = s.vault.createArticle({ categoryId: cat, doc: withImages(a) }, T0).id;
    s.noteMutation();
    await s.save();
    return { s, id, a };
  }

  /** 往文章里加一张新图片（没有保存），把恢复日志写到最新。 */
  async function addUnsaved(s: FileSession, id: string, seed: number, keep: string[]): Promise<string> {
    const b = s.vault.addImage(png(seed)).id;
    s.vault.updateArticle(id, { doc: withImages(...keep, b) }, T0 + seed);
    s.noteMutation();
    await s.flushJournal();
    return b;
  }

  it('文件里看不到图片的原始字节；日志旁边的图片文件也是加密的', async () => {
    const { s, id, a } = await seed();
    const probe = png(1).subarray(100, 132);
    expect((await readFile(t.file())).includes(probe)).toBe(false);
    await addUnsaved(s, id, 2, [a]);
    const [name] = await images();
    expect(name).toBeDefined();
    const raw = await readFile(join(t.env.recoveryDir, name!));
    expect(raw.includes(png(2).subarray(100, 132))).toBe(false);
    expect(raw.length % (64 * 1024)).toBe(0);
    await s.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  it('崩溃之后重新打开：没保存的图片跟着恢复回来；保存之后日志和图片文件都清掉', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    expect(await images()).toHaveLength(1); // a 已经在文件里，只有 b 要另存
    // —— 崩溃 ——
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toMatchObject({ articleCount: 1 });
    again.applyRecovery();
    expect(again.vault.getDoc(id)).toEqual(withImages(a, b));
    expect(again.vault.getAsset(b).bytes.equals(png(2))).toBe(true);
    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
    const final = await FileSession.open(t.file(), PW, t.env);
    expect(final.vault.getAsset(b).bytes.equals(png(2))).toBe(true);
    await final.close('discard');
  });

  it('一张图只写一次；正文不再用它了，日志旁边那个文件也就删掉', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const [name] = await images();
    const ino = (await stat(join(t.env.recoveryDir, name!))).ino;
    s.vault.updateArticle(id, { doc: { ...withImages(a, b), content: [...withImages(a, b).content!, para('又写了一段')] } }, T0 + 10);
    s.noteMutation();
    await s.flushJournal();
    expect((await stat(join(t.env.recoveryDir, name!))).ino).toBe(ino); // 没有重写
    s.vault.updateArticle(id, { doc: withImages(a, a) }, T0 + 11);
    s.noteMutation();
    await s.flushJournal();
    expect(await images()).toEqual([]);
    expect(await listDir(t.env.recoveryDir)).toHaveLength(1); // 日志还在：正文改过
    await s.close('discard');
  });

  it('放弃恢复：日志连同旁边的图片一起删掉', async () => {
    const { s, id, a } = await seed();
    await addUnsaved(s, id, 2, [a]);
    const again = await FileSession.open(t.file(), PW, t.env);
    await again.discardRecovery();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
    void s;
  });

  it('修改密码：日志旁边的图片也换成新密钥；旧的都清掉；崩溃后用新密码照样恢复', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    const before = await listDir(t.env.recoveryDir);
    await s.changePassword(PW, 'new-password-123');
    const after = await listDir(t.env.recoveryDir);
    expect(after).toHaveLength(2);
    expect(after.some((n) => before.includes(n))).toBe(false);
    // —— 崩溃 ——
    const again = await FileSession.open(t.file(), 'new-password-123', t.env);
    again.applyRecovery();
    expect(again.vault.getAsset(b).bytes.equals(png(2))).toBe(true);
    await again.close('discard');
  });

  it('还没决定要不要恢复就修改密码：图片照样换成新密钥带过去', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    void s;
    const pending = await FileSession.open(t.file(), PW, t.env);
    await pending.changePassword(PW, 'new-password-123');
    await pending.close('keep');
    const again = await FileSession.open(t.file(), 'new-password-123', t.env);
    again.applyRecovery();
    expect(again.vault.getAsset(b).bytes.equals(png(2))).toBe(true);
    await again.close('discard');
  });

  it('崩溃之后文件被移动：日志和旁边的图片都跟着文件走，旧名字下的随后清掉', async () => {
    const { s, id, a } = await seed();
    const b = await addUnsaved(s, id, 2, [a]);
    void s;
    const moved = join(t.dir, '换了名字.jp');
    await import('node:fs/promises').then((fs) => fs.rename(t.file(), moved));
    const again = await FileSession.open(moved, PW, t.env);
    again.applyRecovery();
    expect(again.vault.getAsset(b).bytes.equals(png(2))).toBe(true);
    await again.flushJournal();
    const names = await listDir(t.env.recoveryDir);
    expect(names).toHaveLength(2);
    expect(names.every((n) => n.startsWith(again.journalPath.split('/').pop()!.replace('.jpj', '')))).toBe(true);
    await again.close('discard');
  });

  it('另存为：旧名字下的日志和图片都清掉', async () => {
    const { s, id, a } = await seed();
    await addUnsaved(s, id, 2, [a]);
    await s.saveAs(t.file('另一个.jp'));
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await s.close('discard');
  });
});
