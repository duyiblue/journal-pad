/**
 * 加密容器：.jp 文件里的两种密文块（正文块、图片），以及崩溃恢复日志。这里只管字节，读写磁盘见 jpFile.ts。
 *
 * 一个 .jp 文件由三部分组成：
 *   - 文件头：80 字节，明文；
 *   - 图片区：一张图片一段，各用各的随机密钥加密（sealImage）。写进去以后不再改动，保存时原样留着；
 *   - 正文块：除了图片以外的全部内容（索引、每篇文章和它的历史版本），连同每张图片的密钥和位置，都在这一个密文块里，
 *     一直到文件末尾。它和文件头一起（sealFile），每次保存整块重写。
 *
 * 设计目标：拿到文件的人如果没有密码，除了“这是一个日本文件”、图片区和正文块各自的大致长度之外，什么都看不出来。
 *   - 文章数量、标题、标签、时间、有几张图片，都在正文块里；从外面看，图片区是一整片随机字节，分不出段落；
 *   - 正文块和每一张图片都填充到 64 KiB 的整数倍，所以连“今天有没有写东西”都很难从文件大小看出来；
 *   - 头部只含解密所必需的公开参数（盐、KDF 参数、随机数、图片区的长度），并作为附加数据参与认证，任何篡改都会被发现。
 *
 * 密码学选择（全部来自 Node/Electron 内置的 crypto，没有自己实现任何算法）：
 *   - 密钥派生：scrypt（N = 2^18, r = 8, p = 1，约 256 MiB 内存、半秒左右），输出 96 字节，
 *     依次切成 文件密钥 / 恢复日志密钥 / 校验密钥；
 *   - 加密与认证：AES-256-GCM，每次写入使用新的 96 位随机数。图片的密钥是随机生成的，和密码无关，一张一把，只用一次：
 *     改密码只需要重写正文块。
 *
 * 完整的格式说明见 docs/FILE_FORMAT.md；tools/decrypt.py 是一份独立的 Python 解密实现。
 */

