/**
 * 原子写文件：要么完整地换成新内容，要么保持旧内容不变，绝不会留下写了一半的文件。
 *
 * 步骤：写到同目录下的临时文件 → 刷盘 → 读回来核对 → 原子改名覆盖 → 刷目录。
 * 任何一步失败，原文件都原封不动。
 *
 * 一整块内容用 writeFileAtomic；.jp 文件的临时文件由 jpFile.ts 的 writeVersion 来写，外面套着同一个 replaceFile。
 */

import { randomBytes } from 'node:crypto';
import { constants as FS } from 'node:fs';
import { copyFile, mkdir, open, readdir, rename, stat, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { FILE_EXTENSION } from '../../shared/brand';
import { JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';
import { cloneFile, isLocked } from './disk';

const TMP_RE = /^\.(.+)\.[0-9a-f]{12}\.tmp$/;

function tmpPathFor(target: string): string {
  return join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.tmp`);
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  // Windows 上目标文件被杀毒软件、索引服务短暂占用时会失败，稍等再试。
  const delays = process.platform === 'win32' ? [0, 50, 150, 400, 1000] : [0];
  let lastErr: unknown;
  for (const delay of delays) {
    if (delay) await new Promise((r) => setTimeout(r, delay));
    try {
      await rename(from, to);
      return;
    } catch (err) {
      lastErr = err;
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') break;
    }
  }
  throw lastErr;
}

export interface AtomicWriteOptions {
  /** 新建文件时的权限（已有文件沿用原权限）。默认仅本人可读写。 */
  mode?: number;
  /** 写完后读回核对。默认开启。 */
  verify?: boolean;
  /** 是否强制刷盘。默认开启；对无关紧要的文件可以关掉。 */
  sync?: boolean;
}

/**
 * 换掉一个文件：fill 把新内容写进临时文件 tmp（刷盘、核对也由它做完），然后改名覆盖 target。
 * fill 抛了错、改名没成，target 都原封不动，临时文件也删掉。mode：新文件该用的权限（已有文件沿用原权限）。
 */
export async function replaceFile(
  target: string,
  fill: (tmp: string, mode: number) => Promise<void>,
  opts: Pick<AtomicWriteOptions, 'mode' | 'sync'> = {},
): Promise<void> {
  let mode = opts.mode ?? 0o600;
  try {
    mode = (await stat(target)).mode & 0o777;
  } catch {
    /* 目标还不存在 */
  }
  // 锁定了的文件换不掉：早点说，不必先写一遍（文件可能很大）。
  if (await isLocked(target)) throw Object.assign(new Error('locked'), { code: 'EPERM' });

  const tmp = tmpPathFor(target);
  try {
    await fill(tmp, mode);
    await renameWithRetry(tmp, target);
  } catch (err) {
    await unlink(tmp).catch(() => undefined);
    throw err;
  }

  if (opts.sync !== false && process.platform !== 'win32') {
    // 把“改名”这件事本身也刷到磁盘上。
    try {
      const dh = await open(dirname(target), 'r');
      try {
        await dh.sync();
      } finally {
        await dh.close();
      }
    } catch {
      /* 有些文件系统不支持对目录 fsync，忽略 */
    }
  }
}

export async function writeFileAtomic(target: string, data: Buffer, opts: AtomicWriteOptions = {}): Promise<void> {
  await replaceFile(
    target,
    async (tmp, mode) => {
      const handle = await open(tmp, 'wx', mode);
      try {
        await handle.writeFile(data);
        if (opts.sync !== false) await handle.sync();
      } finally {
        await handle.close();
      }
      if (opts.verify !== false && !(await sameContent(tmp, data))) throw new JournalPadError('IO', t().errors.verifyFailed);
    },
    opts,
  );
}

/** 磁盘上的 path 是不是正好就是 data。一块一块读回来比：大文件不必再占一份同样大的内存。 */
async function sameContent(path: string, data: Buffer): Promise<boolean> {
  const handle = await open(path, 'r');
  try {
    const chunk = Buffer.allocUnsafe(Math.max(1, Math.min(data.length, 8 * 1024 * 1024)));
    for (let pos = 0; ; ) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, pos);
      if (bytesRead === 0) return pos === data.length;
      if (!chunk.subarray(0, bytesRead).equals(data.subarray(pos, pos + bytesRead))) return false;
      pos += bytesRead;
    }
  } finally {
    await handle.close();
  }
}

/** 清理上次异常退出时残留的临时文件（只删属于同一个目标文件、且已经放了一阵子的）。 */
export async function cleanStaleTemps(target: string, olderThanMs = 10 * 60_000): Promise<void> {
  await cleanTemps(dirname(target), (name) => name === basename(target), olderThanMs);
}

/** 同上，但目录里谁的临时文件都算（恢复目录：日志和它旁边的图片，名字事先不知道）。 */
export async function cleanStaleTempsIn(dir: string, olderThanMs = 10 * 60_000): Promise<void> {
  await cleanTemps(dir, () => true, olderThanMs);
}

async function cleanTemps(dir: string, owner: (target: string) => boolean, olderThanMs: number): Promise<void> {
  try {
    const now = Date.now();
    for (const name of await readdir(dir)) {
      const m = TMP_RE.exec(name);
      if (!m || !owner(m[1]!)) continue;
      const p = join(dir, name);
      try {
        if (now - (await stat(p)).mtimeMs > olderThanMs) await unlink(p);
      } catch {
        /* 忽略 */
      }
    }
  } catch {
    /* 忽略 */
  }
}

/**
 * 清理恢复目录里没有日志认领的图片。图片文件要靠同名的日志才解得开（见 FileSession），日志没了，它就只是占地方：
 * 图片放进来还没写进日志就崩溃了，之后文件又被移走、不再打开，就会这样。
 * inUse：正开着的文件的图片不算（没有未保存的改动时没有日志，撤销过的图片却还可能重做）。只清放了一阵子的，以防万一。
 */
export async function cleanOrphanImages(dir: string, inUse: (owner: string) => boolean, olderThanMs = 7 * 86_400_000): Promise<void> {
  try {
    const names = await readdir(dir);
    const owner = (name: string): string => name.split('.')[0]!;
    const claimed = new Set(names.filter((n) => n.endsWith('.jpj')).map(owner));
    const now = Date.now();
    for (const name of names) {
      if (!name.endsWith('.jpa') || claimed.has(owner(name)) || inUse(owner(name))) continue;
      const path = join(dir, name);
      if (now - (await stat(path)).mtimeMs > olderThanMs) await unlink(path);
    }
  } catch {
    /* 忽略 */
  }
}

/** 读取文件开头的若干字节；文件不存在返回 null。 */
export async function readHead(path: string, length: number): Promise<Buffer | null> {
  let handle: Awaited<ReturnType<typeof open>>;
  try {
    handle = await open(path, 'r');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

export async function removeIfExists(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// 自动备份
// ---------------------------------------------------------------------------

const BACKUP_RE = new RegExp(`^\\d{4}-\\d{2}-\\d{2}\\.${FILE_EXTENSION}$`);

/** 备份最多留几份。 */
const BACKUPS_KEPT = 7;
/** 备份不能和原文件共用数据、每一份都要实打实地占地方时，一共最多占这么多（最近的一份总是留着）。 */
export const BACKUP_COPIES_BYTES = 10 * 1024 ** 3;

/**
 * 每个自然日第一次覆盖保存之前，把磁盘上现有的文件原样留一份在备份目录（文件本身是加密的，备份也就是加密的），
 * 只保留最近 BACKUPS_KEPT 份。
 *
 * 备份能克隆就克隆：和原文件共用磁盘上的同一批数据，图片再多也几乎不占地方。原文件在另一块磁盘上时只能整份拷贝，
 * 文件里图片很多的话七份会把磁盘占满，所以那时再按总大小（copiesBytes）少留几份。
 *
 * 返回这一天的备份现在是否存在（刚建的或早就有的）；source 不存在、无可备份时返回 false。
 */
export async function backupDaily(source: string, backupDir: string, day: string, copiesBytes = BACKUP_COPIES_BYTES): Promise<boolean> {
  if (!(await fileExists(source))) return false;
  await mkdir(backupDir, { recursive: true, mode: 0o700 });
  const target = join(backupDir, `${day}.${FILE_EXTENSION}`);
  let copied = false;
  if (!(await fileExists(target))) {
    const tmp = `${target}.${randomBytes(4).toString('hex')}.part`;
    try {
      copied = !(await cloneFile(source, tmp));
      if (copied) await copyFile(source, tmp, FS.COPYFILE_EXCL);
      await rename(tmp, target);
    } catch (err) {
      await unlink(tmp).catch(() => undefined);
      throw err;
    }
  }
  // 从最近的一份往回数。
  const names = (await readdir(backupDir)).filter((n) => BACKUP_RE.test(n)).sort().reverse();
  let total = 0;
  for (const [i, name] of names.entries()) {
    const path = join(backupDir, name);
    if (copied) total += (await stat(path)).size;
    if (i >= BACKUPS_KEPT || (i > 0 && total > copiesBytes)) await unlink(path).catch(() => undefined);
  }
  return true;
}

export async function clearBackups(backupDir: string): Promise<void> {
  try {
    for (const name of await readdir(backupDir)) {
      if (BACKUP_RE.test(name) || name.endsWith('.part')) await unlink(join(backupDir, name)).catch(() => undefined);
    }
  } catch {
    /* 目录不存在 */
  }
}
