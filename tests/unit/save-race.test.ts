/**
 * 保存还在写盘时（“写 .jp 文件”这一步被扣住，放行之后可以让它失败），又来了别的会话级操作。
 */

import { copyFile, readdir, readFile, rename } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

interface Gate {
  arrived: () => void;
  hold: Promise<void>;
  fail: boolean;
}
const G = globalThis as unknown as { __jpUnitWriteGate: Gate | null };
G.__jpUnitWriteGate = null;

vi.mock('../../src/main/storage/atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/atomic')>();
  return {
    ...real,
    replaceFile: async (...args: Parameters<typeof real.replaceFile>) => {
      const holder = globalThis as unknown as { __jpUnitWriteGate: Gate | null };
      const gate = holder.__jpUnitWriteGate;
      if (gate && args[0].endsWith('.jp')) {
        holder.__jpUnitWriteGate = null;
        gate.arrived();
        await gate.hold;
        if (gate.fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return real.replaceFile(...args);
    },
  };
});

import { FileSession } from '../../src/main/fileSession';
import { docToText } from '../../src/shared/text';
import { doc, makeTempEnv, type TempEnv } from './helpers';

const PW = 'correct-horse-battery';
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** 扣住下一次“写 .jp 文件”。fail：放行之后让它失败（磁盘满）。 */
function holdNextFileWrite(opts: { fail?: boolean } = {}): { arrived: Promise<void>; release: () => void } {
  let arrived!: () => void;
  let release!: () => void;
  const arrivedP = new Promise<void>((r) => (arrived = r));
  const hold = new Promise<void>((r) => (release = r));
  G.__jpUnitWriteGate = { arrived, hold, fail: opts.fail === true };
  return { arrived: arrivedP, release };
}

async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (err) {
    return String((err as { code?: unknown }).code ?? 'error');
  }
}

let t: TempEnv;
beforeEach(async () => {
  t = await makeTempEnv();
});
afterEach(async () => {
  G.__jpUnitWriteGate = null;
  await t.cleanup();
});

async function seed(): Promise<{ s: FileSession; id: string }> {
  const s = await FileSession.create(t.file(), PW, t.env);
  const cat = s.vault.addCategory('日记', t.clock.now).id;
  const id = s.vault.createArticle({ categoryId: cat, title: '第一篇', doc: doc('已保存的内容') }, t.clock.now).id;
  s.noteMutation();
  await s.save();
  return { s, id };
}

it('保存写到一半时关闭并选了“不保存”，而那次保存没写成：文件照样关，但恢复日志留着，按过保存的内容下次打开能恢复', async () => {
  const { s, id } = await seed();
  s.vault.updateArticle(id, { doc: doc('按了保存、以为存上了的内容') }, t.clock.now + 1);
  s.noteMutation();
  await sleep(80); // 恢复日志此时已经写好（真实应用里是改动之后不到一秒）
  await s.idle();

  const write = holdNextFileWrite({ fail: true });
  const saving = outcome(s.save()); // ⌘S：这次写盘较慢
  await write.arrived;
  const closing = outcome(s.close('discard')); // 关闭 →“要保存吗？”→“不保存”
  await sleep(10);
  write.release(); // 磁盘满：保存没写成
  expect(await saving).toBe('ENOSPC');
  expect(await closing).toBe('ok');
  expect(s.isClosed).toBe(true);

  const again = await FileSession.open(t.file(), PW, t.env);
  expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容'); // 文件没有被改动
  expect(again.recoveryInfo).not.toBeNull(); // 但会提示恢复
  again.applyRecovery();
  expect(docToText(again.vault.getDoc(id))).toBe('按了保存、以为存上了的内容');
  await again.close('discard');
});

it('保存写到一半时关闭并选了“不保存”，那次保存写成了：文件里是保存的内容，没有多余的恢复提示', async () => {
  const { s, id } = await seed();
  s.vault.updateArticle(id, { doc: doc('按了保存的内容') }, t.clock.now + 1);
  s.noteMutation();
  await sleep(80);
  await s.idle();

  const write = holdNextFileWrite();
  const saving = outcome(s.save());
  await write.arrived;
  s.vault.updateArticle(id, { doc: doc('按了保存的内容，之后又写了不想要的') }, t.clock.now + 2); // 写盘期间继续写
  s.noteMutation();
  const closing = outcome(s.close('discard')); // “不保存”
  await sleep(10);
  write.release();
  expect(await saving).toBe('ok');
  expect(await closing).toBe('ok');

  const again = await FileSession.open(t.file(), PW, t.env);
  expect(docToText(again.vault.getDoc(id))).toBe('按了保存的内容');
  expect(again.recoveryInfo).toBeNull(); // 用户明确选了不保存：之后写的那些不留
  await again.close('discard');
});

it('之前失败过的保存（用户已经看到了报错）不妨碍之后的“不保存”关闭：恢复日志照常删除', async () => {
  const { s, id } = await seed();
  s.vault.updateArticle(id, { doc: doc('没存上的内容') }, t.clock.now + 1);
  s.noteMutation();
  await sleep(80);
  await s.idle();

  const write = holdNextFileWrite({ fail: true });
  const saving = outcome(s.save());
  await write.arrived;
  write.release();
  expect(await saving).toBe('ENOSPC'); // 用户看到了“保存没有成功”

  await s.close('discard'); // 然后才决定：不保存，关闭
  const again = await FileSession.open(t.file(), PW, t.env);
  expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
  expect(again.recoveryInfo).toBeNull();
  await again.close('discard');
});

it('保存写到一半，磁盘上的文件被换成了别处改过的一版（同步软件）：不盖掉它，照样先问；确认之后才覆盖', async () => {
  const { s, id } = await seed();
  const theirs = t.file('别处.jp');
  await copyFile(t.file(), theirs);
  const other = await FileSession.open(theirs, PW, t.env);
  other.vault.updateArticle(id, { doc: doc('别处改的内容') }, t.clock.now + 1);
  await other.save();
  await other.close('discard');
  const theirBytes = await readFile(theirs);

  s.vault.updateArticle(id, { doc: doc('这边改的内容') }, t.clock.now + 2);
  const write = holdNextFileWrite();
  const saving = outcome(s.save());
  await write.arrived; // 保存开头已经核对过：磁盘上还是我们那一版
  await rename(theirs, t.file());
  write.release();
  expect(await saving).toBe('EXTERNAL_CHANGE');
  expect(s.info().dirty).toBe(true);
  expect((await readFile(t.file())).equals(theirBytes)).toBe(true);
  expect((await readdir(t.dir)).filter((name) => name.endsWith('.tmp'))).toEqual([]);

  expect(await s.save({ force: true })).toBe(true);
  await s.close('discard');
  const again = await FileSession.open(t.file(), PW, t.env);
  expect(docToText(again.vault.getDoc(id))).toBe('这边改的内容');
  await again.close('discard');
});
