/**
 * FileSession：一个打开着的 .jp 文件 = 路径 + 密钥 + Vault（内存状态）+ 磁盘上的恢复日志与备份。
 *
 * 这里负责所有“落盘”的事情：
 *   - 打开 / 新建 / 保存 / 另存为 / 修改密码；
 *   - 崩溃恢复日志：有未保存改动时，稍作延迟就把“相对上次保存的全部改动”加密写到应用数据目录。
 *     程序崩溃、断电后再打开同一个文件，可以选择恢复；正常保存或选择“不保存”关闭后，日志即被删除；
 *   - 自动备份：每个自然日第一次覆盖保存前，把旧文件原样留一份。
 *
 * 放进来还没保存的图片，一张一个文件，放在恢复日志旁边（见 addImage）：每张在放进来时就用自己的密钥加密好了，
 * 保存时原样搬进 .jp 文件。密钥记在恢复日志里，所以崩溃之后，日志里提到的图片都找得回来。
 *
 * 恢复日志和备份属于“某个位置上的某个文件”：它们的名字由文件标识 **和路径** 一起决定。
 * 把文件拷贝一份（或者另存为）得到的是两个各自独立的文件，互不共用恢复日志和备份。
 *
 * 磁盘操作排成两条队，各自依次执行：一条管 .jp 文件（保存、改密码、关闭……），一条管恢复目录（写日志、放进来的图片）。
 * 分开是因为在 U 盘这样的慢盘上，保存一个大文件可能要几分钟：这期间打的字照样要及时记进恢复日志，图片也照样放得进来。
 * 前一条队里的事可以等后一条队，反过来不行。
 */

