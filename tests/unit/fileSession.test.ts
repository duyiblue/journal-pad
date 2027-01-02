import { execFileSync } from 'node:child_process';
import { chmodSync, readdirSync } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, readdir, readFile, rename, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { tmpPathFor } from '../../src/main/storage/atomic';
import { FILE_PAD_BLOCK } from '../../src/main/storage/container';
import { JournalPadError } from '../../src/shared/errors';
import { docToText } from '../../src/shared/text';
import { crash, doc, makeTempEnv, type TempEnv } from './helpers';

const PW = 'correct-horse-battery';

async function codeOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof JournalPadError) return err.code;
    const code = (err as NodeJS.ErrnoException).code;
    if (code) return code;
    throw err;
  }
  return 'NO_ERROR';
}

async function listDir(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).sort();
  } catch {
    return [];
  }
}

let t: TempEnv;
beforeEach(async () => {
  t = await makeTempEnv();
});
afterEach(async () => {
  await t.cleanup();
});

/** 新建文件并写入一篇已保存的文章。 */
async function seed(): Promise<{ s: FileSession; id: string; cat: string }> {
  const s = await FileSession.create(t.file(), PW, t.env);
  const cat = s.vault.addCategory('日记', t.clock.now).id;
  const id = s.vault.createArticle({ categoryId: cat, title: '第一篇', doc: doc('已保存的内容') }, t.clock.now).id;
  s.noteMutation();
  await s.save();
  return { s, id, cat };
}