import { createCipheriv, createDecipheriv, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';

// ---- 文件头布局（共 80 字节）------------------------------------------------
//  0.. 5  魔数 "JNLPAD"（Journal Pad）
//  6      0x00
//  7      容器版本（2）
//  8      KDF 编号（1 = scrypt）
//  9      加密算法编号（1 = AES-256-GCM）
// 10      scrypt log2(N)
// 11      scrypt r
// 12      scrypt p
// 13..15  保留（0）
// 16..47  盐（32 字节，每次设置密码时重新随机生成）
// 48..63  密钥校验值（16 字节）
// 64..75  正文块的 GCM 随机数（12 字节，每次写入重新随机生成）
// 76..79  图片区有多长，以 64 KiB 为单位（大端 u32）
// 之后：图片区，然后是正文块：密文（与明文等长），最后 16 字节是 GCM 认证标签。
//
// 明文 = 8 字节大端 payload 长度 ‖ payload ‖ 全零填充。
// ---------------------------------------------------------------------------

export const FILE_MAGIC = Buffer.from('JNLPAD', 'latin1');
export const FILE_HEADER_SIZE = 80;
export const FILE_VERSION = 2;
export const KDF_SCRYPT = 1;
export const CIPHER_AES_256_GCM = 1;
export const SALT_SIZE = 32;
export const KCV_SIZE = 16;
export const NONCE_SIZE = 12;
export const TAG_SIZE = 16;
export const KEY_SIZE = 32;
export const FILE_PAD_BLOCK = 64 * 1024;
/**
 * 文件头加正文块最多多大。它们是一次读进内存、一次解密的，而这两步一次都只能处理不到 2 GiB：
 * 再大的写得出去，却再也打不开，所以宁可不写（见 sealFile）。图片不在里面，总量没有限制。
 */
export const MAX_SEALED_BYTES = 2 ** 31 - FILE_PAD_BLOCK;

const OFF_VERSION = 7;
const OFF_KDF = 8;
const OFF_CIPHER = 9;
const OFF_LOGN = 10;
const OFF_R = 11;
const OFF_P = 12;
const OFF_SALT = 16;
const OFF_KCV = 48;
const OFF_NONCE = 64;
const OFF_IMAGE_BLOCKS = 76;

// ---- 恢复日志头布局（共 32 字节）-------------------------------------------
//  0.. 5  魔数 "JPJRNL"
//  6      0x00
//  7      版本（1）
//  8..19  GCM 随机数
// 20..31  保留（0）
// ---------------------------------------------------------------------------

export const JOURNAL_MAGIC = Buffer.from('JPJRNL', 'latin1');
export const JOURNAL_HEADER_SIZE = 32;
export const JOURNAL_VERSION = 1;
export const JOURNAL_PAD_BLOCK = 4096;
const JOFF_NONCE = 8;

const LEN_PREFIX = 8;
const KCV_LABEL = 'journal-pad-key-check-v1';

export interface KdfParams {
  /** scrypt 的 N = 2^logN。 */
  logN: number;
  r: number;
  p: number;
}

export const DEFAULT_KDF: Readonly<KdfParams> = Object.freeze({ logN: 18, r: 8, p: 1 });

export interface Keys {
  fileKey: Buffer;
  journalKey: Buffer;
  checkKey: Buffer;
}

export interface KeyMaterial {
  kdf: KdfParams;
  salt: Buffer;
  keys: Keys;
}

export interface FileHeader {
  version: number;
  kdf: KdfParams;
  salt: Buffer;
  kcv: Buffer;
  nonce: Buffer;
  /** 图片区有多长（字节，FILE_PAD_BLOCK 的整数倍）。 */
  imageBytes: number;
}

// ---------------------------------------------------------------------------
// 密钥
// ---------------------------------------------------------------------------

/**
 * 头部来自不可信的文件，参数必须先过一遍范围检查，防止恶意文件耗尽内存。
 * 上限对应的内存是 128 × 2^20 × 8 = 1 GiB。
 */
export function validateKdf(kdf: KdfParams): void {
  const ok =
    Number.isInteger(kdf.logN) &&
    kdf.logN >= 10 &&
    kdf.logN <= 20 &&
    Number.isInteger(kdf.r) &&
    kdf.r >= 1 &&
    kdf.r <= 8 &&
    Number.isInteger(kdf.p) &&
    kdf.p >= 1 &&
    kdf.p <= 4;
  if (!ok) throw new JournalPadError('CORRUPT', t().errors.kdfParamsInvalid);
}

/** 密码先做 Unicode NFC 规范化再按 UTF-8 编码，保证不同系统、不同输入法得到同样的字节。 */
export function passwordBytes(password: string): Buffer {
  return Buffer.from(password.normalize('NFC'), 'utf8');
}

export function deriveKeys(password: string, salt: Buffer, kdf: KdfParams): Promise<Keys> {
  validateKdf(kdf);
  if (salt.length !== SALT_SIZE) throw new JournalPadError('CORRUPT', t().errors.saltLength);
  const N = 2 ** kdf.logN;
  const maxmem = 128 * N * kdf.r + 128 * kdf.r * kdf.p * 2 + 32 * 1024 * 1024;
  const pw = passwordBytes(password);
  return new Promise<Keys>((resolve, reject) => {
    scrypt(pw, salt, KEY_SIZE * 3, { N, r: kdf.r, p: kdf.p, maxmem }, (err, dk) => {
      pw.fill(0);
      if (err) {
        reject(new JournalPadError('INTERNAL', t().errors.kdfFailed));
        return;
      }
      const keys: Keys = {
        fileKey: Buffer.from(dk.subarray(0, KEY_SIZE)),
        journalKey: Buffer.from(dk.subarray(KEY_SIZE, KEY_SIZE * 2)),
        checkKey: Buffer.from(dk.subarray(KEY_SIZE * 2, KEY_SIZE * 3)),
      };
      dk.fill(0);
      resolve(keys);
    });
  });
}

export async function newKeyMaterial(password: string, kdf: KdfParams = DEFAULT_KDF): Promise<KeyMaterial> {
  const salt = randomBytes(SALT_SIZE);
  const keys = await deriveKeys(password, salt, kdf);
  return { kdf: { ...kdf }, salt, keys };
}

export function keyCheckValue(keys: Keys): Buffer {
  return createHmac('sha256', keys.checkKey).update(KCV_LABEL).digest().subarray(0, KCV_SIZE);
}

export function keysEqual(a: Keys, b: Keys): boolean {
  return (
    timingSafeEqual(a.fileKey, b.fileKey) &&
    timingSafeEqual(a.journalKey, b.journalKey) &&
    timingSafeEqual(a.checkKey, b.checkKey)
  );
}

/** 尽力把密钥从内存里抹掉。 */
export function zeroKeys(keys: Keys): void {
  keys.fileKey.fill(0);
  keys.journalKey.fill(0);
  keys.checkKey.fill(0);
}

// ---------------------------------------------------------------------------
// 文件头
// ---------------------------------------------------------------------------

export function looksLikeJournalPad(buf: Buffer): boolean {
  return buf.length >= 7 && buf.subarray(0, FILE_MAGIC.length).equals(FILE_MAGIC) && buf[6] === 0;
}

export function parseFileHeader(buf: Buffer): FileHeader {
  if (!looksLikeJournalPad(buf)) throw new JournalPadError('NOT_JOURNAL_PAD', t().errors.notJournalPad);
  if (buf.length < FILE_HEADER_SIZE + LEN_PREFIX + TAG_SIZE) {
    throw new JournalPadError('CORRUPT', t().errors.fileTooShort);
  }
  const version = buf[OFF_VERSION]!;
  if (version > FILE_VERSION) {
    throw new JournalPadError('TOO_NEW', t().errors.tooNew);
  }
  if (version > 0 && version < FILE_VERSION) throw new JournalPadError('TOO_OLD', t().errors.tooOld);
  if (version !== FILE_VERSION || buf[OFF_KDF] !== KDF_SCRYPT || buf[OFF_CIPHER] !== CIPHER_AES_256_GCM) {
    throw new JournalPadError('CORRUPT', t().errors.headerUnrecognized);
  }
  const kdf: KdfParams = { logN: buf[OFF_LOGN]!, r: buf[OFF_R]!, p: buf[OFF_P]! };
  validateKdf(kdf);
  return {
    version,
    kdf,
    salt: Buffer.from(buf.subarray(OFF_SALT, OFF_SALT + SALT_SIZE)),
    kcv: Buffer.from(buf.subarray(OFF_KCV, OFF_KCV + KCV_SIZE)),
    nonce: Buffer.from(buf.subarray(OFF_NONCE, OFF_NONCE + NONCE_SIZE)),
    imageBytes: buf.readUInt32BE(OFF_IMAGE_BLOCKS) * FILE_PAD_BLOCK,
  };
}

function buildFileHeader(km: KeyMaterial, nonce: Buffer, imageBytes: number): Buffer {
  validateKdf(km.kdf);
  const h = Buffer.alloc(FILE_HEADER_SIZE);
  FILE_MAGIC.copy(h, 0);
  h[OFF_VERSION] = FILE_VERSION;
  h[OFF_KDF] = KDF_SCRYPT;
  h[OFF_CIPHER] = CIPHER_AES_256_GCM;
  h[OFF_LOGN] = km.kdf.logN;
  h[OFF_R] = km.kdf.r;
  h[OFF_P] = km.kdf.p;
  km.salt.copy(h, OFF_SALT);
  keyCheckValue(km.keys).copy(h, OFF_KCV);
  nonce.copy(h, OFF_NONCE);
  h.writeUInt32BE(imageBytes / FILE_PAD_BLOCK, OFF_IMAGE_BLOCKS);
  return h;
}

// ---------------------------------------------------------------------------
// 封装 / 解封
// ---------------------------------------------------------------------------

function seal(key: Buffer, header: Buffer, nonce: Buffer, parts: readonly Buffer[], padBlock: number): Buffer {
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.length;
  const unpadded = header.length + LEN_PREFIX + payloadLen + TAG_SIZE;
  const total = Math.ceil(unpadded / padBlock) * padBlock;
  const padLen = total - unpadded;

  const out = Buffer.allocUnsafe(total);
  header.copy(out, 0);
  let off = header.length;

  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(header);
  const push = (chunk: Buffer): void => {
    if (chunk.length === 0) return;
    off += cipher.update(chunk).copy(out, off);
  };
  const lenBuf = Buffer.alloc(LEN_PREFIX);
  lenBuf.writeBigUInt64BE(BigInt(payloadLen));
  push(lenBuf);
  for (const p of parts) push(p);
  push(Buffer.alloc(padLen));
  off += cipher.final().copy(out, off);
  off += cipher.getAuthTag().copy(out, off);
  if (off !== total) throw new JournalPadError('INTERNAL', t().errors.encryptLength);
  return out;
}

function unseal(key: Buffer, buf: Buffer, headerSize: number, nonce: Buffer): Buffer {
  const header = buf.subarray(0, headerSize);
  const ct = buf.subarray(headerSize, buf.length - TAG_SIZE);
  const tag = buf.subarray(buf.length - TAG_SIZE);
  let plain: Buffer;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, nonce);
    decipher.setAAD(header);
    decipher.setAuthTag(tag);
    const body = decipher.update(ct);
    const tail = decipher.final(); // 认证失败会在这里抛出
    plain = tail.length === 0 ? body : Buffer.concat([body, tail]);
  } catch {
    throw new JournalPadError('CORRUPT', t().errors.authFailed);
  }
  if (plain.length < LEN_PREFIX) throw new JournalPadError('CORRUPT', t().errors.payloadIncomplete);
  const len = plain.readBigUInt64BE(0);
  if (len > BigInt(plain.length - LEN_PREFIX)) throw new JournalPadError('CORRUPT', t().errors.payloadLength);
  return plain.subarray(LEN_PREFIX, LEN_PREFIX + Number(len));
}

