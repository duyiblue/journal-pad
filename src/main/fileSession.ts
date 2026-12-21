/**
 * FileSession：一个打开着的 .jp 文件 = 路径 + 密钥 + Vault（内存状态）+ 磁盘上的恢复日志与备份。
 *
 * 这里负责所有“落盘”的事情：
 *   - 打开 / 新建 / 保存 / 另存为 / 修改密码；
 *   - 崩溃恢复日志：有未保存改动时，稍作延迟就把“相对上次保存的全部改动”加密写到应用数据目录。
 *     程序崩溃、断电后再打开同一个文件，可以选择恢复；正常保存或选择“不保存”关闭后，日志即被删除；
 *   - 自动备份：每个自然日第一次覆盖保存前，把旧文件原样留一份。
 *
 * 恢复日志用到、文件里却还没有的图片，一张一个文件，放在日志旁边（名字以日志的名字开头，见 imagePathFor），
 * 和日志一起写、一起删、一起跟着换密钥。
 *
 * 恢复日志和备份属于“某个位置上的某个文件”：它们的名字由文件标识 **和路径** 一起决定。
 * 把文件拷贝一份（或者另存为）得到的是两个各自独立的文件，互不共用恢复日志和备份。
 *
 * 所有磁盘操作排成一个队列依次执行，互不交叉。
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ImageInfo } from '../shared/assets';
import { JournalPadError } from '../shared/errors';
import { t } from '../shared/i18n';
import { toLocalStamp } from '../shared/time';
import type { RecoveryInfo, SessionInfo } from '../shared/types';
import {
  backupDaily,
  cleanStaleTemps,
  cleanStaleTempsIn,
  clearBackups,
  readHead,
  removeIfExists,
  writeFileAtomic,
} from './storage/atomic';
import { decodeParts, unpackJson } from './storage/codec';
import {
  DEFAULT_KDF,
  deriveKeys,
  FILE_HEADER_SIZE,
  FILE_PAD_BLOCK,
  keysEqual,
  newKeyMaterial,
  openFile,
  openJournal,
  opensTo,
  parseFileHeader,
  sealFile,
  sealJournal,
  zeroKeys,
  type KdfParams,
  type KeyMaterial,
  type Keys,
} from './storage/container';
import { assetId, parseJournal, Vault, type FreshBlob, type JournalData, type PlacedAsset } from './vault';

export const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 1024;

/** parseFileHeader 需要看到的最少字节数（文件头 + 长度前缀 + 认证标签）。 */
const HEAD_PROBE_SIZE = FILE_HEADER_SIZE + 24;
/** 文件头里盐的位置（见 storage/container.ts）。 */
const SALT_START = 16;
const SALT_END = 48;
/** 恢复目录里的日志多到这个数就不再逐个尝试（正常情况下只有寥寥几个）。 */
const MAX_JOURNAL_SCAN = 64;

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
 * 把路径规范成“真身”（解开符号链接）。
 * 一是同一个文件无论从哪条路径进来，对应的恢复日志和备份都是同一份；
 * 二是保存时写的是链接指向的那个文件，而不是把链接本身换成一个普通文件。
 */
export async function canonicalFilePath(path: string): Promise<string> {
  const full = resolve(path);
  try {
    return await realpath(full);
  } catch {
    // 文件还不存在（新建、另存为）：至少把它所在的目录规范化。
    try {
      return join(await realpath(dirname(full)), basename(full));
    } catch {
      return full;
    }
  }
}

function isInside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/**
 * 应用数据目录里的东西（自动备份、恢复日志）不能就地打开或覆盖：
 * 备份会被定期清理、改密码时会被清空，在里面直接编辑的文件随时可能被删掉。
 */
async function assertOutsideAppData(path: string, env: SessionEnv): Promise<void> {
  for (const root of [env.backupRoot, env.recoveryDir]) {
    if (isInside(path, await canonicalFilePath(root))) {
      throw new JournalPadError('INVALID', t().errors.insideBackups);
    }
  }
}