import { createHash, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { mkdir, readdir, readFile, realpath, rename, stat, statfs } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { MAX_IMAGE_BYTES, sniffImage, type ImageInfo, type ImageType } from '../shared/assets';
import { JournalPadError } from '../shared/errors';
import { t } from '../shared/i18n';
import { toLocalStamp } from '../shared/time';
import type { RecoveryInfo, SessionInfo } from '../shared/types';
import { ImageStore, type Layout } from './imageStore';
import {
  backupDaily,
  cleanOrphanImages,
  cleanStaleTemps,
  cleanStaleTempsIn,
  clearBackups,
  readHead,
  removeIfExists,
  replaceFile,
  writeFileAtomic,
} from './storage/atomic';
import { decodePayload, sealedLength, unpackJson, type ImageRecord } from './storage/codec';
import {
  DEFAULT_KDF,
  deriveKeys,
  FILE_HEADER_SIZE,
  keysEqual,
  newImageKey,
  newKeyMaterial,
  openFile,
  openImage,
  openJournal,
  sealFile,
  sealImage,
  sealJournal,
  zeroKeys,
  type KdfParams,
  type KeyMaterial,
  type Keys,
} from './storage/container';
import { cloneFile, OpenFile } from './storage/disk';
import { readHeader, readSealed, writeVersion } from './storage/jpFile';
import { refreshTimeZone } from './timeZone';
import { assetId, parseJournal, Vault, type BuiltPayload, type JournalData, type SaveContent } from './vault';

export const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 1024;

/** 文件头里盐的位置（见 storage/container.ts）。 */
const SALT_START = 16;
const SALT_END = 48;
/** 重新摆图片区要先多占一份地方：磁盘上至少还剩下这么多，才值得做，免得把磁盘挤满。 */
const ROOM_LEFT_BYTES = 1024 ** 3;

/**
 * 现在开着的文件（FileSession.owner → 开了几个）。它们的恢复日志、没保存的图片都有主：
 * 文件开着的时候被改了名、又从新位置打开一次，不能把它们当成崩溃留下的拿来恢复，更不能删。
 */
const openOwners = new Map<string, number>();

/** 写好了的新的一版：开着的文件，图片区怎么摆的，文件头。 */
interface Written {
  file: OpenFile;
  layout: Layout;
  head: Buffer;
}

/** 保存时有一张图片取不来，而文件别处都是好的：不能让它连累别的内容，不要它、再存一次（见 FileSession.writeFile）。 */
class UnreadableImage extends Error {
  constructor(readonly id: string) {
    super('unreadable image');
  }
}

export interface SessionEnv {
  /** 存放恢复日志的目录。 */
  recoveryDir: string;
  /** 存放自动备份的根目录（每个文件一个子目录）。 */
  backupRoot: string;
  appVersion: string;
  /** 新建文件、修改密码时使用的 KDF 参数（测试里会调低以加快速度）。 */
  kdf?: KdfParams;
  now?: () => number;
  /** 最后一次改动之后多久写恢复日志。 */
  journalDelayMs?: number;
  /** 持续改动时，最长多久必须写一次恢复日志。 */
  journalMaxWaitMs?: number;
  /** 恢复日志没写成之后，隔多久再试一次。 */
  journalRetryMs?: number;
  /** 后台任务（写日志、备份）出错时的回调；这些错误不应打断用户。 */
  onBackgroundError?: (where: string, err: unknown) => void;
}

export function assertPasswordOk(password: unknown): asserts password is string {
  if (typeof password !== 'string') throw new JournalPadError('WEAK_PASSWORD', t().errors.passwordInvalid);
  const len = [...password].length;
  if (len < MIN_PASSWORD_LENGTH) {
    throw new JournalPadError('WEAK_PASSWORD', t().errors.passwordTooShort(MIN_PASSWORD_LENGTH));
  }
  if (len > MAX_PASSWORD_LENGTH) throw new JournalPadError('WEAK_PASSWORD', t().errors.passwordTooLong);
}

/** 文件标识只含字母、数字、-、_，所以用冒号分隔不会有歧义。 */
function hashName(kind: string, ...parts: string[]): string {
  return createHash('sha256')
    .update(`journal-pad-${kind}:${parts.join(':')}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * 把路径规范成“真身”：解开符号链接，大小写也照磁盘上的（所以用系统自己的 realpath）。
 * 一是同一个文件无论从哪条路径进来，对应的恢复日志和备份都是同一份；
 * 二是保存时写的是链接指向的那个文件，而不是把链接本身换成一个普通文件。
 */
export function canonicalPath(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync.native(full);
  } catch {
    // 文件还不存在（新建、另存为）：至少把它所在的目录规范化。
    try {
      return join(realpathSync.native(dirname(full)), basename(full));
    } catch {
      return full;
    }
  }
}

/** 一份恢复日志属于哪个文件：它文件名的第一段（见 FileSession.owner）。 */
function ownerOf(journal: string): string {
  return basename(journal).slice(0, basename(journal).indexOf('.'));
}

export function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * 应用数据目录里的东西（自动备份、恢复日志）不能就地打开或覆盖：
 * 备份会被定期清理、改密码时会被清空，在里面直接编辑的文件随时可能被删掉。
 */
export function isInAppData(path: string, env: Pick<SessionEnv, 'backupRoot' | 'recoveryDir'>): boolean {
  return [env.backupRoot, env.recoveryDir].some((root) => isInside(canonicalPath(path), canonicalPath(root)));
}

function assertOutsideAppData(path: string, env: SessionEnv): void {
  if (isInAppData(path, env)) throw new JournalPadError('INVALID', t().errors.insideBackups);
}

/**
 * 保存前的最后一道保险：确认即将写入的正文块将来一定打得开、读得出。
 * 就照打开文件的办法当场解开、读一遍：解出来正好是要写的这份 payload；索引合法，这次新写的每一块正文都在索引说的地方，一字不差；
 * 每张图片的密钥、位置都写对了。（图片本身写进文件之后再核对，见 jpFile.ts 的 writeVersion。）
 */
function selfCheck(sealed: Buffer, km: KeyMaterial, built: BuiltPayload, images: readonly ImageRecord[], layout: Layout): void {
  try {
    const payload = openFile(sealed, km.keys);
    if (!payload.equals(Buffer.concat(built.parts))) throw new Error('ciphertext mismatch');
    const { index, blobArea } = decodePayload(payload, layout.imageBytes);
    if (index.articles.length !== built.articleCount) throw new Error('article count mismatch');
    for (const { ref: [at, length, codec], json } of built.fresh) {
      if (unpackJson(blobArea.subarray(at, at + length), codec) !== json) throw new Error('content mismatch');
    }
    const listed = new Map(index.assets.map((image) => [image.id, image]));
    if (listed.size !== images.length) throw new Error('image count mismatch');
    for (const { id, size, jpeg, key } of images) {
      const image = listed.get(id);
      if (!image || image.at !== layout.at.get(id) || image.size !== size || image.jpeg !== jpeg || image.key !== key) throw new Error('image mismatch');
    }
  } catch {
    throw new JournalPadError('INTERNAL', t().errors.selfCheckFailed);
  }
}

export class FileSession {
  path: string;
  readonly vault: Vault;

  private km: KeyMaterial;
  private readonly env: SessionEnv;
  /** 图片的字节都放在哪儿。有哪些图片、各用哪把密钥，记在 vault 里；两边认得的图片总是同样的那些。 */
  private readonly images: ImageStore;
  /** 我们上一次读到/写下的文件头，用来发现“文件被别的程序改过”。 */
  private diskHead: Buffer | null;
  private pendingRecovery: JournalData | null = null;
  /** 待处理的恢复数据用到的图片，在日志旁边的哪个文件里（id → 文件）：用户决定恢复时才认下它们。 */
  private pendingImages = new Map<string, string>();
  /**
   * 待处理的恢复数据如果是从“别的名字”下找回来的（文件被移动、改名过），这里记着那个旧日志文件。
   * 等我们自己的日志写好（或用户决定放弃）之后再删掉它。
   */
  private foreignJournal: string | null = null;
  private journalTimer: ReturnType<typeof setTimeout> | null = null;
  /** 从什么时候起有改动等着写进恢复日志；0：没有在等。 */
  private journalWaitingSince = 0;
  /** 磁盘上的恢复日志对应的 vault.mutationCount。 */
  private journaledAt: number;
  /** 最近一次做过自动备份的“位置|日期”。 */
  private lastBackupKey = '';
  /** 最近一次成功写盘涉及的文章 id（界面要据此刷新它们的“有改动”标记）。 */
  private savedIds: string[] = [];
  /** 没有成功的保存次数（“放弃修改”排在一次保存后面时，用它判断那次保存成没成）。 */
  private saveFailures = 0;
  /** 图片区重新摆过一次没成（见 writeFile）：这次打开期间不再试。 */
  private keepGaps = false;
  /** 两条队（见文件开头）。 */
  private tail: Promise<unknown> = Promise.resolve();
  private recoveryTail: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(path: string, vault: Vault, images: ImageStore, km: KeyMaterial, diskHead: Buffer | null, env: SessionEnv) {
    this.path = path;
    this.vault = vault;
    this.images = images;
    this.km = km;
    this.diskHead = diskHead;
    this.env = env;
    this.journaledAt = vault.mutationCount;
    this.countOwner(1);
  }

  /** 登记（注销）“这个文件正开着”。 */
  private countOwner(by: 1 | -1): void {
    openOwners.set(this.owner, (openOwners.get(this.owner) ?? 0) + by);
    if (openOwners.get(this.owner) === 0) openOwners.delete(this.owner);
  }

  /** 不再算开着：交出文件句柄，从“正开着”里除名。 */
  private async release(): Promise<void> {
    this.closed = true;
    zeroKeys(this.km.keys);
    this.countOwner(-1);
    await this.images.close();
  }

  // ---- 打开与新建 -----------------------------------------------------------

  static async create(path: string, password: string, env: SessionEnv): Promise<FileSession> {
    assertPasswordOk(password);
    const real = canonicalPath(path);
    assertOutsideAppData(real, env);
    const now = (env.now ?? Date.now)();
    const vault = Vault.createEmpty(now);
    const km = await newKeyMaterial(password, env.kdf ?? DEFAULT_KDF);
    const session = new FileSession(real, vault, new ImageStore(), km, null, env);
    try {
      await session.enqueue(() => session.writeVault(real, true));
    } catch (err) {
      await session.release();
      throw err;
    }
    return session;
  }

  static async open(path: string, password: string, env: SessionEnv): Promise<FileSession> {
    if (typeof password !== 'string') throw new JournalPadError('BAD_PASSWORD', t().errors.badPassword);
    const real = canonicalPath(path);
    assertOutsideAppData(real, env);

    let file: OpenFile;
    try {
      file = await OpenFile.open(real);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw new JournalPadError('FILE_MISSING', t().errors.fileMissing);
      throw err;
    }
    let session: FileSession;
    try {
      const header = await readHeader(file); // 不是日本文件的话，到这里就知道了
      const keys = await deriveKeys(password, header.salt, header.kdf);
      try {
        const sealed = await readSealed(file, header);
        const { index, blobArea } = decodePayload(openFile(sealed, keys), header.imageBytes);
        session = new FileSession(
          real,
          Vault.fromIndex(index, blobArea),
          new ImageStore(file, header.imageBytes, index.assets),
          { kdf: header.kdf, salt: header.salt, keys },
          Buffer.from(sealed.subarray(0, FILE_HEADER_SIZE)),
          env,
        );
      } catch (err) {
        zeroKeys(keys);
        throw err;
      }
    } catch (err) {
      await file.close();
      throw err;
    }
    await session.loadRecovery();
    // 上次如果在“写临时文件”的半路上崩溃，会留下没用的临时文件（文件旁边、恢复目录里各有可能）。
    void cleanStaleTemps(real);
    void cleanStaleTempsIn(env.recoveryDir);
    void cleanOrphanImages(env.recoveryDir, (owner) => openOwners.has(owner));
    return session;
  }

  // ---- 基本信息 -------------------------------------------------------------

  get isClosed(): boolean {
    return this.closed;
  }

  get name(): string {
    return basename(this.path, extname(this.path));
  }

  /**
   * 恢复日志的文件名 = 哪个文件（标识 + 路径）· 哪把密钥（盐）。
   * 名字里带上盐，是为了修改密码时新旧两份日志可以短暂并存（见 changePassword）。
   * 两段都掺了文件标识（只存在于加密内容里），所以光看名字对不上是哪个文件的日志。
   */
  private journalPathFor(salt: Buffer): string {
    const key = hashName('journal-key', this.vault.fileId, salt.toString('hex')).slice(0, 8);
    return join(this.env.recoveryDir, `${this.owner}.${key}.jpj`);
  }

  /** 恢复日志、日志旁边的图片，文件名的第一段：属于哪个文件。 */
  private get owner(): string {
    return hashName('journal', this.vault.fileId, this.path);
  }

  get journalPath(): string {
    return this.journalPathFor(this.km.salt);
  }

  /**
   * 日志旁边的一张图片。文件名的第二段是由文件标识和图片 id 算出来的散列，所以光看名字看不出是哪张图。
   * 名字里没有盐：图片各有各的密钥，修改密码时不用动它们，新旧两份日志用的是同样的图片文件。
   */
  private imagePath(id: string, owner = this.owner): string {
    return join(this.env.recoveryDir, `${owner}.${hashName('journal-image', this.vault.fileId, id)}.jpa`);
  }

  /** 日志旁边现在有的图片文件（完整路径）。 */
  private async imagesBeside(owner = this.owner): Promise<Set<string>> {
    try {
      const names = (await readdir(this.env.recoveryDir)).filter((n) => n.startsWith(`${owner}.`) && n.endsWith('.jpa'));
      return new Set(names.map((n) => join(this.env.recoveryDir, n)));
    } catch {
      return new Set();
    }
  }

  /** 删掉一份日志，连同它旁边的图片（keep 里的除外）。 */
  private async removeJournal(journal: string, keep: ReadonlySet<string> = new Set()): Promise<void> {
    await removeIfExists(journal);
    for (const path of await this.imagesBeside(ownerOf(journal))) if (!keep.has(path)) await removeIfExists(path);
  }

  /** 单独放在日志旁边、这次打开期间还可能要用的图片（哪怕正文里现在没有它们：撤销还可能把它们找回来）。 */
  private unsavedImages(): Set<string> {
    return new Set(this.images.beside().map(([, path]) => path));
  }

  private backupDirFor(path: string): string {
    return join(this.env.backupRoot, hashName('backup', this.vault.fileId, path));
  }

  get backupDir(): string {
    return this.backupDirFor(this.path);
  }

  info(): SessionInfo {
    return {
      path: this.path,
      name: this.name,
      dirty: this.vault.isDirty,
      fileCreatedAt: this.vault.createdAt,
      savedAt: this.vault.savedAt,
      saveCount: this.vault.saveCount,
    };
  }

  private now(): number {
    return (this.env.now ?? Date.now)();
  }

  private background(where: string): (err: unknown) => void {
    return (err) => this.env.onBackgroundError?.(where, err);
  }

  private assertOpen(): void {
    if (this.closed) throw new JournalPadError('NO_SESSION', t().errors.fileClosed);
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.tail.then(fn, fn);
    this.tail = run.catch(() => undefined);
    return run;
  }

  /** 恢复目录的那条队。这里面的事不能再去等 enqueue 的那条。 */
  private enqueueRecovery<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.recoveryTail.then(fn, fn);
    this.recoveryTail = run.catch(() => undefined);
    return run;
  }

  /** 等待所有排队中的磁盘操作结束。 */
  async idle(): Promise<void> {
    await this.tail;
    await this.recoveryTail;
  }

  /**
   * 到现在为止有多少次保存（含另存为）没有成功。
   * 关闭流程在等一次进行中的保存时，用它判断那次保存成没成（见 windows.ts 的 confirmCloseSession）。
   */
  get failedSaves(): number {
    return this.saveFailures;
  }

  // ---- 保存 ----------------------------------------------------------------

  /**
   * 保存到原路径。返回是否真的写了文件。
   *
   * 如果磁盘上的文件在我们上次读写之后被别的程序动过（或不见了），会抛错；用户确认后可以用 force 强行覆盖。
   * 没有改动时也会做这项检查——否则文件被误删之后按保存，会悄无声息地什么都不做。
   */
  save(opts: { force?: boolean } = {}): Promise<boolean> {
    return this.enqueue(async () => {
      try {
        this.assertOpen();
        this.assertNoPendingRecovery();
        if (this.vault.isDirty) {
          await this.writeVault(this.path, opts.force === true);
          return true;
        }
        if (opts.force) await this.rewriteSaved();
        else await this.assertDiskUnchanged();
        // 顺手把可能残留的恢复日志清掉。
        await this.enqueueRecovery(() => this.syncJournal(true));
        return opts.force === true;
      } catch (err) {
        this.saveFailures++;
        throw err;
      }
    });
  }

  /** 另存为：把当前内容（含未保存的改动）写到新路径，之后这个会话就改用新路径。 */
  saveAs(newPath: string): Promise<void> {
    return this.enqueue(async () => {
      try {
        this.assertOpen();
        this.assertNoPendingRecovery();
        const target = canonicalPath(newPath);
        assertOutsideAppData(target, this.env);
        const oldJournal = this.journalPath;
        await this.writeVault(target, true);
        // 改动已经存进新文件了：旧位置名下的恢复日志不再有意义（旧文件保持它上次保存的样子）。
        if (this.journalPath !== oldJournal) await this.enqueueRecovery(() => this.leaveJournal(oldJournal)).catch(this.background('journal'));
      } catch (err) {
        this.saveFailures++;
        throw err;
      }
    });
  }

  /**
   * 放弃所有未保存的修改，回到上次保存的样子。
   *
   * 和保存一样排队执行：保存写到一半时来了“放弃修改”，就等这次保存完成之后再放弃——
   * “上次保存的样子”指的是它完成之后的样子。不排队的话，文件里是新内容、内存里却回到了旧内容，
   * 还被标成“有未保存的修改”；用户顺手再按一次保存，刚存进去的内容就被旧内容盖掉了。
   *
   * 排在前面的那次保存如果没有成功，就什么都不放弃（抛错）：用户按下“放弃修改”时以为那些内容
   * 正在存进文件；保存没成，再放弃就把它们一起丢了。
   */
  revert(): Promise<void> {
    const failuresBefore = this.saveFailures;
    return this.enqueue(async () => {
      this.assertOpen();
      if (this.saveFailures !== failuresBefore) {
        throw new JournalPadError('IO', t().errors.lastSaveFailed);
      }
      this.vault.revert();
      // 没保存过的图片，已经没有什么能把它们找回来了。
      for (const [id] of this.images.beside()) this.forgetImage(id);
      // 恢复日志当场跟上（此刻没有未保存的修改了，也就是把它删掉），不等定时器：
      // 否则这之后一两秒内程序崩溃，下次打开会提示“恢复”那些刚刚放弃的修改。
      this.cancelFlush();
      await this.enqueueRecovery(() => this.syncJournal(true)).catch((err: unknown) => {
        this.background('journal')(err);
        this.noteMutation(); // 这次没删成：稍后再试
      });
    });
  }

  private assertNoPendingRecovery(): void {
    if (this.pendingRecovery) throw new JournalPadError('INVALID', t().errors.decideRecoveryFirst);
  }

  private async assertDiskUnchanged(): Promise<void> {
    if (this.diskHead === null) return;
    const head = await readHead(this.path, FILE_HEADER_SIZE);
    if (head === null) {
      throw new JournalPadError('FILE_MISSING', t().errors.fileMoved);
    }
    if (!head.equals(this.diskHead)) {
      throw new JournalPadError('EXTERNAL_CHANGE', t().errors.externalChange);
    }
  }

  /** force：不管磁盘上的文件现在是什么样（用户决定了“仍然保存”，或者是写到新的位置），图片读不了的也不等了，能救多少救多少。 */
  private async writeVault(target: string, force: boolean): Promise<void> {
    if (!force) await this.assertDiskUnchanged();
    const now = this.now();
    await this.backupBeforeOverwrite(target, now);
    const prepared = await this.writeFile(target, this.km, (without) => this.vault.prepareSave(now, this.env.appVersion, without), force);
    prepared.commit();
    this.images.retain((id) => this.vault.hasImage(id));
    this.savedIds = [...new Set([...this.savedIds, ...prepared.touched])];
    if (target !== this.path) {
      this.countOwner(-1);
      this.path = target;
      this.countOwner(1);
    }
    await this.enqueueRecovery(() => this.syncJournal(true)).catch(this.background('journal'));
  }

  /**
   * 把一版内容写成 target（原子替换），返回写进去的是哪一版。snapshot 拍下要写的内容，其中 without 里的图片当作没有。
   *
   * 文字和索引每次整块重写；图片早就各自加密好了，不必重来：新文件先从现在这一版克隆出来，原有的图片原地不动，
   * 只在后面接上新放进来的。所以文件里已经有多少图片，都不影响保存要多久。
   * 克隆不了（磁盘不支持，或者磁盘上那个文件已经不是我们这一版），就把图片一张张搬进一个全新的文件。
   *
   * 图片区里的空地太多了，也趁保存重新搬一遍，把空地收回来。这一步要先多占一份地方，做不成（磁盘不够……）就算了，
   * 照平常那样保存：收不回空地，不能成为存不下去的理由。
   *
   * 找不到了的图片（见 ImageStore.missing）不写，存成之后再告诉用户，不能因为它们连文字都存不下去。
   * 没存成的话，什么都没有忘掉：硬盘也许还会插回来。
   */
  private async writeFile<T extends SaveContent>(target: string, km: KeyMaterial, snapshot: (without: ReadonlySet<string>) => T, force = false): Promise<T> {
    let content = snapshot(new Set());
    const listed = new Set(content.images.map((image) => image.id));
    const lost = await this.images.missing([...content.images, ...content.spare], force ? this.path : null);
    if (lost.size) content = snapshot(lost);
    let written = await this.tidyUp(target, km, content, force);
    while (!written) {
      try {
        written = await this.writeOnce(target, km, content, { fresh: false, force });
      } catch (err) {
        if (!(err instanceof UnreadableImage)) throw err;
        // 坏了一处，多半不止一处：一次都找出来，不要存一次、碰上一张、再从头来过。
        for (const id of [err.id, ...(await this.images.unloadable([...content.images, ...content.spare]))]) lost.add(id);
        content = snapshot(lost);
      }
    }
    written.file.renamed(target);
    this.images.adopt(written.file, written.layout);
    this.diskHead = written.head;
    for (const id of lost) this.forgetImage(id);
    if ([...lost].some((id) => listed.has(id))) this.background('image')(new Error('image bytes are gone'));
    return content;
  }

  /** 空地太多、磁盘也够用的话，趁这次保存把图片区重新摆一遍。没有做、没做成都返回 null。 */
  private async tidyUp(target: string, km: KeyMaterial, content: SaveContent, force: boolean): Promise<Written | null> {
    if (this.keepGaps || !this.images.isWasteful(content)) return null;
    try {
      const { bavail, bsize } = await statfs(dirname(target));
      if (bavail * bsize < this.images.bytesKept(content) + ROOM_LEFT_BYTES) return null;
      return await this.writeOnce(target, km, content, { fresh: true, force });
    } catch (err) {
      if (!force) await this.assertDiskUnchanged(); // 不是没做成，是文件被别的程序换掉了：照实说，不再写一遍
      this.keepGaps = true;
      this.background('tidy')(err);
      return null;
    }
  }

  /** writeFile 的一次尝试。fresh：图片都从头摆，一张也不留在原处。 */
  private async writeOnce(target: string, km: KeyMaterial, content: SaveContent, opts: { fresh: boolean; force: boolean }): Promise<Written> {
    const written: Partial<Written> = {};
    try {
      await replaceFile(target, async (tmp, mode) => {
        const cloned = await this.cloneCurrent(tmp); // 没有图片也克隆：访达里的创建日期、标签都还在
        const layout = this.images.arrange(content, cloned && !opts.fresh && this.images.bytesKept(content) > 0);
        const built = content.build(layout.at);
        const sealed = sealFile(built.parts, km, layout.imageBytes);
        selfCheck(sealed, km, built, content.images, layout);
        const moves = layout.moved.map((image) => ({
          image: { ...image, at: layout.at.get(image.id)! },
          load: () =>
            this.images.sealed(image).catch(async (err: unknown) => {
              if (!opts.fresh && (opts.force || (await this.images.onBadSpot(image.id)))) throw new UnreadableImage(image.id);
              throw err;
            }),
        }));
        written.file = await writeVersion(tmp, { sealed, moves, cloned, mode });
        written.layout = layout;
        written.head = Buffer.from(sealed.subarray(0, FILE_HEADER_SIZE));
        // 写的这一会儿（文件大、磁盘慢时可以很久），磁盘上的文件也许被别的程序换掉了：换上去之前再核对一次。
        if (!opts.force) await this.assertDiskUnchanged();
      });
    } catch (err) {
      await written.file?.close();
      throw err;
    }
    return written as Written;
  }

  /** 把现在这一版文件克隆成 tmp。磁盘上那个文件已经不是我们这一版（被删了、被别的程序换掉了）时，也算克隆不了。 */
  private async cloneCurrent(tmp: string): Promise<boolean> {
    if (!(await cloneFile(this.path, tmp))) return false;
    const head = await readHead(tmp, FILE_HEADER_SIZE);
    const size = this.images.fileSize; // null：里面没有还用得着的图片
    if (head?.equals(this.diskHead!) && (size === null || (await stat(tmp)).size === size)) return true;
    await removeIfExists(tmp);
    return false;
  }

  /** 取走“自上次取走以来，成功保存过的文章 id”。 */
  takeSavedIds(): string[] {
    const ids = this.savedIds;
    this.savedIds = [];
    return ids;
  }

  /** 把“上次保存的那一版”原样重写到原路径（文件被删、被换掉之后，用户选择了“仍然保存”）。 */
  private async rewriteSaved(): Promise<void> {
    await this.backupBeforeOverwrite(this.path, this.now());
    await this.writeFile(this.path, this.km, (without) => this.vault.savedContent(this.env.appVersion, without), true);
  }

  /** 覆盖 target 之前，把它现在的样子留一份（每个位置每天一份）。 */
  private async backupBeforeOverwrite(target: string, now: number): Promise<void> {
    refreshTimeZone();
    const day = toLocalStamp(now).slice(0, 10);
    const key = `${target}|${day}`;
    if (this.lastBackupKey === key) return;
    try {
      // target 还不存在（新建、文件被删）时无可备份，也算“今天处理过了”：
      // 接下来被覆盖的只会是我们自己刚写下的内容，不值得占一个备份名额。
      await backupDaily(target, this.backupDirFor(target), day);
      this.lastBackupKey = key;
    } catch (err) {
      // 备份失败不应该妨碍保存本身。
      this.env.onBackgroundError?.('backup', err);
    }
  }

  // ---- 图片 ----------------------------------------------------------------

  /**
   * 放进一张图片，返回它的 id 和格式。jpeg：HEIC 照片显示时用的那一份（见 app/images.ts），存在原图后面。
   * 字节完全一样的图片已经在了，就直接用那一份。
   *
   * 图片当场用它自己的密钥加密好，放在恢复日志旁边，内存里不留；保存时原样搬进文件。所以一次放进来多少都行。
   * 放进来本身不算改动：正文里用上它（界面插入图片节点，同步过来）才算；一直没用上的不会写进文件，关闭文件时清掉。
   */
  async addImage(bytes: Uint8Array, jpeg?: Uint8Array): Promise<ImageInfo> {
    const type = sniffImage(bytes);
    if (type === null || (type === 'image/heic') !== (jpeg !== undefined)) throw new JournalPadError('INVALID', t().errors.imageUnsupported);
    if (bytes.length > MAX_IMAGE_BYTES) throw new JournalPadError('INVALID', t().errors.imageTooLarge(MAX_IMAGE_BYTES));
    const id = assetId(bytes);
    // 文件里已经有这一张，却坏了：忘掉坏的，换成新放进来的这一份。
    if (this.vault.hasImage(id) && !(await this.images.canRead(this.vault.getImage(id)))) await this.enqueue(async () => this.forgetImage(id));
    return this.enqueueRecovery(async () => {
      this.assertOpen();
      if (!this.vault.hasImage(id)) {
        const key = newImageKey();
        const parts = (jpeg ? [bytes, jpeg] : [bytes]).map((p) => Buffer.from(p.buffer, p.byteOffset, p.byteLength));
        const sealed = sealImage(parts, key);
        if (!openImage(sealed, key).equals(Buffer.concat(parts))) throw new JournalPadError('INTERNAL', t().errors.selfCheckFailed);
        const path = this.imagePath(id);
        await mkdir(this.env.recoveryDir, { recursive: true, mode: 0o700 });
        await writeFileAtomic(path, sealed);
        this.images.putBeside(id, path);
        this.vault.addImage({ id, type, size: bytes.length, ...(jpeg ? { jpeg: jpeg.length } : {}), key: key.toString('base64url') });
      }
      return { id, type };
    });
  }

  /** 取一张图片。original：要原图（“图片另存为”）；否则是能显示的那一份，HEIC 照片给的是存在它后面的 JPEG。 */
  async readImage(id: string, original = false): Promise<{ type: ImageType; bytes: Uint8Array }> {
    this.assertOpen();
    const image = this.vault.getImage(id);
    const found = await this.images.read(image);
    // 另拷一份交出去：找到的只是一大块内存里的一段，交给界面时会连同整块一起复制过去。
    if (found.jpeg && !original) return { type: 'image/jpeg', bytes: new Uint8Array(found.jpeg) };
    return { type: image.type, bytes: new Uint8Array(found.original) };
  }

  /** ids 里已经取不到了的图片：用过它的文章都永久删除了、存过盘了，或者它的字节找不到了。 */
  lostImages(ids: readonly string[]): string[] {
    this.assertOpen();
    return ids.filter((id) => !this.vault.hasImage(id) || !this.images.has(id));
  }

  private forgetImage(id: string): void {
    this.images.forget(id);
    this.vault.forgetImage(id);
  }

  // ---- 密码 -----------------------------------------------------------------

  /** 是不是这个文件的密码；不是就抛错。 */
  async checkPassword(password: string): Promise<void> {
    if (typeof password !== 'string') throw new JournalPadError('BAD_PASSWORD', t().errors.badPassword);
    const probe = await deriveKeys(password, this.km.salt, this.km.kdf);
    const matches = keysEqual(probe, this.km.keys);
    zeroKeys(probe);
    if (!matches) throw new JournalPadError('BAD_PASSWORD', t().errors.badPassword);
  }

  /**
   * 修改密码：验证旧密码 → 用新密码派生全新的密钥和盐 → 把“上次保存的那一版”的正文块重新加密写盘。
   * 图片各有各的密钥（记在正文块里），不必重新加密。尚未保存的改动不会被带进文件，仍然是“未保存”状态。
   *
   * 顺序很要紧：先用新密钥把恢复日志写好（名字里带着新盐，和旧日志并存），再换文件，最后删旧日志。
   * 这样无论在哪一步断电，磁盘上都有一份“和文件用同一把密钥”的恢复日志；
   * 新日志写不成（磁盘满……）就整个放弃，什么都不改。
   * 用旧密码加密的自动备份会被清除。返回是不是都清掉了：没清干净，密码也已经改成了，但旧密码还打得开剩下的那几份，得告诉用户。
   */
  changePassword(oldPassword: string, newPassword: string): Promise<boolean> {
    return this.enqueue(async () => {
      this.assertOpen();
      assertPasswordOk(newPassword);
      await this.checkPassword(oldPassword);
      await this.assertDiskUnchanged();

      const next = await newKeyMaterial(newPassword, this.env.kdf ?? DEFAULT_KDF);
      const oldJournal = this.journalPath;
      const newJournal = this.journalPathFor(next.salt);
      // 从写新日志到删旧日志，恢复目录的那条队一直占着：中间插进来的日志会用错密钥。
      await this.enqueueRecovery(async () => {
        const mark = this.vault.mutationCount;
        let wroteJournal = false;
        try {
          const unsaved = this.pendingRecovery ?? (this.vault.isDirty ? this.vault.exportJournal(this.now()) : null);
          if (unsaved) {
            await this.writeJournalData(unsaved, next.keys, newJournal);
            wroteJournal = true;
          }
          await this.writeFile(this.path, next, (without) => this.vault.savedContent(this.env.appVersion, without));
        } catch (err) {
          if (wroteJournal) await removeIfExists(newJournal).catch(() => undefined);
          zeroKeys(next.keys);
          throw err;
        }

        const old = this.km;
        this.km = next;
        zeroKeys(old.keys);
        if (!this.pendingRecovery) this.journaledAt = mark;

        await removeIfExists(oldJournal).catch(this.background('journal'));
        await this.dropForeignJournal();
      });
      this.lastBackupKey = '';
      return clearBackups(this.backupDir);
    });
  }

  // ---- 崩溃恢复 -------------------------------------------------------------

  /** 读一份恢复日志；没有、解不开、不属于这个文件，都返回 null。文件在、却读不出来（没有权限、磁盘出错……）则抛错。 */
  private async readJournalFile(path: string): Promise<JournalData | null> {
    const sealed = await readFile(path).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err;
    });
    if (!sealed) return null;
    try {
      const data = parseJournal(JSON.parse(openJournal(sealed, this.km.keys).toString('utf8')));
      return data.fileId === this.vault.fileId ? data : null;
    } catch {
      return null;
    }
  }

  /**
   * 自己名下的日志在，却读不出来：不能当它没有，不然这次一写日志、一正常关闭，它就被盖掉、删掉了，可它也许只是一时读不出来。
   * 这个名字下的东西（日志和它旁边的图片）都改到一个谁也不用的名字下留着，改名用不着读它们：
   * 以后打开这个文件时读得出来了，findMovedJournal 就把它找回来。
   */
  private async setAside(): Promise<void> {
    const dir = this.env.recoveryDir;
    const owner = this.owner;
    const aside = randomBytes(16).toString('hex');
    for (const name of await readdir(dir)) {
      if (name.startsWith(`${owner}.`)) await rename(join(dir, name), join(dir, aside + name.slice(owner.length)));
    }
  }

  private async loadRecovery(): Promise<void> {
    const own = this.journalPath;
    let from = own;
    // 自己名下的日志如果解不开（已损坏）：当作没有，下次写日志或正常关闭时会被覆盖/清除。
    let data = await this.readJournalFile(own).catch(async (err: unknown) => {
      // 挪不开的话（多半整个文件夹都不让写），那它也盖不掉、删不掉。
      await this.setAside().catch(() => undefined);
      this.background('unread')(err);
      return null;
    });
    if (!data) {
      const moved = await this.findMovedJournal(own);
      if (moved) {
        data = moved.data;
        from = moved.path;
      }
    }
    if (!data) return;
    // 日志里的东西其实都已经在文件里了（保存成功之后、日志还没删干净就断电）：不必打扰用户。
    if (this.vault.journalIsNoop(data) || this.vault.isJournalSuperseded(data)) {
      await this.removeJournal(from).catch(() => undefined);
      return;
    }
    this.pendingRecovery = data;
    this.pendingImages = await this.findJournalImages(from, data);
    this.foreignJournal = from === own ? null : from;
  }

  /**
   * 一份日志用到的图片，在它旁边找得到的那些（id → 文件）。找不到的、大小不对的就算了：恢复出来显示成“图片缺失”。
   * 文件里已经有、而且好好的，不用旁边这一份；文件里的坏了，日志里这一份就是用户重新放进来的。
   */
  private async findJournalImages(journal: string, data: JournalData): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const image of data.assets ?? []) {
      if (this.vault.hasImage(image.id) && (await this.images.canRead(this.vault.getImage(image.id)))) continue;
      const path = this.imagePath(image.id, ownerOf(journal));
      try {
        if ((await stat(path)).size === sealedLength(image)) found.set(image.id, path);
      } catch {
        /* 这一张找不回来了 */
      }
    }
    return found;
  }

  /**
   * 文件在崩溃之后被移动或改名了：它的恢复日志还挂在旧路径的名下。这里把它找回来——
   * 在恢复目录里找“用我们的密钥解得开、属于同一个文件”的日志。
   * 如果日志记录的原路径上还放着同一把密钥的文件，说明那是另一份拷贝的日志，不是我们的，不碰它。
   * 原路径就是我们自己（只改了文件名的大小写；或者是 setAside 挪开的那份）的话，找到的日志里记的路径改成现在的写法。
   */
  private async findMovedJournal(own: string): Promise<{ path: string; data: JournalData } | null> {
    let names: string[];
    try {
      names = (await readdir(this.env.recoveryDir)).filter((n) => n.endsWith('.jpj'));
    } catch {
      return null;
    }
    for (const name of names) {
      const candidate = join(this.env.recoveryDir, name);
      if (candidate === own || openOwners.has(ownerOf(candidate))) continue;
      const data = await this.readJournalFile(candidate).catch(() => null);
      if (!data) continue;
      if (data.path === undefined || (await realpath(data.path).catch(() => null)) === this.path) return { path: candidate, data: { ...data, path: this.path } };
      const head = await readHead(data.path, FILE_HEADER_SIZE).catch(() => null);
      const sameKey = head !== null && head.length >= SALT_END && head.subarray(SALT_START, SALT_END).equals(this.km.salt);
      if (!sameKey) return { path: candidate, data };
    }
    return null;
  }

  /**
   * 打开文件后，如果发现上次异常退出留下了未保存的改动，这里不为 null。
   * elsewhere：那些改动是在别的位置上写的。多半是文件后来搬到了这里；但原件一时不在（硬盘没接上）、打开的是它的一份拷贝时，
   * 看上去也是这样，分不出来，所以把那个位置告诉用户，由他判断。
   */
  get recoveryInfo(): RecoveryInfo | null {
    const data = this.pendingRecovery;
    if (!data) return null;
    return { ...this.vault.describeJournal(data), ...(data.path !== this.path && { elsewhere: data.path }) };
  }

  /** 把恢复数据套用到当前状态（成为“未保存的改动”，是否保存仍由用户决定）。 */
  applyRecovery(): { applied: number; skipped: number } {
    this.assertOpen();
    const data = this.pendingRecovery;
    if (!data) throw new JournalPadError('NOT_FOUND', t().errors.nothingToRecover);
    for (const [id, path] of this.pendingImages) {
      this.forgetImage(id);
      this.images.putBeside(id, path);
    }
    const result = this.vault.applyJournal(data, this.now(), this.pendingImages);
    this.pendingRecovery = null;
    this.pendingImages = new Map();
    this.noteMutation();
    return result;
  }

  /** 放弃恢复数据。 */
  discardRecovery(): Promise<void> {
    return this.enqueueRecovery(async () => {
      this.pendingRecovery = null;
      this.pendingImages = new Map();
      this.journaledAt = this.vault.mutationCount;
      await this.removeJournal(this.journalPath);
      await this.dropForeignJournal();
    });
  }

  /** 每次修改 vault 之后调用：安排稍后把改动写进恢复日志。 */
  noteMutation(): void {
    if (this.closed || this.pendingRecovery) return;
    const now = Date.now();
    const delayMs = this.env.journalDelayMs ?? 800;
    const maxWaitMs = this.env.journalMaxWaitMs ?? 3000;
    this.journalWaitingSince ||= now;
    this.flushAfter(Math.max(0, Math.min(delayMs, this.journalWaitingSince + maxWaitMs - now)));
  }

  private flushAfter(ms: number): void {
    if (this.journalTimer !== null) clearTimeout(this.journalTimer);
    this.journalTimer = setTimeout(() => void this.flushJournal().catch(this.background('journal')), ms);
  }

  private cancelFlush(): void {
    if (this.journalTimer !== null) clearTimeout(this.journalTimer);
    this.journalTimer = null;
    this.journalWaitingSince = 0;
  }

  /**
   * 立刻把恢复日志写到最新（窗口失焦、即将退出等时机调用）。
   * 没写成（磁盘满了、一时没有权限……）就隔一阵自己再试，写那时最新的内容，直到写成、存了盘或者文件关了：
   * 不然要等到下一次改动才会再写，这期间崩溃，丢的就不止最后几秒。
   */
  flushJournal(): Promise<void> {
    this.cancelFlush();
    return this.enqueueRecovery(() => this.syncJournal(false)).catch((err: unknown) => {
      if (!this.closed && this.vault.isDirty && this.journalTimer === null) this.flushAfter(this.env.journalRetryMs ?? 15_000);
      throw err;
    });
  }

  /**
   * 写一份恢复日志：先保证它用到的图片都在旁边，再写日志本身，最后删掉旁边不再用得着的图片。
   * 这个顺序保证任何时候断电，磁盘上的日志用到的图片都在。
   */
  private async writeJournalData(data: JournalData, keys: Keys = this.km.keys, target = this.journalPath): Promise<void> {
    await mkdir(this.env.recoveryDir, { recursive: true, mode: 0o700 });
    const present = await this.imagesBeside();
    const wanted = new Set<string>();
    for (const image of data.assets ?? []) {
      const path = this.imagePath(image.id);
      wanted.add(path);
      if (!present.has(path)) await this.bringBeside(image, path);
    }
    const body: JournalData = { ...data, path: this.path };
    const sealed = sealJournal(Buffer.from(JSON.stringify(body), 'utf8'), keys);
    await writeFileAtomic(target, sealed, { verify: false });
    const unsaved = this.unsavedImages();
    for (const path of present) if (!wanted.has(path) && !unsaved.has(path)) await removeIfExists(path);
  }

  /**
   * 日志要用的一张图片不在旁边，拿一份过来。放进来的图片本来就在旁边，只有两种情况会走到这里：
   *   - 日志是从别的名字下找回来的（文件被移动、改名过），图片还在那个名字下；
   *   - 图片本来在 .jp 文件里，后来没有文章用着、保存之后索引里也没有它了，撤销又把它找了回来。
   */
  private async bringBeside(image: ImageRecord, path: string): Promise<void> {
    const pending = this.pendingImages.get(image.id);
    let sealed: Buffer;
    try {
      sealed = pending ? await readFile(pending) : await this.images.sealed(image);
    } catch {
      return; // 找不到它了：日志照写，恢复出来那张图显示成“图片缺失”
    }
    await writeFileAtomic(path, sealed, { verify: false });
    if (pending) this.pendingImages.set(image.id, path);
    else this.images.putBeside(image.id, path);
  }

  private async syncJournal(force: boolean): Promise<void> {
    if (this.closed || this.pendingRecovery) return;
    const mark = this.vault.mutationCount;
    if (!force && mark === this.journaledAt && !this.foreignJournal) return;
    if (this.vault.isDirty) await this.writeJournalData(this.vault.exportJournal(this.now()));
    else await this.removeJournal(this.journalPath, this.unsavedImages());
    this.journaledAt = mark;
    await this.dropForeignJournal();
  }

  /**
   * 文件换了位置（另存为；或者崩溃之后被移动过，日志是从旧名字下找回来的）：旧名字下的日志用不着了，删掉。
   * 还没保存过、撤销可能用得着的图片，先挪到现在的名字下——日志里不会提到它们，因为正文里此刻没有。
   */
  private async leaveJournal(old: string): Promise<void> {
    for (const [id, path] of this.images.beside()) {
      const here = this.imagePath(id);
      if (path === here) continue;
      await rename(path, here);
      this.images.putBeside(id, here);
    }
    await this.removeJournal(old);
  }

  /** 从别的名字下找回来的旧日志：内容已经转到我们自己的日志里（或者用户决定不要了），可以删了。 */
  private async dropForeignJournal(): Promise<void> {
    const foreign = this.foreignJournal;
    if (!foreign) return;
    this.foreignJournal = null;
    await this.leaveJournal(foreign).catch(this.background('journal'));
  }

  // ---- 关闭 ----------------------------------------------------------------

  /**
   * 关闭会话。
   *   - 'discard'：用户明确选择了不保存（或者本来就没有改动）——删除恢复日志；
   *   - 'keep'   ：非正常结束（程序要退出但用户还没做决定等）——把恢复日志写到最新并留着，下次打开时提示恢复。
   *
   * 和保存排同一条队。'discard' 排在一次保存后面、而那次保存没写成时，按 'keep' 处理：
   * 用户选“不保存”的时候以为那些内容正在存进文件；文件照样关，但恢复日志留着，不能让它们哪里都找不回来。
   */
  async close(mode: 'discard' | 'keep'): Promise<void> {
    if (this.closed) return;
    this.cancelFlush();
    const failuresBefore = this.saveFailures;
    await this.enqueue(async () => {
      if (this.closed) return;
      const keep = mode === 'keep' || this.saveFailures !== failuresBefore;
      await this.enqueueRecovery(async () => {
        try {
          if (this.pendingRecovery) {
            // 用户还没决定要不要恢复：原样留给下次。
          } else if (keep && this.vault.isDirty) {
            await this.syncJournal(false);
          } else {
            await this.dropForeignJournal();
            await this.removeJournal(this.journalPath);
          }
        } catch (err) {
          this.env.onBackgroundError?.('journal', err);
        } finally {
          await this.release();
        }
      });
    });
  }
}