/**
 * 把 payload（可以分成多段传入，避免额外拼接）加密成文件头 ‖ 正文块。
 * 写进文件时，中间隔着图片区（imageBytes 那么长）；没有图片时，这就是整个文件。
 */
export function sealFile(parts: readonly Buffer[], km: KeyMaterial, imageBytes = 0): Buffer {
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.length;
  if (FILE_HEADER_SIZE + LEN_PREFIX + payloadLen + TAG_SIZE > MAX_SEALED_BYTES) throw new JournalPadError('INVALID', t().errors.fileTooLarge);
  const nonce = randomBytes(NONCE_SIZE);
  return seal(km.keys.fileKey, buildFileHeader(km, nonce, imageBytes), nonce, parts, FILE_PAD_BLOCK);
}

/**
 * 封装好的文件头 ‖ 正文块解开之后，是不是正好就是 parts 这份 payload（连同长度前缀和填充），认证标签也对。
 * 一块一块解密、一块一块比：不必再占一份同样大的内存（保存前自检用，见 FileSession）。
 */
export function opensTo(file: Buffer, keys: Keys, parts: readonly Buffer[]): boolean {
  const header = parseFileHeader(file);
  if (!checkKeys(header, keys)) return false;
  let payloadLen = 0;
  for (const p of parts) payloadLen += p.length;
  const lenBuf = Buffer.alloc(LEN_PREFIX);
  lenBuf.writeBigUInt64BE(BigInt(payloadLen));
  const expected = [lenBuf, ...parts];
  const decipher = createDecipheriv('aes-256-gcm', keys.fileKey, header.nonce);
  decipher.setAAD(file.subarray(0, FILE_HEADER_SIZE));
  decipher.setAuthTag(file.subarray(file.length - TAG_SIZE));
  const ct = file.subarray(FILE_HEADER_SIZE, file.length - TAG_SIZE);
  /** 期望的明文读到哪儿了：第几段、段里第几个字节。所有段之后是填充，全是 0。 */
  let part = 0;
  let inPart = 0;
  for (let at = 0; at < ct.length; at += CHECK_CHUNK) {
    const plain = decipher.update(ct.subarray(at, at + CHECK_CHUNK));
    for (let i = 0; i < plain.length; ) {
      const cur = expected[part];
      if (!cur) {
        if (plain.subarray(i).some((b) => b !== 0)) return false;
        break;
      }
      const n = Math.min(cur.length - inPart, plain.length - i);
      if (!plain.subarray(i, i + n).equals(cur.subarray(inPart, inPart + n))) return false;
      i += n;
      inPart += n;
      if (inPart === cur.length) {
        part++;
        inPart = 0;
      }
    }
  }
  try {
    decipher.final();
  } catch {
    return false;
  }
  return part === expected.length;
}

