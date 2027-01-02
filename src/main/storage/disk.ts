/** 和磁盘打交道的两样基本功夫：一直开着一个文件、随时取出其中一段；给文件做一份“克隆”。 */

import { execFile } from 'node:child_process';
import { constants as FS } from 'node:fs';
import { access, chmod, copyFile, open, stat, statfs, unlink, type FileHandle } from 'node:fs/promises';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';

const run = promisify(execFile);

/** 靠开头这么多字节认出“还是不是原来那个文件”（.jp 文件的文件头，每次保存都不一样）。 */
const HEAD_SIZE = 80;

/**
 * 一直开着的一个文件（只读）。之后它被改名、删掉、被另一个文件换掉，从这里读到的仍是打开时的那一份。
 * 只有一种情况例外：别的程序直接往这一份里写（见 isIntact）。
 *
 * 外接硬盘拔掉又插回来（电脑睡眠之后也常这样），原来开着的就读不了了；文件还好好地在原处的话，重新打开接着用。
 * Windows 上开着的文件不能被替换（保存就写不下去了），所以那里不一直开着，每次要读时按路径现开。
 */
export class OpenFile {
  private handle: FileHandle | null = null;
  private closed = false;

  private constructor(
    private path: string,
    /** 打开时有多大。 */
    readonly size: number,
    private readonly head: Buffer,
  ) {}

  static async open(path: string): Promise<OpenFile> {
    const handle = await open(path, 'r');
    let file: OpenFile;
    try {
      file = new OpenFile(path, (await handle.stat()).size, await readUpTo(handle, 0, HEAD_SIZE));
    } catch (err) {
      await handle.close();
      throw err;
    }
    if (process.platform === 'win32') await handle.close();
    else file.handle = handle;
    return file;
  }

  /** 这个文件改了名（写好的临时文件换到了正式的位置上）。 */
  renamed(path: string): void {
    this.path = path;
  }

  private async use<T>(fn: (handle: FileHandle) => Promise<T>): Promise<T> {
    if (this.closed) throw new JournalPadError('NO_SESSION', t().errors.fileClosed);
    const { handle } = this;
    if (!handle) {
      const now = await open(this.path, 'r');
      try {
        return await fn(now);
      } finally {
        await now.close();
      }
    }
    try {
      return await fn(handle);
    } catch (err) {
      if (err instanceof JournalPadError || !(await this.reopen(handle))) throw err;
      return fn(this.handle!);
    }
  }

  /** 原来开着的 dead 读不了了：文件还在原处、还是原来那个的话，重新打开。返回成没成。 */
  private async reopen(dead: FileHandle): Promise<boolean> {
    if (this.handle !== dead) return this.handle !== null; // 同时在读的另一处已经重新打开了；或者正在关闭
    let handle: FileHandle;
    try {
      handle = await open(this.path, 'r');
    } catch {
      return false;
    }
    const same = await this.looksSame(handle).catch(() => false);
    // 核对的这一会儿，同时在读的另一处也许已经换上了它重新打开的，文件也许关了：那就不要这一个。
    if (this.handle !== dead || !same) {
      await handle.close();
      return this.handle !== null && this.handle !== dead;
    }
    this.handle = handle;
    await dead.close().catch(() => undefined);
    return true;
  }

  private async looksSame(handle: FileHandle): Promise<boolean> {
    return (await handle.stat()).size === this.size && (await readUpTo(handle, 0, HEAD_SIZE)).equals(this.head);
  }

  /** 大小和开头都还是打开时的样子（没有别的程序直接往里面写过东西）。 */
  isIntact(): Promise<boolean> {
    return this.use((handle) => this.looksSame(handle));
  }

  /** 从 pos 起读出 length 个字节；文件没有那么长就抛 CORRUPT。 */
  read(pos: number, length: number): Promise<Buffer> {
    return this.use(async (handle) => {
      const out = await readUpTo(handle, pos, length);
      if (out.length < length) throw new JournalPadError('CORRUPT', t().errors.fileTooShort);
      return out;
    });
  }

  /** 关掉（正在读的先读完）。不会出错：磁盘已经拔掉了的话，关不关得成都无所谓。 */
  async close(): Promise<void> {
    this.closed = true;
    const { handle } = this;
    this.handle = null;
    await handle?.close().catch(() => undefined);
  }
}

/** 从 pos 起读 length 个字节；到了文件末尾，有多少算多少。 */
async function readUpTo(handle: FileHandle, pos: number, length: number): Promise<Buffer> {
  const out = Buffer.allocUnsafe(length);
  let at = 0;
  while (at < length) {
    const { bytesRead } = await handle.read(out, at, length - at, pos + at);
    if (bytesRead === 0) break;
    at += bytesRead;
  }
  return out.subarray(0, at);
}

/** 从 pos 起把 data 整个写进去。 */
export async function writeAt(handle: FileHandle, data: Buffer, pos: number): Promise<void> {
  for (let at = 0; at < data.length; ) at += (await handle.write(data, at, data.length - at, pos + at)).bytesWritten;
}

/** 在不在 APFS 上（只在 macOS 上问）：系统盘一定是，和它同一种文件系统就是。 */
async function onApfs(path: string): Promise<boolean> {
  return (await statfs(path)).type === (await statfs('/')).type;
}

/**
 * 文件是不是在访达里被“锁定”了：这样的文件改不了、删不掉，也换不掉。
 * 只认 APFS 上的：别的文件系统（比如网络磁盘）说“不允许”，不一定是这个意思，不能因此就不让保存。
 */
export async function isLocked(path: string): Promise<boolean> {
  try {
    await access(path, FS.W_OK);
    return false;
  } catch (err) {
    return process.platform === 'darwin' && (err as NodeJS.ErrnoException).code === 'EPERM' && (await onApfs(path));
  }
}

/**
 * 给 from 做一份克隆 to：两份共用磁盘上的同一批数据，不花时间，也不多占地方；以后改动哪一份的哪一块，那一块才分开存。
 * 只有 APFS 这样的文件系统、在同一个卷里才做得到。做不到就返回 false，什么都不留下。
 * 克隆出来的只有本人可读写；其余的（访达里的标签、创建日期……）都和原来一样。
 *
 * Node 的 copyFile 在 macOS 上不会克隆，所以用系统自带的 cp -c。它遇到不支持克隆的文件系统会悄悄改成整份拷贝，
 * 因此先看清楚是不是 APFS。
 */
export async function cloneFile(from: string, to: string): Promise<boolean> {
  try {
    if (process.platform === 'darwin') {
      if (!(await onApfs(from)) || (await stat(from)).dev !== (await stat(dirname(to))).dev) return false;
      if (await isLocked(from)) return false; // “锁定”也会照搬过去，那样克隆出来的既写不了也删不掉
      await run('/bin/cp', ['-c', from, to]);
    } else {
      await copyFile(from, to, FS.COPYFILE_EXCL | FS.COPYFILE_FICLONE_FORCE);
    }
    await chmod(to, 0o600);
    await access(to, FS.W_OK); // 访问控制列表也照搬过来了，它可能不让写
    return true;
  } catch {
    await unlink(to).catch(() => undefined);
    return false;
  }
}