/**
 * 保存前的最后一道保险：确认即将写入的字节将来一定打得开、读得出。
 * 先当场解密一遍，确认解出来正好就是要写的这份 payload（一块一块地比，不再占一份和文件一样大的内存）；
 * 再把这份 payload 读一遍：索引合法，这次新写的每一块正文、每一张图片都在索引说的地方，一字不差。
 */
function selfCheck(
  bytes: Buffer,
  km: KeyMaterial,
  expect: { parts: readonly Buffer[]; articleCount: number; fresh: readonly FreshBlob[]; assets: readonly PlacedAsset[] },
): void {
  try {
    if (!opensTo(bytes, km.keys, expect.parts)) throw new Error('ciphertext mismatch');
    const { index, blob } = decodeParts(expect.parts);
    if (index.articles.length !== expect.articleCount) throw new Error('article count mismatch');
    for (const { ref, json } of expect.fresh) {
      if (unpackJson(blob(ref), ref[2]) !== json) throw new Error('content mismatch');
    }
    for (const { ref, bytes: original } of expect.assets) {
      if (!blob(ref).equals(original)) throw new Error('image mismatch');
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
  /** 我们上一次读到/写下的文件头，用来发现“文件被别的程序改过”。 */
  private diskHead: Buffer | null;
  private pendingRecovery: JournalData | null = null;
  /** 待处理的恢复数据用到的图片（从日志旁边读回来的）：用户决定恢复时交给 vault。 */
  private pendingImages = new Map<string, Buffer>();
  /**
   * 待处理的恢复数据如果是从“别的名字”下找回来的（文件被移动、改名过），这里记着那个旧日志文件。
   * 等我们自己的日志写好（或用户决定放弃）之后再删掉它。
   */
  private foreignJournal: string | null = null;
  private journalTimer: ReturnType<typeof setTimeout> | null = null;
  private journalWaitingSince = 0;
  /** 磁盘上的恢复日志对应的 vault.mutationCount。 */
  private journaledAt: number;
  /** 最近一次做过自动备份的“位置|日期”。 */
  private lastBackupKey = '';
  /** 最近一次成功写盘涉及的文章 id（界面要据此刷新它们的“有改动”标记）。 */
  private savedIds: string[] = [];
  /** 没有成功的保存次数（“放弃修改”排在一次保存后面时，用它判断那次保存成没成）。 */
  private saveFailures = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;

  private constructor(path: string, vault: Vault, km: KeyMaterial, diskHead: Buffer | null, env: SessionEnv) {
    this.path = path;
    this.vault = vault;
    this.km = km;
    this.diskHead = diskHead;
    this.env = env;
    this.journaledAt = vault.mutationCount;
  }

  // ---- 打开与新建 -----------------------------------------------------------

  static async create(path: string, password: string, env: SessionEnv): Promise<FileSession> {
    assertPasswordOk(password);
    const real = await canonicalFilePath(path);
    await assertOutsideAppData(real, env);
    const now = (env.now ?? Date.now)();
    const vault = Vault.createEmpty(now);
    const km = await newKeyMaterial(password, env.kdf ?? DEFAULT_KDF);
    const session = new FileSession(real, vault, km, null, env);
    await session.enqueue(() => session.writeVault(real, { skipDiskCheck: true, backup: true }));
    return session;
  }

  static async open(path: string, password: string, env: SessionEnv): Promise<FileSession> {
    if (typeof password !== 'string') throw new JournalPadError('BAD_PASSWORD', t().errors.badPassword);
    const real = await canonicalFilePath(path);
    await assertOutsideAppData(real, env);

    const missing = (): JournalPadError => new JournalPadError('FILE_MISSING', t().errors.fileMissing);
    // 先只看开头：不是日本文件的话，不必把整个文件读进内存。
    const probe = await readHead(real, HEAD_PROBE_SIZE);
    if (probe === null) throw missing();
    parseFileHeader(probe);

    let file: Buffer;
    try {
      file = await readFile(real);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') throw missing();
      throw err;
    }
    const header = parseFileHeader(file);
    const keys = await deriveKeys(password, header.salt, header.kdf);
    let vault: Vault;
    try {
      vault = Vault.fromPayload(openFile(file, keys));
    } catch (err) {
      zeroKeys(keys);
      throw err;
    }
    const session = new FileSession(
      real,
      vault,
      { kdf: header.kdf, salt: header.salt, keys },
      Buffer.from(file.subarray(0, FILE_HEADER_SIZE)),
      env,
    );
    await session.loadRecovery();
    // 上次如果在“写临时文件”的半路上崩溃，会留下没用的临时文件（文件旁边、恢复目录里各有可能）。
    void cleanStaleTemps(real);
    void cleanStaleTempsIn(env.recoveryDir);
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
  private journalPathFor(salt: Buffer, path = this.path): string {
    const who = hashName('journal', this.vault.fileId, path);
    const key = hashName('journal-key', this.vault.fileId, salt.toString('hex')).slice(0, 8);
    return join(this.env.recoveryDir, `${who}.${key}.jpj`);
  }

  get journalPath(): string {
    return this.journalPathFor(this.km.salt);
  }

  /**
   * 日志旁边的一张图片：名字是日志的名字（去掉扩展名）接上一段由文件标识和图片 id 算出来的散列，
   * 所以光看名字看不出是哪张图，却一眼看得出属于哪份日志。
   */
  private imagePathFor(journal: string, id: string): string {
    return join(dirname(journal), `${basename(journal, '.jpj')}.${hashName('journal-image', this.vault.fileId, id)}.jpa`);
  }

  /** 这份日志旁边现在有的图片文件（文件名）。 */
  private async imagesBeside(journal: string): Promise<Set<string>> {
    const prefix = `${basename(journal, '.jpj')}.`;
    try {
      return new Set((await readdir(dirname(journal))).filter((n) => n.startsWith(prefix) && n.endsWith('.jpa')));
    } catch {
      return new Set();
    }
  }

  /** 删掉一份日志，连同它旁边的图片。 */
  private async removeJournal(journal: string): Promise<void> {
    await removeIfExists(journal);
    for (const name of await this.imagesBeside(journal)) await removeIfExists(join(dirname(journal), name));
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
      imageBytes: this.vault.assetBytes(),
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

  /** 等待所有排队中的磁盘操作结束。 */
  async idle(): Promise<void> {
    await this.tail;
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
          await this.writeVault(this.path, { skipDiskCheck: opts.force === true, backup: true });
          return true;
        }
        if (opts.force) await this.rewriteSaved();
        else await this.assertDiskUnchanged();
        // 顺手把可能残留的恢复日志清掉。
        await this.syncJournal(true);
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
        const target = await canonicalFilePath(newPath);
        await assertOutsideAppData(target, this.env);
        const oldJournal = this.journalPath;
        await this.writeVault(target, { skipDiskCheck: true, backup: true });
        // 改动已经存进新文件了：旧位置名下的恢复日志不再有意义（旧文件保持它上次保存的样子）。
        if (this.journalPath !== oldJournal) await this.removeJournal(oldJournal).catch(this.background('journal'));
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
      // 恢复日志当场跟上（此刻没有未保存的修改了，也就是把它删掉），不等定时器：
      // 否则这之后一两秒内程序崩溃，下次打开会提示“恢复”那些刚刚放弃的修改。
      if (this.journalTimer !== null) {
        clearTimeout(this.journalTimer);
        this.journalTimer = null;
      }
      await this.syncJournal(true).catch((err: unknown) => {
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

  private async writeVault(target: string, opts: { skipDiskCheck: boolean; backup: boolean }): Promise<void> {
    if (!opts.skipDiskCheck) await this.assertDiskUnchanged();
    const now = this.now();
    const prepared = this.vault.prepareSave(now, this.env.appVersion);
    const bytes = sealFile(prepared.parts, this.km);
    selfCheck(bytes, this.km, prepared);
    if (opts.backup) await this.backupBeforeOverwrite(target, now);
    await writeFileAtomic(target, bytes);
    prepared.commit();
    this.savedIds = [...new Set([...this.savedIds, ...prepared.touched])];
    this.path = target;
    this.diskHead = Buffer.from(bytes.subarray(0, FILE_HEADER_SIZE));
    await this.syncJournal(true).catch(this.background('journal'));
  }

  /** 取走“自上次取走以来，成功保存过的文章 id”。 */
  takeSavedIds(): string[] {
    const ids = this.savedIds;
    this.savedIds = [];
    return ids;
  }

  /** 把“上次保存的那一版”原样重写到原路径（文件被删、被换掉之后，用户选择了“仍然保存”）。 */
  private async rewriteSaved(): Promise<void> {
    const saved = this.vault.serializeSaved(this.env.appVersion);
    const bytes = sealFile(saved.parts, this.km);
    selfCheck(bytes, this.km, saved);
    await this.backupBeforeOverwrite(this.path, this.now());
    await writeFileAtomic(this.path, bytes);
    this.diskHead = Buffer.from(bytes.subarray(0, FILE_HEADER_SIZE));
  }

  /** 覆盖 target 之前，把它现在的样子留一份（每个位置每天一份）。 */
  private async backupBeforeOverwrite(target: string, now: number): Promise<void> {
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

  // ---- 修改密码 -------------------------------------------------------------

  /**
   * 修改密码：验证旧密码 → 用新密码派生全新的密钥和盐 → 把“上次保存的那一版”重新加密写盘。
   * 尚未保存的改动不会被带进文件，仍然是“未保存”状态。
   *
   * 顺序很要紧：先用新密钥把恢复日志写好（名字里带着新盐，和旧日志并存），再换文件，最后删旧日志。
   * 这样无论在哪一步断电，磁盘上都有一份“和文件用同一把密钥”的恢复日志；
   * 新日志写不成（磁盘满……）就整个放弃，什么都不改。
   * 用旧密码加密的自动备份会被清除。
   */
  changePassword(oldPassword: string, newPassword: string): Promise<void> {
    return this.enqueue(async () => {
      this.assertOpen();
      assertPasswordOk(newPassword);
      if (typeof oldPassword !== 'string') throw new JournalPadError('BAD_PASSWORD', t().errors.badCurrentPassword);
      const probe = await deriveKeys(oldPassword, this.km.salt, this.km.kdf);
      const matches = keysEqual(probe, this.km.keys);
      zeroKeys(probe);
      if (!matches) throw new JournalPadError('BAD_PASSWORD', t().errors.badCurrentPassword);
      await this.assertDiskUnchanged();

      const next = await newKeyMaterial(newPassword, this.env.kdf ?? DEFAULT_KDF);
      const oldJournal = this.journalPath;
      const newJournal = this.journalPathFor(next.salt);
      const mark = this.vault.mutationCount;
      let wroteJournal = false;
      let bytes: Buffer;
      try {
        const saved = this.vault.serializeSaved(this.env.appVersion);
        bytes = sealFile(saved.parts, next);
        selfCheck(bytes, next, saved);
        const unsaved = this.pendingRecovery ?? (this.vault.isDirty ? this.vault.exportJournal(this.now()) : null);
        if (unsaved) {
          await this.writeJournalData(unsaved, next.keys, newJournal);
          wroteJournal = true;
        }
        await writeFileAtomic(this.path, bytes);
      } catch (err) {
        if (wroteJournal) await this.removeJournal(newJournal).catch(() => undefined);
        zeroKeys(next.keys);
        throw err;
      }

      const old = this.km;
      this.km = next;
      zeroKeys(old.keys);
      this.diskHead = Buffer.from(bytes.subarray(0, FILE_HEADER_SIZE));
      if (!this.pendingRecovery) this.journaledAt = mark;

      await this.removeJournal(oldJournal).catch(this.background('journal'));
      await this.dropForeignJournal();
      await clearBackups(this.backupDir).catch(this.background('backup'));
      this.lastBackupKey = '';
    });
  }

  // ---- 崩溃恢复 -------------------------------------------------------------

  /** 读一份恢复日志；读不到、解不开、不属于这个文件，都返回 null。 */
  private async readJournalFile(path: string): Promise<JournalData | null> {
    try {
      const data = parseJournal(JSON.parse(openJournal(await readFile(path), this.km.keys).toString('utf8')));
      return data.fileId === this.vault.fileId ? data : null;
    } catch {
      return null;
    }
  }

  private async loadRecovery(): Promise<void> {
    const own = this.journalPath;
    let from = own;
    // 自己名下的日志如果解不开（已损坏）：当作没有，下次写日志或正常关闭时会被覆盖/清除。
    let data = await this.readJournalFile(own);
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
    this.pendingImages = await this.readJournalImages(from, data);
    this.foreignJournal = from === own ? null : from;
  }

  /** 读回一份日志旁边的图片。读不到、解不开、和 id 对不上的就算了：那张图恢复出来显示成“图片缺失”。 */
  private async readJournalImages(journal: string, data: JournalData): Promise<Map<string, Buffer>> {
    const out = new Map<string, Buffer>();
    for (const { id } of data.assets ?? []) {
      try {
        const bytes = openJournal(await readFile(this.imagePathFor(journal, id)), this.km.keys);
        if (assetId(bytes) === id) out.set(id, bytes);
      } catch {
        /* 这一张找不回来了 */
      }
    }
    return out;
  }

  /**
   * 文件在崩溃之后被移动或改名了：它的恢复日志还挂在旧路径的名下。这里把它找回来——
   * 在恢复目录里找“用我们的密钥解得开、属于同一个文件”的日志。
   * 如果日志记录的原路径上还放着同一把密钥的文件，说明那是另一份拷贝的日志，不是我们的，不碰它。
   */
  private async findMovedJournal(own: string): Promise<{ path: string; data: JournalData } | null> {
    let names: string[];
    try {
      names = (await readdir(this.env.recoveryDir)).filter((n) => n.endsWith('.jpj'));
    } catch {
      return null;
    }
    if (names.length > MAX_JOURNAL_SCAN) return null;
    for (const name of names) {
      const candidate = join(this.env.recoveryDir, name);
      if (candidate === own) continue;
      const data = await this.readJournalFile(candidate);
      if (!data) continue;
      if (data.path !== undefined && data.path !== this.path) {
        const head = await readHead(data.path, FILE_HEADER_SIZE).catch(() => null);
        const sameKey = head !== null && head.length >= SALT_END && head.subarray(SALT_START, SALT_END).equals(this.km.salt);
        if (sameKey) continue;
      }
      return { path: candidate, data };
    }
    return null;
  }

  /** 打开文件后，如果发现上次异常退出留下了未保存的改动，这里不为 null。 */
  get recoveryInfo(): RecoveryInfo | null {
    return this.pendingRecovery ? this.vault.describeJournal(this.pendingRecovery) : null;
  }

  /** 把恢复数据套用到当前状态（成为“未保存的改动”，是否保存仍由用户决定）。 */
  applyRecovery(): { applied: number; skipped: number } {
    this.assertOpen();
    const data = this.pendingRecovery;
    if (!data) throw new JournalPadError('NOT_FOUND', t().errors.nothingToRecover);
    const result = this.vault.applyJournal(data, this.now(), this.pendingImages);
    this.pendingRecovery = null;
    this.pendingImages = new Map();
    this.noteMutation();
    return result;
  }

  /** 放弃恢复数据。 */
  discardRecovery(): Promise<void> {
    return this.enqueue(async () => {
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
    if (this.journalTimer === null) this.journalWaitingSince = now;
    else clearTimeout(this.journalTimer);
    const delay = Math.max(0, Math.min(delayMs, this.journalWaitingSince + maxWaitMs - now));
    this.journalTimer = setTimeout(() => {
      this.journalTimer = null;
      this.enqueue(() => this.syncJournal(false)).catch(this.background('journal'));
    }, delay);
  }

  /** 立刻把恢复日志写到最新（窗口失焦、即将退出等时机调用）。 */
  flushJournal(): Promise<void> {
    if (this.journalTimer !== null) {
      clearTimeout(this.journalTimer);
      this.journalTimer = null;
    }
    return this.enqueue(() => this.syncJournal(false));
  }

  /**
   * 写一份恢复日志：先把它用到的图片写在旁边（已经在的不再写：一张图只写一次），再写日志本身，最后删掉旁边不再用到的图片。
   * 这个顺序保证任何时候断电，磁盘上的日志用到的图片都在。
   */
  private async writeJournalData(data: JournalData, keys: Keys = this.km.keys, target = this.journalPath): Promise<void> {
    await mkdir(this.env.recoveryDir, { recursive: true, mode: 0o700 });
    const present = await this.imagesBeside(target);
    const wanted = new Set<string>();
    for (const { id } of data.assets ?? []) {
      const path = this.imagePathFor(target, id);
      wanted.add(basename(path));
      const bytes = present.has(basename(path)) ? undefined : this.imageBytes(id);
      if (bytes) await writeFileAtomic(path, sealJournal(bytes, keys, FILE_PAD_BLOCK), { verify: false });
    }
    const body: JournalData = { ...data, path: this.path };
    const sealed = sealJournal(Buffer.from(JSON.stringify(body), 'utf8'), keys);
    await writeFileAtomic(target, sealed, { verify: false });
    for (const name of present) if (!wanted.has(name)) await removeIfExists(join(dirname(target), name));
  }

  /** 日志要用的一张图片：还没决定要不要恢复时在 pendingImages 里，否则在 vault 里；都没有（早就丢了）就是 undefined。 */
  private imageBytes(id: string): Buffer | undefined {
    const pending = this.pendingImages.get(id);
    if (pending) return pending;
    try {
      return this.vault.getAsset(id).bytes;
    } catch {
      return undefined;
    }
  }

  private async syncJournal(force: boolean): Promise<void> {
    if (this.closed || this.pendingRecovery) return;
    const mark = this.vault.mutationCount;
    if (!force && mark === this.journaledAt && !this.foreignJournal) return;
    if (this.vault.isDirty) await this.writeJournalData(this.vault.exportJournal(this.now()));
    else await this.removeJournal(this.journalPath);
    this.journaledAt = mark;
    await this.dropForeignJournal();
  }

  /** 从别的名字下找回来的旧日志：内容已经转到我们自己的日志里（或者用户决定不要了），可以删了。 */
  private async dropForeignJournal(): Promise<void> {
    const foreign = this.foreignJournal;
    if (!foreign) return;
    this.foreignJournal = null;
    await this.removeJournal(foreign).catch(this.background('journal'));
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
    if (this.journalTimer !== null) {
      clearTimeout(this.journalTimer);
      this.journalTimer = null;
    }
    const failuresBefore = this.saveFailures;
    await this.enqueue(async () => {
      if (this.closed) return;
      const keep = mode === 'keep' || this.saveFailures !== failuresBefore;
      try {
        if (this.pendingRecovery) {
          // 用户还没决定要不要恢复：原样留给下次。
        } else if (keep && this.vault.isDirty) {
          await this.syncJournal(false);
        } else {
          await this.removeJournal(this.journalPath);
          await this.dropForeignJournal();
        }
      } catch (err) {
        this.env.onBackgroundError?.('journal', err);
      } finally {
        this.closed = true;
        zeroKeys(this.km.keys);
      }
    });
  }
}