describe('FileSession：新建、打开、保存', () => {
  it('新建文件立即落盘，且磁盘上看不到任何明文', async () => {
    const { s } = await seed();
    const raw = await readFile(t.file());
    expect(raw.length % FILE_PAD_BLOCK).toBe(0);
    expect(raw.subarray(0, 6).toString()).toBe('JNLPAD');
    for (const secret of ['日记', '第一篇', '已保存的内容', 'paragraph', 'articles']) {
      expect(raw.includes(Buffer.from(secret))).toBe(false);
    }
    expect((await stat(t.file())).mode & 0o077).toBe(0); // 只有本人可读写
    await s.close('discard');
  });

  it('密码太短会被拒绝', async () => {
    expect(await codeOf(FileSession.create(t.file(), '12345', t.env))).toBe('WEAK_PASSWORD');
    expect(await codeOf(FileSession.create(t.file(), '', t.env))).toBe('WEAK_PASSWORD');
    expect(await listDir(t.dir)).toEqual([]);
  });

  it('用正确的密码重新打开，内容都在；错误的密码打不开', async () => {
    const { s, id } = await seed();
    await s.close('discard');

    expect(await codeOf(FileSession.open(t.file(), 'wrong-password', t.env))).toBe('BAD_PASSWORD');
    expect(await codeOf(FileSession.open(t.file(), PW + ' ', t.env))).toBe('BAD_PASSWORD');
    expect(await codeOf(FileSession.open(t.file('nope.jp'), PW, t.env))).toBe('FILE_MISSING');

    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(again.vault.getMeta(id).title).toBe('第一篇');
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    expect(again.info()).toMatchObject({ name: 'diary', dirty: false, saveCount: 2 });
    await again.close('discard');
  });

  it('打开的不是日本文件 / 文件损坏', async () => {
    await writeFile(t.file('notes.jp'), 'just a plain text file, long enough to look like something '.repeat(10));
    expect(await codeOf(FileSession.open(t.file('notes.jp'), PW, t.env))).toBe('NOT_JOURNAL_PAD');

    const { s } = await seed();
    await s.close('discard');
    const raw = await readFile(t.file());
    raw[raw.length - 100] = raw[raw.length - 100]! ^ 0xff;
    await writeFile(t.file('damaged.jp'), raw);
    expect(await codeOf(FileSession.open(t.file('damaged.jp'), PW, t.env))).toBe('CORRUPT');
    await writeFile(t.file('cut.jp'), raw.subarray(0, 1000));
    expect(await codeOf(FileSession.open(t.file('cut.jp'), PW, t.env))).toBe('CORRUPT');
  });

  it('不按保存就关闭：磁盘上的文件回到上一次保存的样子', async () => {
    const { s, id, cat } = await seed();
    const before = await readFile(t.file());
    s.vault.updateArticle(id, { title: '乱改的标题', doc: doc('一时冲动的大改') }, t.clock.now + 1000);
    s.vault.createArticle({ categoryId: cat, title: '不该存在的文章' }, t.clock.now + 2000);
    s.noteMutation();
    await s.flushJournal();
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);
    await s.close('discard'); // 用户在提示框里选了“不保存”

    expect((await readFile(t.file())).equals(before)).toBe(true);
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(again.vault.articleCount).toBe(1);
    expect(again.vault.getMeta(id).title).toBe('第一篇');
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    await again.close('discard');
  });

  it('没有改动时保存什么都不做', async () => {
    const { s } = await seed();
    const before = await readFile(t.file());
    expect(await s.save()).toBe(false);
    expect((await readFile(t.file())).equals(before)).toBe(true);
    await s.close('discard');
  });

  it('只新建了一篇空白文章：不算改动——保存不写盘，不留恢复日志，直接关掉也不提示', async () => {
    const { s, id, cat } = await seed();
    expect(s.takeSavedIds()).toEqual([id]); // seed 里的那次保存
    const before = await readFile(t.file());
    const draft = s.vault.createArticle({ categoryId: cat }, t.clock.now + 1).id;
    s.noteMutation();
    await s.flushJournal();
    expect(s.info().dirty).toBe(false);
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(await s.save()).toBe(false);
    expect(s.takeSavedIds()).toEqual([]);
    expect((await readFile(t.file())).equals(before)).toBe(true);
    expect(s.vault.hasArticle(draft)).toBe(true);

    await s.close('keep'); // 程序被迫退出：没有什么值得留下的
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(again.vault.articleCount).toBe(1);
    await again.close('discard');
  });

  it('写过字的新文章即使又被清空，也照样算改动、照样进恢复日志（它不再是可以悄悄清掉的草稿）', async () => {
    const { s, cat } = await seed();
    const draft = s.vault.createArticle({ categoryId: cat }, t.clock.now + 1).id;
    s.vault.updateArticle(draft, { doc: doc('写了一句') }, t.clock.now + 2);
    s.noteMutation();
    await s.flushJournal();
    expect(s.info().dirty).toBe(true);
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    s.vault.updateArticle(draft, { doc: doc('') }, t.clock.now + 3);
    s.noteMutation();
    await s.flushJournal();
    expect(s.info().dirty).toBe(true);
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);
    expect(s.vault.discardBlankDrafts([draft])).toEqual([]);

    await s.close('keep');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).not.toBeNull();
    await again.applyRecovery();
    expect(again.vault.hasArticle(draft)).toBe(true);
    await again.close('discard');
  });

  it('保存还在写盘时“放弃修改”：等这次保存完成再放弃——文件里和内存里都是刚保存的内容', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('后来写的重要内容') }, t.clock.now + 1);
    const saving = s.save();
    const reverting = s.revert(); // 保存已经排上了队，“放弃修改”紧跟着就来
    await Promise.all([saving, reverting]);
    expect(docToText(s.vault.getDoc(id))).toBe('后来写的重要内容');
    expect(s.info().dirty).toBe(false);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('后来写的重要内容');
    await again.close('discard');

    // 没有保存在进行时，放弃修改就是放弃修改
    const s2 = await FileSession.open(t.file(), PW, t.env);
    s2.vault.updateArticle(id, { doc: doc('不要了的修改') }, t.clock.now + 2);
    await s2.revert();
    expect(docToText(s2.vault.getDoc(id))).toBe('后来写的重要内容');
    expect(s2.info().dirty).toBe(false);
    await s2.close('discard');
  });

  it('“放弃修改”排在一次保存后面，而那次保存失败了：什么都不放弃（那些内容用户以为已经在保存了）', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id } = await seed();
    const before = await readFile(t.file());
    s.vault.updateArticle(id, { doc: doc('按了保存、以为存上了的内容') }, t.clock.now + 1);
    await chmod(t.dir, 0o500); // 目录只读 → 这次保存写不进去
    try {
      // 保存还没出结果，“放弃修改”就来了
      expect(await Promise.all([codeOf(s.save()), codeOf(s.revert())])).toEqual(['EACCES', 'IO']);
    } finally {
      await chmod(t.dir, 0o700);
    }
    expect((await readFile(t.file())).equals(before)).toBe(true);
    expect(docToText(s.vault.getDoc(id))).toBe('按了保存、以为存上了的内容'); // 内容还在
    expect(s.info().dirty).toBe(true);

    // 文件被别的程序动过、保存因此停下来等用户决定：同样不放弃
    await writeFile(t.file(), Buffer.concat([Buffer.from([before[0]! ^ 0xff]), before.subarray(1)]));
    expect(await Promise.all([codeOf(s.save()), codeOf(s.revert())])).toEqual(['EXTERNAL_CHANGE', 'IO']);
    expect(docToText(s.vault.getDoc(id))).toBe('按了保存、以为存上了的内容');
    expect(s.info().dirty).toBe(true);

    // 之前失败过的保存不妨碍之后的“放弃修改”
    await s.revert();
    expect(docToText(s.vault.getDoc(id))).toBe('已保存的内容');
    expect(s.info().dirty).toBe(false);
    await s.close('discard');
  });

  it('放弃修改之后马上崩溃再打开：不会提示恢复那些已经放弃的修改', async () => {
    // 恢复日志的延迟用真实应用的默认值（测试环境默认只有几毫秒，那样这个空当就测不到了）
    const env = { ...t.env, journalDelayMs: 800, journalMaxWaitMs: 3000 };
    const s = await FileSession.create(t.file(), PW, env);
    const cat = s.vault.addCategory('日记', t.clock.now).id;
    const id = s.vault.createArticle({ categoryId: cat, title: '第一篇', doc: doc('已保存的内容') }, t.clock.now).id;
    s.noteMutation();
    await s.save();

    s.vault.updateArticle(id, { doc: doc('后来不要了的修改') }, t.clock.now + 1);
    s.noteMutation();
    await new Promise((r) => setTimeout(r, 1000)); // 恢复日志已经把这次修改记下了
    await s.idle();
    expect((await listDir(env.recoveryDir)).length).toBe(1);

    await s.revert(); // 用户：放弃未保存的修改
    expect(s.info().dirty).toBe(false);
    expect(await listDir(env.recoveryDir)).toEqual([]); // 日志当场就删了，不等定时器

    // 这时程序崩溃（没有走 close）。重新打开这个文件：没有什么可恢复的
    const again = await FileSession.open(t.file(), PW, env);
    const offered = again.recoveryInfo;
    await again.close('keep');
    await s.close('discard');
    expect(offered).toBeNull();
  });

  it('保存之后能取到“这次保存涉及的文章”，保存排队期间才改的也算在内', async () => {
    const { s, id, cat } = await seed();
    s.takeSavedIds();
    const other = s.vault.createArticle({ categoryId: cat, title: '第二篇' }, t.clock.now + 1).id;
    const saving = s.save(); // 还没轮到它真正去拍快照
    s.vault.updateArticle(id, { doc: doc('排队期间改的') }, t.clock.now + 2);
    await saving;
    expect(s.takeSavedIds().sort()).toEqual([id, other].sort());
    expect(s.takeSavedIds()).toEqual([]); // 取走就没有了
    expect(s.vault.getMeta(id).dirty).toBe(false);
    await s.close('discard');
  });

  it('没有改动、但磁盘上的文件不见了或被换掉了：保存不会装作没事', async () => {
    const { s, id } = await seed();
    const mine = await readFile(t.file());

    await unlink(t.file()); // 被误删
    expect(await codeOf(s.save())).toBe('FILE_MISSING');
    expect(await s.save({ force: true })).toBe(true); // 用户选了“仍然保存”：按原样重新写出来
    const recreated = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(recreated.vault.getDoc(id))).toBe('已保存的内容');
    expect(recreated.info().saveCount).toBe(s.info().saveCount); // 不算一次新的保存
    // 另一个程序把文件换成了别的版本
    recreated.vault.updateArticle(id, { doc: doc('别的程序写的') }, t.clock.now + 1);
    await recreated.save();
    await recreated.close('discard');

    expect(await codeOf(s.save())).toBe('EXTERNAL_CHANGE');
    expect(s.info().dirty).toBe(false);
    expect(await s.save({ force: true })).toBe(true);
    expect((await readFile(t.file())).subarray(16, 48).equals(mine.subarray(16, 48))).toBe(true);
    await s.close('discard');
    const final = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(final.vault.getDoc(id))).toBe('已保存的内容'); // 这个窗口里的版本盖了回去
    await final.close('discard');
  });

  it('另存为：写到新路径并切换过去，原文件不动', async () => {
    const { s, id } = await seed();
    const original = await readFile(t.file());
    s.vault.updateArticle(id, { doc: doc('另存为之前的新内容') }, t.clock.now + 1);
    await s.saveAs(t.file('copy.jp'));
    expect(s.path).toBe(t.file('copy.jp'));
    expect(s.info().dirty).toBe(false);
    expect((await readFile(t.file())).equals(original)).toBe(true);
    await s.close('discard');
    const copy = await FileSession.open(t.file('copy.jp'), PW, t.env);
    expect(docToText(copy.vault.getDoc(id))).toBe('另存为之前的新内容');
    await copy.close('discard');
  });

  it('文件名长到系统允许的上限（255 个字符）：照样另存、保存、再打开', async () => {
    const { s, id } = await seed();
    const long = t.file(`${'a'.repeat(252)}.jp`);
    await s.saveAs(long);
    s.vault.updateArticle(id, { doc: doc('名字很长的文件里的内容') }, t.clock.now + 1);
    await s.save();
    await s.close('discard');
    const again = await FileSession.open(long, PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('名字很长的文件里的内容');
    await again.close('discard');
  });

  it('另存为之后：原文件名下的恢复日志被清掉，原文件不会再提示“恢复”', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('没保存就另存为了') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    await s.saveAs(t.file('copy.jp'));
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    // 之后的改动记在新文件名下
    s.vault.updateArticle(id, { doc: doc('另存为之后又改') }, t.clock.now + 2);
    s.noteMutation();
    await s.flushJournal();
    // —— 崩溃 ——
    const original = await FileSession.open(t.file(), PW, t.env);
    expect(original.recoveryInfo).toBeNull();
    expect(docToText(original.vault.getDoc(id))).toBe('已保存的内容');
    await original.close('discard');
    expect((await listDir(t.env.recoveryDir)).length).toBe(1); // 关掉原文件不会动别人的日志
    const copy = await FileSession.open(t.file('copy.jp'), PW, t.env);
    expect(copy.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    copy.applyRecovery();
    expect(docToText(copy.vault.getDoc(id))).toBe('另存为之后又改');
    await copy.close('discard');
  });

  it('通过符号链接打开：保存写的是真正的那个文件，链接还是链接', async () => {
    if (process.platform === 'win32') return;
    const { s, id } = await seed();
    await s.close('discard');
    await mkdir(`${t.dir}/shortcuts`);
    const link = `${t.dir}/shortcuts/我的日记.jp`;
    await symlink(t.file(), link);

    const viaLink = await FileSession.open(link, PW, t.env);
    expect(viaLink.path).toBe(t.file());
    viaLink.vault.updateArticle(id, { doc: doc('经由链接保存') }, t.clock.now + 1);
    await viaLink.save();
    await viaLink.close('discard');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    const direct = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(direct.vault.getDoc(id))).toBe('经由链接保存');
    await direct.close('discard');
  });

  it('文件被别的程序改过或不见了：保存会先拦下来，确认后才覆盖', async () => {
    const { s, id } = await seed();
    const other = await FileSession.open(t.file(), PW, t.env);
    other.vault.updateArticle(id, { doc: doc('另一个程序写入的内容') }, t.clock.now + 1);
    await other.save();
    await other.close('discard');

    s.vault.updateArticle(id, { doc: doc('这边的内容') }, t.clock.now + 2);
    expect(await codeOf(s.save())).toBe('EXTERNAL_CHANGE');
    expect(s.info().dirty).toBe(true);
    expect(await s.save({ force: true })).toBe(true);
    await s.close('discard');

    const check = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(check.vault.getDoc(id))).toBe('这边的内容');
    check.vault.updateArticle(id, { doc: doc('文件被删之后的内容') }, t.clock.now + 3);
    const { unlink } = await import('node:fs/promises');
    await unlink(t.file());
    expect(await codeOf(check.save())).toBe('FILE_MISSING');
    expect(await check.save({ force: true })).toBe(true);
    await check.close('discard');
    const last = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(last.vault.getDoc(id))).toBe('文件被删之后的内容');
    await last.close('discard');
  });

  it('写盘失败时：原文件完好，改动仍在内存里且仍是“未保存”', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id } = await seed();
    const before = await readFile(t.file());
    s.vault.updateArticle(id, { doc: doc('磁盘出问题时正在写的内容') }, t.clock.now + 1);
    await chmod(t.dir, 0o500); // 目录变成只读 → 无法创建临时文件
    try {
      expect(await codeOf(s.save())).toBe('EACCES');
    } finally {
      await chmod(t.dir, 0o700);
    }
    expect((await readFile(t.file())).equals(before)).toBe(true);
    expect(s.info().dirty).toBe(true);
    expect(s.info().saveCount).toBe(2);
    expect((await listDir(t.dir)).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    // 磁盘恢复正常后再保存，一切照常
    expect(await s.save()).toBe(true);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('磁盘出问题时正在写的内容');
    await again.close('discard');
  });
});

