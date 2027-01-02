/**
 * 图片存取的模型测试：对一个真正的文件随机地放图片、改正文、撤销、永久删除、保存（包括写到一半失败、文件被删掉或换掉、
 * 磁盘不支持克隆、写盘期间又来了别的操作）、修改密码、另存为、崩溃之后恢复（包括头一回打开时恢复日志读不出来）、过几天再存……每一步之后都核对：
 *   - 正文用到的每一张图片都取得出来，一字节不差；
 *   - 保存之后，另外打开磁盘上那个文件，文章和历史版本用到的图片都在，图片区里的空地不超过还要的四分之一；
 *   - 不留下临时文件，恢复目录里不留下没人要的图片；全部关掉之后，没有忘了关的文件。
 *
 * 环境变量：IMAGES_SEEDS（默认 6）、IMAGES_START、IMAGES_STEPS（默认 30）、IMAGES_ONLY（只跑这一个种子，并打印操作序列）。
 */

import { existsSync, readdirSync, rmSync } from 'node:fs';
import { chmod, copyFile, readdir, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { FileSession } from '../../src/main/fileSession';
import { sealedLength } from '../../src/main/storage/codec';
import { FILE_PAD_BLOCK, parseFileHeader } from '../../src/main/storage/container';
import { docAssets } from '../../src/shared/assets';
import type { DocJson } from '../../src/shared/types';
import { crash, makeTempEnv, para } from './helpers';

/** noClone：假装磁盘不支持克隆。fail：写 .jp 文件都失败（tidy：只有第一次），在写临时文件之前，还是写好之后、改名之前。 */
const disk = vi.hoisted(() => ({ noClone: false, fail: null as 'before' | 'after' | 'tidy' | null }));
vi.mock('../../src/main/storage/disk', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/disk')>();
  return { ...real, cloneFile: async (from: string, to: string) => !disk.noClone && real.cloneFile(from, to) };
});
vi.mock('../../src/main/storage/atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/atomic')>();
  return {
    ...real,
    replaceFile: (target: string, fill: Parameters<typeof real.replaceFile>[1]) =>
      real.replaceFile(target, async (tmp, mode) => {
        const fail = target.endsWith('.jp') ? disk.fail : null;
        if (fail === 'tidy') disk.fail = null;
        const full = (): Error => Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        if (fail === 'before') throw full();
        await fill(tmp, mode);
        if (fail) throw full();
      }),
  };
});

const { FileSession: Session } = await import('../../src/main/fileSession');

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 第 n 张图片：原图，以及显示用的 JPEG（每五张里有一张是 HEIC）。大小专挑 64 KiB 边界上的。 */
function picture(n: number): { bytes: Buffer; jpeg?: Buffer } {
  const fill = (size: number, head: Buffer, salt: number): Buffer => {
    const rnd = mulberry32(n * 31 + salt);
    const out = Buffer.alloc(size);
    for (let i = 0; i < size; i++) out[i] = rnd() * 256;
    head.copy(out);
    return out;
  };
  const size = [40, 4000, FILE_PAD_BLOCK - 36, FILE_PAD_BLOCK - 35, 130_000, 300_000][n % 6]!;
  if (n % 5 !== 0) return { bytes: fill(size, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 1) };
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic', 'latin1'), Buffer.alloc(4), Buffer.from('mif1heic', 'latin1')]);
  return { bytes: fill(size, heic, 1), jpeg: fill(1000 + n * 777, Buffer.from([0xff, 0xd8, 0xff]), 2) };
}

const docOf = (ids: readonly string[], text: string): DocJson => ({
  type: 'doc',
  content: [
    para(text),
    ...ids.map((src) => ({
      type: 'figure',
      attrs: { align: 'center', width: null },
      content: [{ type: 'image', attrs: { src, width: 8, height: 6 } }, { type: 'caption' }],
    })),
  ],
});

