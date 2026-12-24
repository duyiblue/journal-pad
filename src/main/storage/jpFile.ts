/**
 * .jp 文件在磁盘上怎么读、怎么写。布局和加密见 container.ts：文件头，图片区，正文块。
 *
 * 打开文件只读文件头和正文块；图片要用到哪张，再去读哪一段（见 imageStore.ts）。
 */

import { open } from 'node:fs/promises';
import { JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';
import { sealedLength, type AssetEntry } from './codec';
import { FILE_HEADER_SIZE, MAX_SEALED_BYTES, openImage, parseFileHeader, type FileHeader } from './container';
import { OpenFile, writeAt } from './disk';

/** 图片区从文件的哪里开始。 */
export const IMAGES_START = FILE_HEADER_SIZE;

/** parseFileHeader 需要看到的最少字节数（文件头 + 长度前缀 + 认证标签）。 */
const HEAD_PROBE_SIZE = FILE_HEADER_SIZE + 24;

/** 核对时一次读回多少字节。 */
const CHECK_CHUNK = 8 * 1024 * 1024;

export async function readHeader(file: OpenFile): Promise<FileHeader> {
  return parseFileHeader(await file.read(0, Math.min(file.size, HEAD_PROBE_SIZE)));
}

/** 读出文件头 ‖ 正文块（跳过中间的图片区），也就是 sealFile 当初给出的那些字节。 */
export async function readSealed(file: OpenFile, header: FileHeader): Promise<Buffer> {
  const textAt = IMAGES_START + header.imageBytes;
  const length = FILE_HEADER_SIZE + file.size - textAt;
  if (length < HEAD_PROBE_SIZE) throw new JournalPadError('CORRUPT', t().errors.fileTooShort);
  if (length > MAX_SEALED_BYTES) throw new JournalPadError('CORRUPT', t().errors.headerUnrecognized);
  const head = await file.read(0, FILE_HEADER_SIZE);
  return Buffer.concat([head, await file.read(textAt, length - FILE_HEADER_SIZE)]);
}

/** 要写进新文件的一张图片：索引里的那一条，以及怎样取来它封好的那一段。 */
export interface ImageMove {
  image: AssetEntry;
  load: () => Promise<Buffer>;
}

/**
 * 把新的一版写进 tmp，刷盘，再读回来核对。返回开着的 tmp：改名之后，它就是现在这一版文件。
 *
 *   sealed  文件头 ‖ 正文块（sealFile 的结果），新的图片区有多长就记在文件头里；
 *   cloned  tmp 已经是上一版的克隆，原有的图片原地不动，只写 moves；否则 tmp 还不存在，moves 就是全部图片；
 *   mode    文件权限。
 *
 * 图片一张一张地过，内存里最多同时有一张。
 */
export async function writeVersion(
  tmp: string,
  { sealed, moves, cloned, mode }: { sealed: Buffer; moves: readonly ImageMove[]; cloned: boolean; mode: number },
): Promise<OpenFile> {
  const textAt = IMAGES_START + parseFileHeader(sealed).imageBytes;
  const end = textAt + sealed.length - FILE_HEADER_SIZE;
  const out = await open(tmp, cloned ? 'r+' : 'wx', mode);
  try {
    if (cloned) await out.chmod(mode);
    for (const { image, load } of moves) await writeAt(out, await load(), IMAGES_START + image.at);
    await writeAt(out, sealed.subarray(FILE_HEADER_SIZE), textAt);
    await out.truncate(end); // 上一版的正文块可能更长
    await writeAt(out, sealed.subarray(0, FILE_HEADER_SIZE), 0);
    await out.sync();
  } finally {
    await out.close();
  }

  const file = await OpenFile.open(tmp);
  try {
    if (file.size !== end || !(await sameOnDisk(file, sealed, textAt)) || !(await imagesArrived(file, moves))) {
      throw new JournalPadError('IO', t().errors.verifyFailed);
    }
    return file;
  } catch (err) {
    await file.close();
    throw err;
  }
}

/** 磁盘上的文件头和正文块，和要写的一字节不差。 */
async function sameOnDisk(file: OpenFile, sealed: Buffer, textAt: number): Promise<boolean> {
  if (!(await file.read(0, FILE_HEADER_SIZE)).equals(sealed.subarray(0, FILE_HEADER_SIZE))) return false;
  for (let at = FILE_HEADER_SIZE; at < sealed.length; at += CHECK_CHUNK) {
    const want = sealed.subarray(at, at + CHECK_CHUNK);
    if (!(await file.read(textAt + at - FILE_HEADER_SIZE, want.length)).equals(want)) return false;
  }
  return true;
}

/**
 * 刚写进去的每一张图片，照着索引里记的位置和密钥都解得开。密钥一张一把，所以放错了地方、写坏了一个字节，都会在这里露出来。
 * 搬过来之前就已经坏了的，原样带着：不能因为一张图片坏了，整个文件从此没法保存。
 */
async function imagesArrived(file: OpenFile, moves: readonly ImageMove[]): Promise<boolean> {
  for (const { image, load } of moves) {
    const written = await file.read(IMAGES_START + image.at, sealedLength(image));
    if (!opens(written, image) && !written.equals(await load())) return false;
  }
  return true;
}

function opens(sealed: Buffer, image: AssetEntry): boolean {
  try {
    return openImage(sealed, Buffer.from(image.key, 'base64url')).length === image.size + (image.jpeg ?? 0);
  } catch {
    return false;
  }
}