describe('FileSession：访达里的信息', () => {
  it('保存之后，创建日期、标签都还在，没有图片的文件也一样', async () => {
    if (process.platform !== 'darwin') return;
    const { s, id } = await seed();
    const { birthtimeMs } = await stat(t.file());
    const tags = (...args: string[]): string => execFileSync('/usr/bin/xattr', [args[0]!, 'com.apple.metadata:_kMDItemUserTags', ...args.slice(1), t.file()], { encoding: 'utf8' }).trim();
    tags('-w', '红色');
    s.vault.updateArticle(id, { title: '改过' }, t.clock.now + 1);
    await s.save();
    expect(tags('-p')).toBe('红色');
    expect((await stat(t.file())).birthtimeMs).toBe(birthtimeMs);
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.vault.getMeta(id).title).toBe('改过');
    await again.close('discard');
  });
});

describe('FileSession：残留临时文件', () => {
  it('打开文件时清掉上次崩溃留下的临时文件（文件旁边、恢复日志旁边），别的一概不碰', async () => {
    const { s } = await seed();
    const journal = s.journalPath;
    await s.close('discard');
    await mkdir(t.env.recoveryDir, { recursive: true });

    const stale = [tmpPathFor(t.file()), tmpPathFor(journal)];
    const recent = tmpPathFor(t.file()); // 刚写的：也许另一个窗口正在保存
    const unrelated = tmpPathFor(t.file('other.jp')); // 属于别的文件
    const longAgo = new Date(Date.now() - 3_600_000);
    for (const p of [...stale, unrelated]) {
      await writeFile(p, 'x');
      await utimes(p, longAgo, longAgo);
    }
    await writeFile(recent, 'x');

    const again = await FileSession.open(t.file(), PW, t.env);
    const names = async (): Promise<string[]> => [...(await listDir(t.dir)), ...(await listDir(t.env.recoveryDir))];
    await expect.poll(async () => (await names()).filter((n) => n.endsWith('.tmp'))).toEqual(
      [basename(recent), basename(unrelated)].sort(),
    );
    await again.close('discard');
  });
});

