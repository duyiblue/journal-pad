/**
 * 写盘前后的两道核对（FileSession 的 selfCheck、jpFile 的 writeVersion）：封出来的、写下去的只要有一处不对，
 * 这次保存就算没成，原来的文件一个字节都不动，改动还留着，之后照样存得进去。
 */

import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { doc, makeTempEnv, type TempEnv } from './helpers';

/** 现在保存时哪一步出错。 */
const wrong = vi.hoisted((): { step: 'seal' | 'content' | 'place' | 'write' | null } => ({ step: null }));

function flip(data: Buffer): Buffer {
  const copy = Buffer.from(data);
  copy[copy.length >> 1]! ^= 1;
  return copy;
}

vi.mock('../../src/main/storage/container', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/container')>();
  const sealFile: typeof real.sealFile = (parts, km, imageBytes) => {
    if (wrong.step === 'seal') return flip(real.sealFile(parts, km, imageBytes));
    return real.sealFile(wrong.step === 'content' ? [...parts.slice(0, -1), flip(parts.at(-1)!)] : parts, km, imageBytes);
  };
  return { ...real, sealFile };
});
vi.mock('../../src/main/storage/codec', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/codec')>();
  const encodePayload: typeof real.encodePayload = (index, blobs) => real.encodePayload(index, wrong.step === 'place' ? [...blobs].reverse() : blobs);
  return { ...real, encodePayload };
});
vi.mock('../../src/main/storage/disk', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/disk')>();
  const writeAt: typeof real.writeAt = (handle, data, pos) => real.writeAt(handle, wrong.step === 'write' ? flip(data) : data, pos);
  return { ...real, writeAt };
});

let t: TempEnv;
beforeEach(async () => {
  t = await makeTempEnv();
});
afterEach(async () => {
  wrong.step = null;
  await t.cleanup();
});

it.each([
  ['加密出来的有一个字节不对', 'seal', 'INTERNAL'],
  ['加密进去的不是要写的内容', 'content', 'INTERNAL'],
  ['正文没有放在索引说的地方', 'place', 'INTERNAL'],
  ['写到磁盘上的有一个字节不对', 'write', 'IO'],
] as const)('%s：没存成，原来的文件不动，改动还在', async (_name, step, code) => {
  const s = await FileSession.create(t.file(), 'correct-horse', t.env);
  const categoryId = s.vault.addCategory('日记', t.clock.now).id;
  const [a, b] = ['甲', '乙'].map((title) => s.vault.createArticle({ categoryId, title, doc: doc(`${title}原来的话`) }, t.clock.now).id);
  await s.save();
  const before = await readFile(t.file());

  s.vault.updateArticle(a!, { doc: doc('甲改过的话') }, t.clock.now);
  s.vault.updateArticle(b!, { doc: doc('乙改过的一句话') }, t.clock.now);
  wrong.step = step;
  await expect(s.save()).rejects.toMatchObject({ code });
  expect((await readFile(t.file())).equals(before)).toBe(true);
  expect(s.vault.isDirty).toBe(true);

  wrong.step = null;
  await s.save();
  await s.close('discard');
  const again = await FileSession.open(t.file(), 'correct-horse', t.env);
  expect(again.vault.getDoc(b!)).toEqual(doc('乙改过的一句话'));
  await again.close('discard');
});