/** opensTo 一次解密、比对多少字节。 */
const CHECK_CHUNK = 16 * 1024 * 1024;

/** 用头部里的校验值判断密码（密钥）对不对，不需要解密正文。 */
export function checkKeys(header: FileHeader, keys: Keys): boolean {
  return timingSafeEqual(header.kcv, keyCheckValue(keys));
}

/** 解密文件头 ‖ 正文块，返回 payload。密码不对抛 BAD_PASSWORD，内容损坏抛 CORRUPT。 */
export function openFile(file: Buffer, keys: Keys): Buffer {
  const header = parseFileHeader(file);
  if (!checkKeys(header, keys)) throw new JournalPadError('BAD_PASSWORD', t().errors.badPassword);
  return unseal(keys.fileKey, file, FILE_HEADER_SIZE, header.nonce);
}

// ---------------------------------------------------------------------------
// 图片
//
// 一张图片一段：随机数（12 字节，兼作附加数据）‖ 密文 ‖ 认证标签，明文的排法和正文块一样，也填充到 64 KiB 的整数倍。
// 密钥是现生成的随机数，只用来加密这一张。加密好的这一段从此不再改动：放在恢复日志旁边等着保存时、
// 写进文件之后，都是同样的字节。
// ---------------------------------------------------------------------------