describe('FileSession：崩溃恢复', () => {
  it('改动会自动写入恢复日志；崩溃后重新打开可以恢复', async () => {
    const { s, id, cat } = await seed();
    s.vault.updateArticle(id, { doc: doc('已保存的内容', '崩溃前写下的重要段落') }, t.clock.now + 1000);
    const fresh = s.vault.createArticle({ categoryId: cat, title: '还没保存的新文章', doc: doc('新文章内容') }, t.clock.now + 2000);
    s.noteMutation();
    // 不手动 flush：等自动写入
    await new Promise((r) => setTimeout(r, 120));
    await s.idle();
    const journals = await listDir(t.env.recoveryDir);
    expect(journals.length).toBe(1);
    const rawJournal = await readFile(`${t.env.recoveryDir}/${journals[0]}`);
    expect(rawJournal.includes(Buffer.from('崩溃前'))).toBe(false); // 日志也是加密的
    expect(rawJournal.includes(Buffer.from('paragraph'))).toBe(false);
    // —— 进程在这里被杀掉：没有 close，没有保存 ——

    const again = await FileSession.open(t.file(), PW, t.env);
    const info = again.recoveryInfo;
    expect(info).not.toBeNull();
    expect(info).toMatchObject({ articleCount: 2, baseMatches: true });
    expect(info).not.toHaveProperty('elsewhere');
    // 用户做决定之前，内容还是磁盘上那一版
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    expect(again.vault.isDirty).toBe(false);

    expect(again.applyRecovery()).toEqual({ applied: 2, skipped: 0 });
    expect(again.recoveryInfo).toBeNull();
    expect(again.vault.isDirty).toBe(true);
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容\n崩溃前写下的重要段落');
    expect(again.vault.getMeta(fresh.id).title).toBe('还没保存的新文章');
    expect(again.vault.getMeta(fresh.id).isNew).toBe(true);

    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
    const final = await FileSession.open(t.file(), PW, t.env);
    expect(final.recoveryInfo).toBeNull();
    expect(docToText(final.vault.getDoc(id))).toBe('已保存的内容\n崩溃前写下的重要段落');
    expect(final.vault.articleCount).toBe(2);
    await final.close('discard');
  });

  it('选择放弃恢复：日志被删除，内容保持磁盘上的样子', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('不想要的改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();

    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).not.toBeNull();
    await again.discardRecovery();
    expect(again.recoveryInfo).toBeNull();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    await again.close('discard');
  });

  it('还没决定要不要恢复就关掉：恢复数据留到下次', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('待定的改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();

    const second = await FileSession.open(t.file(), PW, t.env);
    expect(second.recoveryInfo).not.toBeNull();
    expect(await codeOf(second.save())).toBe('INVALID'); // 没做决定前不允许保存
    second.noteMutation();
    await second.flushJournal(); // 也不会覆盖掉待恢复的数据
    await second.close('discard');
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    const third = await FileSession.open(t.file(), PW, t.env);
    expect(third.recoveryInfo).not.toBeNull();
    third.applyRecovery();
    expect(docToText(third.vault.getDoc(id))).toBe('待定的改动');
    await third.close('discard');
  });

  it("以 'keep' 方式关闭（程序被迫退出）：未保存的改动留在日志里", async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('来不及保存') }, t.clock.now + 1);
    s.noteMutation();
    await s.close('keep');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo?.articleCount).toBe(1);
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('来不及保存');
    await again.close('discard');
  });

  it('改回原样后日志自动消失；保存后日志也消失', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('临时改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);
    s.vault.updateArticle(id, { doc: doc('已保存的内容') }, t.clock.now + 2);
    s.noteMutation();
    await s.flushJournal();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);

    s.vault.updateArticle(id, { doc: doc('这次要保存') }, t.clock.now + 3);
    s.noteMutation();
    await s.flushJournal();
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);
    await s.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await s.close('discard');
  });

  it('恢复日志一时写不进去（磁盘满了、没有权限）：不等下一次改动，隔一阵自己再试，写进去的是那时最新的内容', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const failed: string[] = [];
    Object.assign(t.env, { journalRetryMs: 20, onBackgroundError: (where: string) => failed.push(where) });
    const { s, id } = await seed();
    s.vault.updateArticle(id, { title: '第一版' }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await chmod(t.env.recoveryDir, 0o500);
    s.vault.updateArticle(id, { title: '第二版' }, t.clock.now + 2);
    s.noteMutation();
    await expect.poll(() => failed, { timeout: 5000 }).toContain('journal');
    const written = async (): Promise<number> => (await stat(s.journalPath)).ino;
    const old = await written();
    await chmod(t.env.recoveryDir, 0o700); // 又写得进去了。这之后没有再改，也没有切走窗口
    await expect.poll(written, { timeout: 5000 }).not.toBe(old);
    await crash(s);
    const again = await FileSession.open(t.file(), PW, t.env);
    again.applyRecovery();
    expect(again.vault.getMeta(id).title).toBe('第二版');

    // 存了盘，只是旧日志一时删不掉：没有要写的了，不再一遍遍地试、一遍遍地报
    await again.flushJournal();
    await chmod(t.env.recoveryDir, 0o500);
    await again.save();
    await again.flushJournal().catch(() => undefined); // 窗口失焦
    failed.length = 0;
    await new Promise((done) => setTimeout(done, 200));
    expect(failed).toEqual([]);
    await chmod(t.env.recoveryDir, 0o700);
    await again.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  it('保存成功但日志没来得及删（断电）：下次打开不会多此一问', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('已经保存成功的内容') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const name = (await listDir(t.env.recoveryDir))[0]!;
    const stale = await readFile(`${t.env.recoveryDir}/${name}`);
    await s.save();
    await writeFile(`${t.env.recoveryDir}/${name}`, stale); // 把旧日志放回去，模拟“没删掉”

    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(docToText(again.vault.getDoc(id))).toBe('已经保存成功的内容');
    await again.close('discard');
  });

  it('保存之后残留的“落后的”旧日志（断电）：不会提示把更旧的文字恢复回来', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('写到一半') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const name = (await listDir(t.env.recoveryDir))[0]!;
    const lagging = await readFile(`${t.env.recoveryDir}/${name}`); // 日志只跟到“写到一半”
    s.vault.updateArticle(id, { doc: doc('写到一半', '后面这句日志里没有') }, t.clock.now + 2);
    await s.save();
    await writeFile(`${t.env.recoveryDir}/${name}`, lagging); // 模拟“删除日志”这一步没有落盘

    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    expect(docToText(again.vault.getDoc(id))).toBe('写到一半\n后面这句日志里没有');
    await again.close('discard');
  });

  it('同一个文件的两份拷贝各有各的恢复日志和备份，互不干扰', async () => {
    const { s: a, id } = await seed();
    await copyFile(t.file(), t.file('copy.jp')); // 在访达里复制了一份
    const b = await FileSession.open(t.file('copy.jp'), PW, t.env);
    expect(b.vault.fileId).toBe(a.vault.fileId);
    expect(b.journalPath).not.toBe(a.journalPath);
    expect(b.backupDir).not.toBe(a.backupDir);

    a.vault.updateArticle(id, { doc: doc('只在原件里的未保存内容') }, t.clock.now + 1);
    a.noteMutation();
    await a.flushJournal();
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    // 拷贝那边保存、改密码、关闭，都不碰原件的恢复日志
    b.vault.updateArticle(id, { doc: doc('拷贝里的内容') }, t.clock.now + 2);
    await b.save();
    await b.changePassword(PW, 'copy-has-its-own-password');
    await b.close('discard');
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    // —— 原件所在的程序崩溃 ——
    // 先打开的是拷贝：不会把原件的恢复数据拿来问
    const b2 = await FileSession.open(t.file('copy.jp'), 'copy-has-its-own-password', t.env);
    expect(b2.recoveryInfo).toBeNull();
    await b2.close('discard');
    await copyFile(t.file(), t.file('second-copy.jp')); // 和原件一模一样（同一把密钥）的另一份
    const c = await FileSession.open(t.file('second-copy.jp'), PW, t.env);
    expect(c.recoveryInfo).toBeNull();
    await c.close('discard');
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    const a2 = await FileSession.open(t.file(), PW, t.env);
    expect(a2.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    a2.applyRecovery();
    expect(docToText(a2.vault.getDoc(id))).toBe('只在原件里的未保存内容');
    await a2.close('discard');
  });

  it('崩溃之后文件被移动或改名：恢复数据跟着文件走', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('搬家之前没保存的内容') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const oldName = (await listDir(t.env.recoveryDir))[0]!;
    await crash(s); // 然后用户把文件挪了个地方
    await mkdir(`${t.dir}/moved`);
    const moved = `${t.dir}/moved/改了名字.jp`;
    await rename(t.file(), moved);

    const later = await FileSession.open(moved, PW, t.env);
    expect(later.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true, elsewhere: t.file() }); // 告诉用户当时是在哪儿写的
    // 还没做决定就关掉：原样留着
    await later.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([oldName]);

    const again = await FileSession.open(moved, PW, t.env);
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('搬家之前没保存的内容');
    await again.flushJournal();
    // 现在日志记在新位置名下，旧名字的那份已经清掉
    expect(await listDir(t.env.recoveryDir)).toEqual([basename(again.journalPath)]);
    expect(basename(again.journalPath)).not.toBe(oldName);
    await again.save();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await again.close('discard');
  });

  it('文件移动之后选择放弃恢复：旧名字下的日志也一并清掉', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('不要了') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await crash(s);
    await rename(t.file(), t.file('renamed.jp'));
    const later = await FileSession.open(t.file('renamed.jp'), PW, t.env);
    expect(later.recoveryInfo).not.toBeNull();
    await later.discardRecovery();
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
    await later.close('discard');
  });

  it('崩溃之后只改了文件名的大小写（diary.jp → Diary.jp）：还是同一个位置上的同一个文件，恢复数据照样找得到', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('改名之前没保存的内容') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await crash(s);
    await rename(t.file(), t.file('Diary.jp'));
    if (!(await stat(t.file()).catch(() => null))) return; // 区分大小写的磁盘上，这就是普通的改名

    const later = await FileSession.open(t.file('Diary.jp'), PW, t.env);
    expect(later.path).toBe(t.file('Diary.jp'));
    expect(later.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    expect(later.recoveryInfo).not.toHaveProperty('elsewhere');
    later.applyRecovery();
    expect(docToText(later.vault.getDoc(id))).toBe('改名之前没保存的内容');
    await later.close('discard');
  });

  it('恢复文件夹里别的文件的日志再多，挪了位置的文件也找得回自己的那份', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('搬家之前没保存的内容') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await crash(s);
    for (let i = 0; i < 80; i++) await writeFile(join(t.env.recoveryDir, `${String(i).padStart(32, '0')}.00000000.jpj`), 'x');
    await rename(t.file(), t.file('moved.jp'));
    const later = await FileSession.open(t.file('moved.jp'), PW, t.env);
    expect(later.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    await later.close('discard');
  });

  it('损坏的日志不会妨碍打开文件', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('x') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const name = (await listDir(t.env.recoveryDir))[0]!;
    await writeFile(`${t.env.recoveryDir}/${name}`, 'garbage');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toBeNull();
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    await again.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  /** 崩溃留下了一份恢复日志，可它读不出来（它所在的文件夹照常）。返回那篇文章和那份日志。 */
  async function crashedUnreadable(): Promise<{ id: string; journal: string }> {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('崩溃前没保存的内容') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await crash(s);
    await chmod(s.journalPath, 0);
    return { id, journal: s.journalPath };
  }

  it('恢复日志还在、只是一时读不出来（没有权限、磁盘出错）：不当它没有——这次怎么编辑、保存、关闭都不碰它，下次读得出来照样恢复', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { id } = await crashedUnreadable();
    const told: string[] = [];
    const blind = await FileSession.open(t.file(), PW, { ...t.env, onBackgroundError: (where) => told.push(where) });
    expect(blind.recoveryInfo).toBeNull();
    expect(told).toEqual(['unread']); // 告诉了用户
    blind.vault.updateArticle(id, { title: '这次接着写' }, t.clock.now + 2);
    blind.noteMutation();
    await blind.flushJournal(); // 自己的日志另写一份，不盖掉读不出来的那份
    expect((await listDir(t.env.recoveryDir)).length).toBe(2);
    await blind.save();
    await blind.close('discard');
    expect((await listDir(t.env.recoveryDir)).length).toBe(1);

    for (const name of await listDir(t.env.recoveryDir)) await chmod(join(t.env.recoveryDir, name), 0o600); // 又读得出来了
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(again.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: false });
    expect(again.recoveryInfo).not.toHaveProperty('elsewhere'); // 还是这个位置上的这个文件
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('崩溃前没保存的内容');
    await again.save();
    await again.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  it('读恢复日志只是碰巧失败了一次：当场再读就读出来了，这次打开就提示恢复', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { id } = await crashedUnreadable();
    const readable = (): void => readdirSync(t.env.recoveryDir).forEach((name) => chmodSync(join(t.env.recoveryDir, name), 0o600));
    const again = await FileSession.open(t.file(), PW, { ...t.env, onBackgroundError: readable }); // 头一次没读出来之后，马上又读得出来了
    expect(again.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('崩溃前没保存的内容');
    await again.close('discard');
    expect(await listDir(t.env.recoveryDir)).toEqual([]);
  });

  it('恢复日志读不出来、整个恢复文件夹又不让动（挪不开它）：文件照样打得开、存得下，日志原封不动', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { id, journal } = await crashedUnreadable();
    const names = await listDir(t.env.recoveryDir);
    await chmod(t.env.recoveryDir, 0o500);
    const told: string[] = [];
    try {
      const blind = await FileSession.open(t.file(), PW, { ...t.env, onBackgroundError: (where) => told.push(where) });
      expect(blind.recoveryInfo).toBeNull();
      blind.vault.updateArticle(id, { title: '这次接着写' }, t.clock.now + 2);
      expect(await codeOf(blind.flushJournal())).toBe('EACCES'); // 这期间自己的日志写不了，也删不了
      await blind.save();
      await blind.close('discard');
      expect(told).toEqual(['unread', 'journal', 'journal']); // 保存之后、关闭时各想清一次日志，都没清成
    } finally {
      await chmod(t.env.recoveryDir, 0o700);
    }
    expect(await listDir(t.env.recoveryDir)).toEqual(names);
    await chmod(journal, 0o600);
    const again = await FileSession.open(t.file(), PW, t.env);
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('崩溃前没保存的内容');
    await again.close('discard');
  });
});

