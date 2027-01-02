/**
 * OpenFile：一直开着的文件失效之后（外接硬盘拔掉又插回来）重新打开。这里数的是句柄：开了几个，最后是不是都关了。
 */

import { mkdtemp, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

/** 这次测试里打开过的所有句柄。 */
const G = globalThis as unknown as { __jpOpened: FileHandle[] };
vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      (globalThis as unknown as typeof G).__jpOpened.push(handle);
      return handle;
    },
  };
});

import { OpenFile } from '../../src/main/storage/disk';

let dir: string;
let file: OpenFile;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'journal-pad-disk-'));
  await writeFile(join(dir, 'x'), Buffer.alloc(200, 7));
  G.__jpOpened = [];
  file = await OpenFile.open(join(dir, 'x'));
  // 开着的那个句柄从底下关掉：之后用它读什么都会出错，和磁盘被拔掉时一样。
  await (file as unknown as { handle: FileHandle }).handle.close();
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const stillOpen = (): number => G.__jpOpened.filter((handle) => handle.fd !== -1).length;

it.skipIf(process.platform === 'win32')('几处同时在读：各自重新打开了一个，只留下一个，多出来的当场关掉', async () => {
  const read = await Promise.all(Array.from({ length: 8 }, () => file.read(0, 100)));
  expect(read.every((bytes) => bytes.equals(Buffer.alloc(100, 7)))).toBe(true);
  expect(stillOpen()).toBe(1);
  await file.close();
  expect(stillOpen()).toBe(0);
});

it.skipIf(process.platform === 'win32')('正在重新打开的时候文件关了：新开的那个也关掉', async () => {
  const reading = file.read(0, 100).catch(() => null);
  while (G.__jpOpened.length < 2) await new Promise((next) => setImmediate(next));
  await file.close();
  await reading;
  expect(stillOpen()).toBe(0);
});