async function run(seed: number, steps: number): Promise<string[]> {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const problems: string[] = [];
  const trace: string[] = [];
  const problem = (m: string): void => void problems.push(`${m}（第 ${trace.length} 步：${trace.at(-1)}）`);
  const openFds = (): number => readdirSync('/dev/fd').length;
  const fds = openFds();
  // 忘了关的文件，也可能在数之前就被垃圾回收顺手关掉了：那时 Node 会发一条警告。
  const onWarning = (w: Error & { code?: string }): void => {
    if (w.code === 'DEP0137') problems.push('有文件忘了关，被垃圾回收关掉了');
  };
  process.on('warning', onWarning);

  const t = await makeTempEnv();
  t.env.journalDelayMs = 1e6; // 恢复日志只在测试要它写的时候写
  t.env.journalMaxWaitMs = 1e6;
  /** 收回空地没做成（故意让它失败的）：这次打开期间不再试，空地就一直留着。 */
  let gaps = false;
  /** 故意让恢复日志读不出来的那一回：要告诉用户一声。 */
  let unread = 0;
  t.env.onBackgroundError = (where, err) => {
    if (where === 'tidy') gaps = true;
    else if (where === 'unread') unread++;
    else problem(`后台出错（${where}）：${String(err)}`);
  };
  /** 核对磁盘上的文件时用的另一套目录：不碰正在用的恢复日志。 */
  const elsewhere = { ...t.env, recoveryDir: join(t.dir, 'check', 'recovery'), backupRoot: join(t.dir, 'check', 'backups') };

  let password = 'password-0';
  let path = t.file('0.jp');
  let n = 0;
  let s: FileSession = await Session.create(path, password, t.env);
  const cat = s.vault.addCategory('日记', t.clock.now).id;
  await s.save();
  /** 放进来过的图片：id → 第几张。 */
  const known = new Map<string, number>();
  /** 这次打开期间屏幕上出现过的正文（撤销能回到其中任何一个）。 */
  let past: DocJson[] = [];
  /** 每张图片被哪些文章用过（id → 文章 id）。用过它的文章全都永久删除了，它就跟着消失。 */
  let users = new Map<string, Set<string>>();
  const use = (article: string, doc: DocJson): void => {
    for (const id of docAssets(doc)) users.set(id, (users.get(id) ?? new Set()).add(article));
  };

  const check = async (from: FileSession, docs: Iterable<DocJson>, what: string): Promise<void> => {
    for (const id of new Set([...docs].flatMap(docAssets))) {
      const { bytes, jpeg } = picture(known.get(id)!);
      try {
        if (!Buffer.from((await from.readImage(id, true)).bytes).equals(bytes)) problem(`${what}：图片 ${known.get(id)} 的原图不对`);
        if (!Buffer.from((await from.readImage(id)).bytes).equals(jpeg ?? bytes)) problem(`${what}：图片 ${known.get(id)} 显示出来的不对`);
      } catch (err) {
        problem(`${what}：图片 ${known.get(id)} 取不出来（${String((err as Error).message)}）`);
      }
    }
  };
  const docsOf = (from: FileSession): DocJson[] =>
    [...from.vault.states()].flatMap((a) => [from.vault.getDoc(a.id), ...from.vault.getHistory(a.id).versions.map((v) => from.vault.getVersionDoc(a.id, v.t).doc)]);
  /** 重新打开、放弃修改之后：撤销历史都没有了，图片只有现在的文章和历史版本用着。 */
  const startOver = (): void => {
    past = [];
    users = new Map();
    for (const a of s.vault.states()) {
      use(a.id, s.vault.getDoc(a.id));
      for (const v of s.vault.getHistory(a.id).versions) use(a.id, s.vault.getVersionDoc(a.id, v.t).doc);
    }
  };
  const texts = (from: FileSession): string => JSON.stringify([...from.vault.states()].map((a) => [a.id, a.title, a.content.json]).sort());

  /** 磁盘上的文件，和这边“上次保存的样子”对得上，图片都在。 */
  const checkDisk = async (file = path, expected = texts(s), rewritten = true): Promise<void> => {
    const raw = await readFile(file);
    const other = await Session.open(file, password, elsewhere);
    if (texts(other) !== expected) problem('文件里的文章和内存里的不一样');
    await check(other, docsOf(other), '另外打开文件');
    // 文件里的图片：正文和历史版本用着的，加上没有谁用着、但这次打开期间还认得的（撤销可能把它们找回来）
    const beside = new Set((s as unknown as { images: { beside(): [string, string][] } }).images.beside().map(([id]) => id));
    const kept = new Set([...docsOf(other).flatMap(docAssets), ...[...known.keys()].filter((id) => s.vault.hasImage(id) && !beside.has(id))]);
    let live = 0;
    for (const id of kept) live += sealedLength(s.vault.getImage(id));
    const area = parseFileHeader(raw).imageBytes;
    if (raw.length % FILE_PAD_BLOCK !== 0) problem('文件长度不是 64 KiB 的整数倍');
    if (rewritten && !gaps && (area - live) * 4 > live) problem(`图片区里的空地太多了：一共 ${area}，还要的 ${live}`);
    await other.close('discard');
  };
  /** 恢复目录里的文件名都以“属于哪个文件”开头。 */
  const ownerNow = (): string => s.journalPath.split('/').pop()!.split('.')[0]!;
  const leftOf = (owner: string): string[] => (existsSync(t.env.recoveryDir) ? readdirSync(t.env.recoveryDir).filter((name) => name.startsWith(owner)) : []);

  const step = async (): Promise<void> => {
    const ids = [...s.vault.states()].map((a) => a.id);
    const r = rnd();
    disk.noClone = rnd() < 0.3;
    t.clock.now += 1000;
    if (r < 0.3) {
      // 放几张图片进来（可能是以前放过的），放进一篇文章；有时放进来却没用上
      const seeds = Array.from({ length: 1 + Math.floor(rnd() * 3) }, () => (rnd() < 0.2 && n > 0 ? Math.floor(rnd() * n) : n++));
      trace.push(`放进图片 ${seeds.join('、')}`);
      const added: string[] = [];
      for (const i of seeds) {
        const { bytes, jpeg } = picture(i);
        const { id } = await s.addImage(bytes, jpeg);
        known.set(id, i);
        added.push(id);
      }
      if (rnd() < 0.15) return;
      const target = ids.length && rnd() < 0.7 ? pick(ids) : null;
      const keep = target ? docAssets(s.vault.getDoc(target)).filter(() => rnd() < 0.8) : [];
      const doc = docOf([...keep, ...added], `第 ${trace.length} 步`);
      past.push(doc);
      if (target) s.vault.updateArticle(target, { doc }, t.clock.now);
      use(target ?? s.vault.createArticle({ categoryId: cat, doc }, t.clock.now).id, doc);
    } else if (r < 0.4) {
      if (!ids.length || !past.length) return;
      const doc = pick(past);
      trace.push(`撤销回到以前的正文（图片 ${docAssets(doc).map((id) => known.get(id)).join('、')}）`);
      const target = pick(ids);
      s.vault.updateArticle(target, { doc }, t.clock.now);
      use(target, doc);
    } else if (r < 0.5) {
      if (!ids.length) return;
      const gone = ids.filter(() => rnd() < 0.4);
      trace.push(`永久删除 ${gone.length} 篇`);
      s.vault.trash(gone, t.clock.now);
      s.vault.purgeTrashed(gone);
      // 只有它们用过的图片，保存之后就一起忘掉了：不能再撤销回到用着那些图片的正文
      for (const by of users.values()) for (const id of gone) by.delete(id);
      past = past.filter((doc) => docAssets(doc).every((id) => users.get(id)?.size));
    } else if (r < 0.75) {
      const how = rnd();
      if (how < 0.15 && s.vault.isDirty) {
        disk.fail = rnd() < 0.5 ? 'before' : 'after';
        trace.push(`保存失败（${disk.fail}）`);
        const before = await readFile(path);
        const result = await s.save().then(() => 'ok', (err: { code?: string }) => err.code);
        disk.fail = null;
        if (result !== 'ENOSPC') problem(`保存应该失败，结果是 ${result}`);
        if (!(await readFile(path)).equals(before)) problem('保存失败，文件却变了');
      } else if (how < 0.35) {
        const swapped = rnd() < 0.5;
        trace.push(swapped ? '文件被换成别的，仍然保存' : '文件被删掉，仍然保存');
        await unlink(path);
        if (swapped) {
          const other = await Session.create(join(t.dir, 'other.jp'), password, elsewhere);
          await other.close('discard');
          await rename(join(t.dir, 'other.jp'), path);
        }
        await s.save({ force: true });
        await checkDisk();
      } else if (how < 0.6 && ids.length) {
        // 写盘期间又放进来一张图片，写进一篇文章，恢复日志也跟着记：都不必等这次保存写完
        const i = n++;
        trace.push(`保存，写盘期间放进图片 ${i}`);
        const { bytes, jpeg } = picture(i);
        const during = async (): Promise<void> => {
          const { id } = await s.addImage(bytes, jpeg);
          known.set(id, i);
          const target = pick(ids);
          const doc = docOf([...docAssets(s.vault.getDoc(target)), id], `写盘期间，第 ${trace.length} 步`);
          past.push(doc);
          s.vault.updateArticle(target, { doc }, t.clock.now);
          use(target, doc);
          await s.flushJournal();
        };
        await Promise.all([s.save(), during()]);
        if (rnd() < 0.5) {
          await s.save();
          await checkDisk();
        }
      } else {
        const dirty = s.vault.isDirty; // 没有改动就不写文件，上次打开留下的空地也就还在
        const tidyFails = rnd() < 0.2;
        trace.push(`保存${tidyFails ? '（要是趁机收回空地，那一步失败）' : ''}`);
        if (tidyFails && !gaps) disk.fail = 'tidy';
        const result = await s.save().then(() => 'ok', (err: { code?: string }) => err.code);
        // 没有空地可收时，失败的就是保存本身：再存一次
        if (disk.fail === null && result !== 'ok') await s.save();
        disk.fail = null;
        await checkDisk(path, texts(s), dirty);
      }
    } else if (r < 0.8) {
      trace.push('修改密码');
      const next = `password-${trace.length}`;
      await s.changePassword(password, next);
      password = next;
    } else if (r < 0.84) {
      path = t.file(`${trace.length}.jp`);
      trace.push('另存为');
      const owner = ownerNow();
      await s.saveAs(path);
      await checkDisk();
      if (leftOf(owner).length) problem('另存为之后，旧名字下的恢复数据没有清掉');
    } else if (r < 0.92) {
      const move = rnd() < 0.3;
      const giveUp = rnd() < 0.2;
      const blind = rnd() < 0.3 && s.vault.isDirty && process.getuid?.() !== 0;
      trace.push(`崩溃${move ? '，文件被移动' : ''}${blind ? '，头一回打开时恢复日志读不出来' : ''}，重新打开${giveUp ? '，放弃恢复' : ''}`);
      await s.flushJournal();
      const owner = ownerNow();
      const journal = s.journalPath;
      const before = texts(s);
      const dirty = s.vault.isDirty;
      await crash(s);
      if (move) {
        const to = t.file(`${trace.length}.jp`);
        await rename(path, to);
        path = to;
      }
      const had = new Set(leftOf(''));
      if (blind) {
        // 日志一时读不出来：这一回没有东西可恢复，放一张图、照常关掉，都不碰它和它旁边的图片；读得出来之后再打开，和没出过这回事一样
        await chmod(journal, 0);
        unread = 0;
        const first = await Session.open(path, password, t.env);
        if (first.recoveryInfo) problem('日志读不出来，却有东西可恢复');
        if (unread !== (move ? 0 : 1)) problem(`日志读不出来，告诉了用户 ${unread} 次`);
        const { id } = await first.addImage(picture(n).bytes, picture(n).jpeg);
        known.set(id, n++);
        first.vault.createArticle({ categoryId: cat, doc: docOf([id], '没看到恢复提示时写的') }, t.clock.now);
        await first.flushJournal();
        await first.close('discard');
        for (const name of readdirSync(t.env.recoveryDir)) await chmod(join(t.env.recoveryDir, name), 0o600);
      }
      s = await Session.open(path, password, t.env);
      gaps = false;
      let synced = true;
      if (!!s.recoveryInfo !== dirty) problem(`有没有东西可恢复：${!!s.recoveryInfo}，应为 ${dirty}`);
      if (s.recoveryInfo && giveUp) await s.discardRecovery();
      else if (s.recoveryInfo) {
        s.applyRecovery();
        if (texts(s) !== before) problem('恢复出来的文章和崩溃前不一样');
        synced = rnd() < 0.5;
        if (synced) await s.flushJournal();
      }
      startOver();
      if (move && dirty && synced && leftOf(owner).length) problem('文件移动之后，旧名字下的恢复数据没有清掉');
      if (blind && synced && leftOf('').some((name) => !had.has(name) && !name.startsWith(ownerNow()))) problem('读不出来时挪开的恢复数据，用过之后没有清掉');
    } else if (r < 0.95) {
      trace.push('放弃修改');
      await s.revert();
      startOver();
    } else {
      trace.push('过了几天');
      t.clock.now += (1 + Math.floor(rnd() * 40)) * 86_400_000;
    }
    await s.idle();
  };

  try {
    for (let i = 0; i < steps && !problems.length; i++) {
      await step();
      await check(s, [...docsOf(s), ...past], '这次打开期间');
      const left = (await readdir(t.dir)).filter((name) => name.endsWith('.tmp'));
      if (left.length) problem(`留下了临时文件 ${left.join('、')}`);
    }
    // 每天的备份也都打得开（用当时的密码；改过密码的已经清掉了）
    const backups = existsSync(s.backupDir) ? await readdir(s.backupDir) : [];
    for (const name of backups) {
      const copy = join(t.dir, `copy-${name}`);
      await copyFile(join(s.backupDir, name), copy);
      const other = await Session.open(copy, password, elsewhere);
      await check(other, docsOf(other), `备份 ${name}`);
      await other.close('discard');
      rmSync(copy);
    }
    await s.close('discard');
    if (leftOf(ownerNow()).length) problem(`关闭之后恢复目录里还有 ${leftOf(ownerNow()).length} 个文件`);
    await new Promise((r) => setTimeout(r, 5));
    if (openFds() > fds) problem(`有 ${openFds() - fds} 个文件忘了关`);
  } finally {
    process.off('warning', onWarning);
    await t.cleanup();
  }
  if (problems.length && process.env.IMAGES_ONLY) console.log(trace.map((x, i) => `${i + 1}. ${x}`).join('\n'));
  return problems.map((p) => `[种子 ${seed}] ${p}`);
}

const SEEDS = Number(process.env.IMAGES_SEEDS ?? 6);
const START = Number(process.env.IMAGES_START ?? 1);
const STEPS = Number(process.env.IMAGES_STEPS ?? 30);
const ONLY = process.env.IMAGES_ONLY ? Number(process.env.IMAGES_ONLY) : null;

it.skipIf(process.platform === 'win32')(
  `图片存取的模型测试：${ONLY ? `种子 ${ONLY}` : `种子 ${START}–${START + SEEDS - 1}`}，每个 ${STEPS} 步`,
  async () => {
    const failures: string[] = [];
    for (let seed = ONLY ?? START; seed < (ONLY ? ONLY + 1 : START + SEEDS) && failures.length < 12; seed++) {
      failures.push(...(await run(seed, STEPS)).slice(0, 3));
    }
    expect(failures).toEqual([]);
  },
  3_600_000,
);