describe('FileSession：修改密码', () => {
  const NEW_PW = 'a-brand-new-password';

  it('需要旧密码；改完之后旧密码失效、新密码可用', async () => {
    const { s, id } = await seed();
    expect(await codeOf(s.changePassword('not-the-password', NEW_PW))).toBe('BAD_PASSWORD');
    expect(await codeOf(s.changePassword(PW, '123'))).toBe('WEAK_PASSWORD');
    const before = await readFile(t.file());
    await s.changePassword(PW, NEW_PW);
    const after = await readFile(t.file());
    expect(after.subarray(16, 48).equals(before.subarray(16, 48))).toBe(false); // 盐换了
    await s.close('discard');

    expect(await codeOf(FileSession.open(t.file(), PW, t.env))).toBe('BAD_PASSWORD');
    const again = await FileSession.open(t.file(), NEW_PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    expect(again.info().saveCount).toBe(2); // 改密码不算一次“保存”
    // 可以继续改、继续存
    again.vault.updateArticle(id, { doc: doc('改密码之后写的') }, t.clock.now + 5);
    await again.save();
    await again.changePassword(NEW_PW, PW);
    await again.close('discard');
    const back = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(back.vault.getDoc(id))).toBe('改密码之后写的');
    await back.close('discard');
  });

  it('未保存的改动不会被带进文件，但仍留在内存和恢复日志里', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('尚未保存的改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    await s.changePassword(PW, NEW_PW);
    expect(s.info().dirty).toBe(true);
    // —— 此时崩溃 ——
    const again = await FileSession.open(t.file(), NEW_PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('已保存的内容');
    expect(again.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true }); // 日志已改用新密钥
    again.applyRecovery();
    expect(docToText(again.vault.getDoc(id))).toBe('尚未保存的改动');
    await again.close('discard');
  });

  it('恢复日志换不成新密钥（磁盘满、没权限……）：整个改密码作罢，什么都没变', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('尚未保存的改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const before = await readFile(t.file());
    const journals = await listDir(t.env.recoveryDir);

    await chmod(t.env.recoveryDir, 0o500); // 恢复目录写不进去
    try {
      expect(await codeOf(s.changePassword(PW, NEW_PW))).toBe('EACCES');
    } finally {
      await chmod(t.env.recoveryDir, 0o700);
    }
    expect((await readFile(t.file())).equals(before)).toBe(true); // 文件还是旧密码那一份
    expect(await listDir(t.env.recoveryDir)).toEqual(journals);
    // 这个会话照常工作：旧密码仍然是“当前密码”，还能保存
    expect(await codeOf(s.changePassword(NEW_PW, 'whatever-else'))).toBe('BAD_PASSWORD');
    await s.save();
    await s.close('discard');
    const again = await FileSession.open(t.file(), PW, t.env);
    expect(docToText(again.vault.getDoc(id))).toBe('尚未保存的改动');
    await again.close('discard');
  });

  it('改密码前后，磁盘上始终只有“和文件同一把密钥”的那份恢复日志在起作用', async () => {
    const { s, id } = await seed();
    s.vault.updateArticle(id, { doc: doc('尚未保存的改动') }, t.clock.now + 1);
    s.noteMutation();
    await s.flushJournal();
    const oldName = (await listDir(t.env.recoveryDir))[0]!;
    const oldJournal = await readFile(`${t.env.recoveryDir}/${oldName}`);
    const oldFile = await readFile(t.file());

    await s.changePassword(PW, NEW_PW);
    const newName = basename(s.journalPath);
    expect(newName).not.toBe(oldName); // 名字里带着盐：新旧两份可以并存
    expect(await listDir(t.env.recoveryDir)).toEqual([newName]);

    // 情形一：换文件之后、删旧日志之前断电——两份日志都在。新密码打开，用的是新的那份。
    await writeFile(`${t.env.recoveryDir}/${oldName}`, oldJournal);
    const afterSwap = await FileSession.open(t.file(), NEW_PW, t.env);
    expect(afterSwap.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    await afterSwap.close('discard');

    // 情形二：新日志写好了、文件还没换就断电——文件仍是旧密码，旧日志照样能用。
    await writeFile(t.file(), oldFile);
    const beforeSwap = await FileSession.open(t.file(), PW, t.env);
    expect(beforeSwap.recoveryInfo).toMatchObject({ articleCount: 1, baseMatches: true });
    beforeSwap.applyRecovery();
    expect(docToText(beforeSwap.vault.getDoc(id))).toBe('尚未保存的改动');
    await beforeSwap.close('discard');
  });

  it('用旧密码加密的自动备份会被清除', async () => {
    const { s, id } = await seed();
    t.clock.now += 86_400_000; // 第二天
    s.vault.updateArticle(id, { doc: doc('第二天的修改') }, t.clock.now);
    await s.save();
    expect((await listDir(s.backupDir)).length).toBeGreaterThan(0);
    expect(await s.changePassword(PW, NEW_PW)).toBe(true);
    expect(await listDir(s.backupDir)).toEqual([]);
    expect(await s.changePassword(NEW_PW, PW)).toBe(true); // 没有备份可清，也算清干净了
    await s.close('discard');
  });

  it('旧密码加密的自动备份删不掉（文件夹不让动）：密码照样改成，但要照实说没清干净——旧密码还打得开它们', async () => {
    if (process.platform === 'win32' || process.getuid?.() === 0) return;
    const { s, id } = await seed();
    t.clock.now += 86_400_000;
    s.vault.updateArticle(id, { doc: doc('第二天的修改') }, t.clock.now);
    await s.save();
    const [backup] = await listDir(s.backupDir);
    for (const mode of [0o500, 0o300]) {
      // 删不掉里面的文件；连里面有什么都看不了
      await chmod(s.backupDir, mode);
      try {
        expect(await s.changePassword(PW, NEW_PW)).toBe(false);
        expect(await s.changePassword(NEW_PW, PW)).toBe(false);
      } finally {
        await chmod(s.backupDir, 0o700);
      }
    }
    await copyFile(join(s.backupDir, backup!), t.file('from-backup.jp'));
    const old = await FileSession.open(t.file('from-backup.jp'), PW, t.env); // 那份备份确实还打得开
    expect(docToText(old.vault.getDoc(id))).toBe('已保存的内容');
    await old.close('discard');
    expect(await s.changePassword(PW, NEW_PW)).toBe(true); // 文件夹又能动了：再改一次密码就清掉
    expect(await listDir(s.backupDir)).toEqual([]);
    await s.close('discard');
  });
});

describe('FileSession：自动备份', () => {
  it('每天第一次覆盖保存前留一份旧文件，最多保留 7 份', async () => {
    const { s, id } = await seed();
    expect(await listDir(s.backupDir)).toEqual([]); // 新建当天：之前没有旧文件，无可备份

    for (let day = 1; day <= 9; day++) {
      t.clock.now += 86_400_000;
      const beforeSave = await readFile(t.file());
      s.vault.updateArticle(id, { doc: doc(`第 ${day} 天`) }, t.clock.now);
      await s.save();
      s.vault.updateArticle(id, { doc: doc(`第 ${day} 天，再改`) }, t.clock.now + 1);
      await s.save(); // 同一天的第二次保存不再备份
      const names = await listDir(s.backupDir);
      const newest = await readFile(`${s.backupDir}/${names[names.length - 1]}`);
      expect(newest.equals(beforeSave)).toBe(true);
    }
    const names = await listDir(s.backupDir);
    expect(names.length).toBe(7);
    expect(names.every((n) => /^\d{4}-\d{2}-\d{2}\.jp$/.test(n))).toBe(true);
    await s.close('discard');

    // 备份就是普通的日本文件：复制出来就能用密码打开
    await writeFile(t.file('restored.jp'), await readFile(`${s.backupDir}/${names[0]}`));
    const restored = await FileSession.open(t.file('restored.jp'), PW, t.env);
    expect(docToText(restored.vault.getDoc(id))).toBe('第 2 天，再改');
    await restored.close('discard');
  });

  it('备份文件夹里的文件不能就地打开，也不能把文件新建或另存到那里面', async () => {
    const { s, id } = await seed();
    t.clock.now += 86_400_000;
    s.vault.updateArticle(id, { doc: doc('第二天') }, t.clock.now);
    await s.save();
    const backup = `${s.backupDir}/${(await listDir(s.backupDir))[0]}`;
    const before = await readFile(backup);

    expect(await codeOf(FileSession.open(backup, PW, t.env))).toBe('INVALID');
    expect(await codeOf(FileSession.create(`${s.backupDir}/new.jp`, PW, t.env))).toBe('INVALID');
    expect(await codeOf(s.saveAs(`${t.env.backupRoot}/elsewhere.jp`))).toBe('INVALID');
    expect(await codeOf(s.saveAs(`${t.env.recoveryDir}/elsewhere.jp`))).toBe('INVALID');
    expect((await readFile(backup)).equals(before)).toBe(true);
    expect(s.path).toBe(t.file());
    await s.close('discard');
  });
});
