/**
 * 用一份完全独立的 Python 实现（tools/decrypt.py，只照着格式文档写）来解密软件写出的文件，
 * 交叉验证“磁盘上的格式 = 文档里写的格式”。
 * 机器上没有 Python 或 cryptography 包时自动跳过。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { DEFAULT_ALIGN, docToText } from '../../src/shared/text';
import type { DocJson, Note } from '../../src/shared/types';
import { doc, makeTempEnv, type TempEnv } from './helpers';

const TOOL = join(__dirname, '..', '..', 'tools', 'decrypt.py');

function findPython(): string | null {
  for (const bin of ['python3', 'python']) {
    const r = spawnSync(bin, ['-c', 'import cryptography, hashlib; hashlib.scrypt'], { stdio: 'ignore' });
    if (r.status === 0) return bin;
  }
  return null;
}

const python = findPython();

describe.skipIf(!python)('与独立的 Python 解密实现互通', () => {
  let t: TempEnv;
  beforeAll(async () => {
    t = await makeTempEnv();
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it('Python 能解开文件，并得到完全一致的内容', async () => {
    const password = 'pässwörd-密码-🔑';
    const s = await FileSession.create(t.file(), password, t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    const school = s.vault.addTag('学校', t.clock.now).id;
    const long = doc('第一段：' + '很长的中文内容，用来触发压缩。'.repeat(40), 'English paragraph too.', '');
    const a = s.vault.createArticle(
      { categoryId: diary, title: '第一篇', doc: long, tagIds: [school], inherent: '2026-12-01T08:00:00' },
      t.clock.now,
    ).id;
    const b = s.vault.createArticle({ categoryId: diary, title: '短', doc: doc('短') }, t.clock.now).id;
    await s.save();
    s.vault.updateArticle(a, { doc: doc('改过之后的版本') }, t.clock.now + 1000);
    s.vault.setMeta(a, { stars: 2 });
    s.vault.trash([b], t.clock.now + 2000);
    await s.save();
    await s.close('discard');

    const out = execFileSync(python!, [TOOL, t.file(), '--json', '-'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: password },
      maxBuffer: 64 * 1024 * 1024,
    }).toString('utf8');
    const db = JSON.parse(out) as {
      categories: { id: string; name: string }[];
      tags: { name: string }[];
      articles: {
        id: string;
        title: string;
        inherent: string;
        stars?: number;
        deleted: number | null;
        doc: unknown;
        versions: { doc: unknown }[];
      }[];
    };
    expect(db.categories.map((c) => c.name)).toEqual(['日记']);
    expect(db.tags.map((x) => x.name)).toEqual(['学校']);
    const pa = db.articles.find((x) => x.id === a)!;
    const pb = db.articles.find((x) => x.id === b)!;
    expect(pa.title).toBe('第一篇');
    expect(pa.inherent).toBe('2026-12-01T08:00:00');
    expect(pa.stars).toBe(2);
    expect(pa.doc).toEqual(doc('改过之后的版本'));
    expect(pa.versions.length).toBe(1);
    expect(pa.versions[0]!.doc).toEqual(long);
    expect(pb.deleted).toBe(t.clock.now + 2000);
    expect(pb.doc).toEqual(doc('短'));
    expect(pb).not.toHaveProperty('stars'); // 没有星就不写

    const listing = execFileSync(python!, [TOOL, t.file(), '--list'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: password },
    }).toString('utf8');
    expect(listing).toContain('[日记]  第一篇  ★★  ');
    expect(listing).toContain('[日记]  短（回收站）  1字');
  });

  it('引用：Python 读到的节点一模一样；导出纯文本时写明引的是哪篇、哪段话', async () => {
    const password = 'citations';
    const file = t.file('cites.jp');
    const s = await FileSession.create(file, password, t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    const sea = s.vault.createArticle(
      { categoryId: diary, title: '周末去了海边', doc: doc('浪很大，风也很大。'), inherent: '2026-12-05T09:00:00' },
      t.clock.now,
    ).id;
    const gone = s.vault.createArticle({ categoryId: diary, title: '会被删掉的', doc: doc('…') }, t.clock.now).id;
    const cite = (target: string, quote: string | null): DocJson => ({
      type: 'citation',
      attrs: { target, quote, before: '', after: quote === null ? '' : '，风也很大。', show: 'both', paren: false },
    });
    const citing: DocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: DEFAULT_ALIGN },
          content: [{ type: 'text', text: '想起' }, cite(sea, '浪很大'), { type: 'text', text: '，还有' }, cite(sea, null), { type: 'text', text: '和' }, cite(gone, null)],
        },
      ],
    };
    const b = s.vault.createArticle({ categoryId: diary, title: '读后感', doc: citing, inherent: '2026-12-08T09:00:00' }, t.clock.now).id;
    await s.save();
    s.vault.trash([gone], t.clock.now + 1);
    s.vault.purgeTrashed([gone]);
    await s.save();
    await s.close('discard');

    const env = { ...process.env, JOURNAL_PAD_PASSWORD: password };
    const db = JSON.parse(execFileSync(python!, [TOOL, file, '--json', '-'], { env, maxBuffer: 64 * 1024 * 1024 }).toString('utf8')) as {
      articles: { id: string; doc: DocJson }[];
    };
    expect(db.articles.find((x) => x.id === b)!.doc).toEqual(citing);

    // 软件自己拼的纯文字里，一处引用是一个占位符；导出给人看的文本里把它写成一句话
    const obj = String.fromCharCode(0xfffc);
    expect(docToText(citing)).toBe(`想起${obj}，还有${obj}和${obj}`);
    const out = join(t.dir, 'exported');
    execFileSync(python!, [TOOL, file, '--text', out], { env });
    const name = readdirSync(out).find((f) => f.includes('读后感'))!;
    const body = readFileSync(join(out, name), 'utf8');
    expect(body).toContain('想起〔引用：《周末去了海边》，2026-12-05：“浪很大”〕，还有〔引用：《周末去了海边》，2026-12-05〕和〔引用：已不存在的文章〕');
  });

  it('链接：Python 读到的一模一样；导出纯文本时，显示的不是网址的，后面写上网址', async () => {
    const password = 'links-only';
    const file = t.file('links.jp');
    const s = await FileSession.create(file, password, t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    const link = (href: string) => ({ type: 'link', attrs: { href } });
    const a = link('https://example.com/a');
    const b = link('https://example.com/日记');
    const linked: DocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: DEFAULT_ALIGN },
          content: [
            { type: 'text', text: '看' },
            { type: 'text', text: '这篇', marks: [a] },
            { type: 'text', text: '报道', marks: [a, { type: 'bold' }] }, // 一处链接里有几个字加粗，还是一处
            { type: 'text', text: '那篇', marks: [b] },
            { type: 'text', text: '，和' },
            { type: 'text', text: 'https://example.com/a', marks: [a] },
          ],
        },
      ],
    };
    const id = s.vault.createArticle({ categoryId: diary, title: '读报', doc: linked }, t.clock.now).id;
    await s.save();
    await s.close('discard');

    const env = { ...process.env, JOURNAL_PAD_PASSWORD: password };
    const db = JSON.parse(execFileSync(python!, [TOOL, file, '--json', '-'], { env }).toString('utf8')) as { articles: { id: string; doc: DocJson }[] };
    expect(db.articles.find((x) => x.id === id)!.doc).toEqual(linked);
    const out = join(t.dir, 'exported-links');
    execFileSync(python!, [TOOL, file, '--text', out], { env });
    const body = readFileSync(join(out, readdirSync(out)[0]!), 'utf8');
    expect(body).toContain('看这篇报道〔https://example.com/a〕那篇〔https://example.com/日记〕，和https://example.com/a\n');
  });

  it('图片、表格和聊天记录：Python 读到的正文一模一样，导出的图片一字节不差；纯文本里图片写成一行说明，表格一行一行写出来，聊天记录写明每条是谁说的、标着的时间，横线写成三个减号', async () => {
    const password = 'figures';
    const file = t.file('figures.jp');
    const s = await FileSession.create(file, '以前用的密码', t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    // 一张“图片”：PNG 的签名加上一些字节（存取不解码）
    const bytes = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('海边的照片'.repeat(50))]);
    const img = (await s.addImage(bytes)).id;
    // 一张“HEIC 照片”：原图后面跟着一份显示用的 JPEG。它比前一张大，占好几个 64 KiB
    const photo = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic\0\0\0\0mif1heic', 'latin1'), Buffer.from('原图'.repeat(30_000))]);
    const heic = (await s.addImage(photo, Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('显示用'.repeat(9000))]))).id;
    const picture = (src: string, caption: DocJson): DocJson => ({
      type: 'figure',
      attrs: { align: 'center', width: 320 },
      content: [{ type: 'image', attrs: { src, width: 640, height: 480 } }, caption],
    });
    const p = (text: string): DocJson => ({ type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text }] });
    const td = (type: string, text: string, colspan = 1): DocJson => ({ type, attrs: { colspan, rowspan: 1 }, content: [p(text)] });
    /** 一段聊天记录：对方的名字（可以空着），两条消息，头一条标着时间，题注（可以没有）。 */
    const chat = (name: string, caption: string): DocJson => {
      const words = (text: string): Partial<DocJson> => (text ? { content: [{ type: 'text', text }] } : {});
      const lines: DocJson[] = [
        { type: 'chatName', ...words(name) },
        { type: 'chatMessage', attrs: { side: 'them', time: '2026-12-05T18:30:00' }, ...words('到了吗') },
        { type: 'chatMessage', attrs: { side: 'me', time: null }, content: [{ type: 'text', text: '还有两站' }, { type: 'hardBreak' }, { type: 'text', text: '你先点菜' }] },
      ];
      return { type: 'figure', attrs: { align: 'center', width: null }, content: [{ type: 'chat', content: lines }, { type: 'caption', ...words(caption) }] };
    };
    const figures: DocJson = {
      type: 'doc',
      content: [
        p('前面'),
        { type: 'horizontalRule' },
        picture(img, { type: 'caption', content: [{ type: 'text', text: '傍晚的海边' }] }),
        picture(heic, { type: 'caption' }),
        {
          type: 'figure',
          attrs: { align: 'left', width: null },
          content: [
            {
              type: 'table',
              attrs: { widths: [40, 60] },
              content: [
                { type: 'tableRow', content: [td('tableHeader', '日期'), td('tableHeader', '去了哪儿')] },
                { type: 'tableRow', content: [td('tableCell', '周六'), td('tableCell', '海边')] },
                { type: 'tableRow', content: [td('tableCell', '一整天都在下雨', 2)] },
              ],
            },
            { type: 'caption' },
          ],
        },
        chat('小林', '约饭'),
        chat('', ''),
      ],
    };
    const id = s.vault.createArticle({ categoryId: diary, title: '有图有表', doc: figures }, t.clock.now).id;
    await s.save();
    await s.changePassword('以前用的密码', password); // 图片没有重新加密，换了密码照样解得开
    await s.close('discard');

    const env = { ...process.env, JOURNAL_PAD_PASSWORD: password };
    const db = JSON.parse(execFileSync(python!, [TOOL, file, '--json', '-'], { env }).toString('utf8')) as {
      assets: { id: string; type: string; size: number }[];
      articles: { id: string; doc: DocJson; assets?: string[] }[];
    };
    expect(db.assets).toEqual([
      { id: img, type: 'image/png', size: bytes.length },
      { id: heic, type: 'image/heic', size: photo.length, jpeg: 81_003 },
    ]);
    expect(db.articles.find((x) => x.id === id)).toMatchObject({ doc: figures, assets: [img, heic] });

    const pics = join(t.dir, 'pictures');
    execFileSync(python!, [TOOL, file, '--images', pics], { env });
    expect(readdirSync(pics).sort()).toEqual([`${img}.png`, `${heic}.heic`].sort());
    expect(readFileSync(join(pics, `${img}.png`)).equals(bytes)).toBe(true);
    expect(readFileSync(join(pics, `${heic}.heic`)).equals(photo)).toBe(true);

    const out = join(t.dir, 'figures-text');
    execFileSync(python!, [TOOL, file, '--text', out], { env });
    const body = readFileSync(join(out, readdirSync(out)[0]!), 'utf8');
    expect(body).toContain(`前面\n---\n〔图片 ${img}.png：傍晚的海边〕\n〔图片 ${heic}.heic〕\n日期 | 去了哪儿\n周六 | 海边\n一整天都在下雨\n`);
    expect(body).toContain('〔2026-12-05 18:30〕\n小林：到了吗\n我：还有两站 你先点菜\n〔和小林的聊天记录：约饭〕\n〔2026-12-05 18:30〕\n对方：到了吗\n我：还有两站 你先点菜\n〔聊天记录〕');
  });

  it('批注：Python 读到的每一项都一样，那段话就在记着的位置上；导出纯文本时写在正文后面，写明什么时候写的、批的是哪句', async () => {
    const password = 'annotations';
    const file = t.file('notes.jp');
    const s = await FileSession.create(file, password, t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    const obj = String.fromCharCode(0xfffc);
    const body = doc('风很大。', '听了一下午的海浪，什么也没想。');
    const note = (id: string, text: string, when: string, passage: Note['passage']): Note => {
      const createdAt = new Date(when).getTime();
      return { id, text, createdAt, editedAt: createdAt, passage };
    };
    const notes = [
      note('b', '又读到这里。\n只记得风。', '2030-03-18T08:25:00', { quote: '听了一下午的海浪', before: '风很大。\n', after: '，什么也没想。', at: 5 }),
      note('a', '去年的今天。', '2027-12-05T22:10:00', { quote: '听了一下午的海浪', before: '风很大。\n', after: '，什么也没想。', at: 5 }),
      note('c', '写得很平静。', '2030-03-18T08:31:00', null),
      note('d', '那时候还不敢写出来。', '2030-03-18T08:40:00', { quote: '其实很难过', before: '什么也没想。', after: '', at: null }),
      note('e', '这张照片呢？', '2030-03-18T08:50:00', { quote: obj, before: '', after: '\n', at: null }),
    ];
    const id = s.vault.createArticle({ categoryId: diary, title: '周末去了海边', doc: body }, t.clock.now).id;
    s.vault.updateArticle(id, { notes }, t.clock.now);
    s.vault.createArticle({ categoryId: diary, title: '没有批注的', doc: doc('…') }, t.clock.now);
    await s.save();
    await s.close('discard');

    const env = { ...process.env, JOURNAL_PAD_PASSWORD: password };
    const db = JSON.parse(execFileSync(python!, [TOOL, file, '--json', '-'], { env }).toString('utf8')) as {
      articles: { id: string; doc: DocJson; notes?: Note[] }[];
    };
    const read = db.articles.find((x) => x.id === id)!;
    expect(read.notes).toEqual(notes);
    expect(docToText(read.doc).slice(5, 5 + 8)).toBe('听了一下午的海浪');
    expect(db.articles.filter((x) => 'notes' in x)).toHaveLength(1);

    const listing = execFileSync(python!, [TOOL, file, '--list'], { env }).toString('utf8').split('\n');
    expect(listing.find((line) => line.includes('周末去了海边'))).toContain('批注5条');
    expect(listing.find((line) => line.includes('没有批注的'))).not.toContain('批注5条');

    const out = join(t.dir, 'notes-text');
    execFileSync(python!, [TOOL, file, '--text', out], { env });
    const text = readFileSync(join(out, readdirSync(out).find((f) => f.includes('周末去了海边'))!), 'utf8');
    expect(text.slice(text.indexOf('风很大。\n听'))).toBe(
      [
        '风很大。\n听了一下午的海浪，什么也没想。\n\n',
        '〔批注 2027-12-05 22:10，批“听了一下午的海浪”〕\n去年的今天。\n',
        '〔批注 2030-03-18 08:25，批“听了一下午的海浪”〕\n又读到这里。\n只记得风。\n',
        '〔批注 2030-03-18 08:31，批整篇〕\n写得很平静。\n',
        '〔批注 2030-03-18 08:40，批“其实很难过”，正文里已经没有这段话〕\n那时候还不敢写出来。\n',
        '〔批注 2030-03-18 08:50，批“图片”，正文里已经没有这段话〕\n这张照片呢？\n',
      ].join('\n'),
    );
  });

  it('一张图片坏了：Python 说出是哪一张，别的照样导出', async () => {
    const env = { ...process.env, JOURNAL_PAD_PASSWORD: 'figures' };
    const raw = readFileSync(t.file('figures.jp'));
    raw[80 + 300] = raw[80 + 300]! ^ 1; // 第一张图片的那一段
    const file = t.file('damaged-image.jp');
    writeFileSync(file, raw);
    const out = join(t.dir, 'some-pictures');
    const r = spawnSync(python!, [TOOL, file, '--images', out], { env });
    expect(r.status).toBe(1);
    expect(r.stderr.toString('utf8')).toContain('已损坏或被篡改');
    expect(readdirSync(out).map((n) => n.split('.')[1])).toEqual(['heic']);
  });

  it('密码错误时 Python 实现同样打不开', async () => {
    const r = spawnSync(python!, [TOOL, t.file(), '--list'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: 'wrong password' },
    });
    expect(r.status).toBe(1);
    expect(r.stderr.toString('utf8')).toContain('密码不正确');
    expect(r.stdout.toString('utf8')).toBe('');
  });
});