/** 一张 size 字节的图片加密之后占多长。 */
export function sealedImageSize(size: number): number {
  return Math.ceil((NONCE_SIZE + LEN_PREFIX + size + TAG_SIZE) / FILE_PAD_BLOCK) * FILE_PAD_BLOCK;
}

export function newImageKey(): Buffer {
  return randomBytes(KEY_SIZE);
}

export function sealImage(parts: readonly Buffer[], key: Buffer): Buffer {
  const nonce = randomBytes(NONCE_SIZE);
  return seal(key, nonce, nonce, parts, FILE_PAD_BLOCK);
}

/** 解开一张图片。密钥不对、损坏都抛 CORRUPT。 */
export function openImage(sealed: Buffer, key: Buffer): Buffer {
  return unseal(key, sealed, NONCE_SIZE, sealed.subarray(0, NONCE_SIZE));
}

// ---------------------------------------------------------------------------
// 恢复日志
// ---------------------------------------------------------------------------

export function sealJournal(payload: Buffer, keys: Keys): Buffer {
  const nonce = randomBytes(NONCE_SIZE);
  const header = Buffer.alloc(JOURNAL_HEADER_SIZE);
  JOURNAL_MAGIC.copy(header, 0);
  header[7] = JOURNAL_VERSION;
  nonce.copy(header, JOFF_NONCE);
  return seal(keys.journalKey, header, nonce, [payload], JOURNAL_PAD_BLOCK);
}

/** 解密恢复日志；任何不对劲（不是日志、密钥不符、损坏）都抛 CORRUPT。 */
export function openJournal(buf: Buffer, keys: Keys): Buffer {
  const okMagic =
    buf.length >= JOURNAL_HEADER_SIZE + LEN_PREFIX + TAG_SIZE &&
    buf.subarray(0, JOURNAL_MAGIC.length).equals(JOURNAL_MAGIC) &&
    buf[6] === 0 &&
    buf[7] === JOURNAL_VERSION;
  if (!okMagic) throw new JournalPadError('CORRUPT', t().errors.recoveryUnrecognized);
  const nonce = buf.subarray(JOFF_NONCE, JOFF_NONCE + NONCE_SIZE);
  return unseal(keys.journalKey, buf, JOURNAL_HEADER_SIZE, nonce);
}
