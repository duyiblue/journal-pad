import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  deriveKeys,
  FILE_HEADER_SIZE,
  FILE_PAD_BLOCK,
  JOURNAL_PAD_BLOCK,
  keysEqual,
  newImageKey,
  newKeyMaterial,
  openFile,
  openImage,
  openJournal,
  parseFileHeader,
  sealedImageSize,
  sealFile,
  sealImage,
  sealJournal,
  TAG_SIZE,
  type KeyMaterial,
} from '../../src/main/storage/container';
import { JournalPadError } from '../../src/shared/errors';
import { FAST_KDF } from './helpers';

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof JournalPadError) return err.code;
    throw err;
  }
  return 'NO_ERROR';
}

async function km(password = 'correct horse'): Promise<KeyMaterial> {
  return newKeyMaterial(password, FAST_KDF);
}

describe('加密容器', () => {
  it('加密后能原样解密，各种长度都可以', async () => {
    const k = await km();
    const sizes = [0, 1, 15, 16, 17, 4095, FILE_PAD_BLOCK - 105, FILE_PAD_BLOCK - 104, FILE_PAD_BLOCK - 103, 200_000, 1_500_000];
    for (const size of sizes) {
      const payload = randomBytes(size);
      const file = sealFile([payload], k);
      expect(file.length % FILE_PAD_BLOCK).toBe(0);
      expect(openFile(file, k.keys).equals(payload)).toBe(true);
    }
  });

  it('payload 可以分段传入，结果与拼接后一致', async () => {
    const k = await km();
    const parts = [randomBytes(10), Buffer.alloc(0), randomBytes(70_000), randomBytes(3)];
    const file = sealFile(parts, k);
    expect(openFile(file, k.keys).equals(Buffer.concat(parts))).toBe(true);
  });

  it('文件长度只暴露到 64 KiB 的粒度', async () => {
    const k = await km();
    const a = sealFile([Buffer.alloc(100)], k);
    const b = sealFile([Buffer.alloc(30_000)], k);
    expect(a.length).toBe(FILE_PAD_BLOCK);
    expect(b.length).toBe(FILE_PAD_BLOCK);
    const exact = FILE_PAD_BLOCK - FILE_HEADER_SIZE - 8 - TAG_SIZE;
    expect(sealFile([Buffer.alloc(exact)], k).length).toBe(FILE_PAD_BLOCK);
    expect(sealFile([Buffer.alloc(exact + 1)], k).length).toBe(FILE_PAD_BLOCK * 2);
  });

  it('同样的内容每次加密出来的密文都不同', async () => {
    const k = await km();
    const payload = Buffer.from('同样的内容');
    const a = sealFile([payload], k);
    const b = sealFile([payload], k);
    expect(a.equals(b)).toBe(false);
    expect(a.subarray(FILE_HEADER_SIZE).equals(b.subarray(FILE_HEADER_SIZE))).toBe(false);
  });

  it('密文里看不到明文', async () => {
    const k = await km();
    const secret = Buffer.from('这是一段绝对不能泄露的日记内容 SECRET-MARKER-12345');
    const file = sealFile([secret], k);
    expect(file.includes(secret)).toBe(false);
    expect(file.includes(Buffer.from('SECRET-MARKER'))).toBe(false);
    // 填充区也被加密了：不应出现大片的零。
    expect(file.subarray(FILE_HEADER_SIZE).includes(Buffer.alloc(64))).toBe(false);
  });

  it('密码错误 → BAD_PASSWORD', async () => {
    const k = await km('right password');
    const file = sealFile([Buffer.from('hello')], k);
    const header = parseFileHeader(file);
    const wrong = await deriveKeys('wrong password', header.salt, header.kdf);
    expect(codeOf(() => openFile(file, wrong))).toBe('BAD_PASSWORD');
    const right = await deriveKeys('right password', header.salt, header.kdf);
    expect(keysEqual(right, k.keys)).toBe(true);
    expect(openFile(file, right).toString()).toBe('hello');
  });

  it('密码做 NFC 规范化：组合形式不同的同一个字符得到同样的密钥', async () => {
    const salt = randomBytes(32);
    const composed = await deriveKeys(`caf${String.fromCharCode(0xe9)}-密码`, salt, FAST_KDF);
    const decomposed = await deriveKeys(`cafe${String.fromCharCode(0x301)}-密码`, salt, FAST_KDF);
    expect(keysEqual(composed, decomposed)).toBe(true);
    const other = await deriveKeys('cafe-密码', salt, FAST_KDF);
    expect(keysEqual(composed, other)).toBe(false);
  });

  it('任何一个字节被改动都能发现', async () => {
    const k = await km();
    const file = sealFile([randomBytes(5000)], k);
    const positions = [
      7, // 版本
      13, // 保留字节（参与认证）
      20, // 盐
      50, // 密钥校验值
      66, // 随机数
      78, // 图片区的长度
      FILE_HEADER_SIZE, // 密文第一个字节
      FILE_HEADER_SIZE + 2500, // 密文中间
      file.length - TAG_SIZE - 1, // 填充区
      file.length - 1, // 认证标签
    ];
    for (const pos of positions) {
      const damaged = Buffer.from(file);
      damaged[pos] = damaged[pos]! ^ 0x01;
      const code = codeOf(() => openFile(damaged, k.keys));
      expect(['CORRUPT', 'BAD_PASSWORD', 'TOO_NEW'], `位置 ${pos}`).toContain(code);
    }
    expect(openFile(file, k.keys).length).toBe(5000);
  });

  it('被截断或被追加内容的文件无法打开', async () => {
    const k = await km();
    const file = sealFile([randomBytes(100_000)], k);
    expect(codeOf(() => openFile(file.subarray(0, file.length - 1), k.keys))).toBe('CORRUPT');
    expect(codeOf(() => openFile(file.subarray(0, FILE_PAD_BLOCK), k.keys))).toBe('CORRUPT');
    expect(codeOf(() => openFile(file.subarray(0, 50), k.keys))).toBe('CORRUPT');
    expect(codeOf(() => openFile(Buffer.concat([file, Buffer.alloc(16)]), k.keys))).toBe('CORRUPT');
  });

  it('文件头记着图片区有多长；记错了，正文块就解不开', async () => {
    const k = await km();
    const file = sealFile([Buffer.from('正文')], k, 3 * FILE_PAD_BLOCK);
    expect(file.length).toBe(FILE_PAD_BLOCK); // 图片区不在里面
    expect(parseFileHeader(file).imageBytes).toBe(3 * FILE_PAD_BLOCK);
    expect(openFile(file, k.keys).toString()).toBe('正文');
    const lying = Buffer.from(file);
    lying.writeUInt32BE(2, 76);
    expect(codeOf(() => openFile(lying, k.keys))).toBe('CORRUPT');
    // 图片区再大也记得下（这里是 1 TiB）
    expect(parseFileHeader(sealFile([], k, 2 ** 40)).imageBytes).toBe(2 ** 40);
  });

  it('正文块大到打不开之前，宁可不写', async () => {
    const k = await km();
    expect(codeOf(() => sealFile([{ length: 2 ** 31 } as unknown as Buffer], k))).toBe('INVALID');
  });

  it('图片：各用各的密钥，往返一字节不差；长度填充到 64 KiB，密文看不出内容', () => {
    for (const size of [1, FILE_PAD_BLOCK - 36, FILE_PAD_BLOCK - 35, 200_000]) {
      const key = newImageKey();
      const bytes = randomBytes(size);
      const sealed = sealImage([bytes], key);
      expect(sealed.length).toBe(sealedImageSize(size));
      expect(sealed.length % FILE_PAD_BLOCK).toBe(0);
      expect(openImage(sealed, key).equals(bytes)).toBe(true);
      expect(codeOf(() => openImage(sealed, newImageKey()))).toBe('CORRUPT');
    }
    expect(sealedImageSize(FILE_PAD_BLOCK - 36)).toBe(FILE_PAD_BLOCK);
    expect(sealedImageSize(FILE_PAD_BLOCK - 35)).toBe(2 * FILE_PAD_BLOCK);
    // 分成两段传入（HEIC 原图和它的 JPEG）：接在一起
    const key = newImageKey();
    expect(openImage(sealImage([Buffer.from('原图'), Buffer.from('显示用')], key), key).toString()).toBe('原图显示用');
    const blank = sealImage([Buffer.alloc(100_000)], key);
    expect(blank.includes(Buffer.alloc(32))).toBe(false);
  });

  it('图片：任何一个字节被改动、被截断都能发现', () => {
    const key = newImageKey();
    const sealed = sealImage([randomBytes(5000)], key);
    for (const pos of [0, 11, 12, 3000, 40_000, sealed.length - 1]) {
      const damaged = Buffer.from(sealed);
      damaged[pos] = damaged[pos]! ^ 0x01;
      expect(codeOf(() => openImage(damaged, key)), `位置 ${pos}`).toBe('CORRUPT');
    }
    expect(codeOf(() => openImage(sealed.subarray(0, sealed.length - 1), key))).toBe('CORRUPT');
    expect(codeOf(() => openImage(Buffer.alloc(0), key))).toBe('CORRUPT');
  });

  it('不是日本文件 / 版本太新、太旧 / KDF 参数越界', async () => {
    const k = await km();
    expect(codeOf(() => parseFileHeader(Buffer.from('%PDF-1.7 just some other file content....')))).toBe('NOT_JOURNAL_PAD');
    expect(codeOf(() => parseFileHeader(Buffer.alloc(0)))).toBe('NOT_JOURNAL_PAD');
    const file = sealFile([Buffer.from('x')], k);
    const newer = Buffer.from(file);
    newer[7] = 3;
    expect(codeOf(() => parseFileHeader(newer))).toBe('TOO_NEW');
    const older = Buffer.from(file);
    older[7] = 1; // 图片还和正文在同一个密文块里的那种格式：说清楚是旧格式，不说成“损坏”
    expect(codeOf(() => parseFileHeader(older))).toBe('TOO_OLD');
    const hugeN = Buffer.from(file);
    hugeN[10] = 40; // 恶意文件：要求 2^40 的内存
    expect(codeOf(() => parseFileHeader(hugeN))).toBe('CORRUPT');
    const zeroR = Buffer.from(file);
    zeroR[11] = 0;
    expect(codeOf(() => parseFileHeader(zeroR))).toBe('CORRUPT');
    const bigR = Buffer.from(file);
    bigR[11] = 16; // r 最大到 8：再大就可能要求超过 1 GiB 的内存
    expect(codeOf(() => parseFileHeader(bigR))).toBe('CORRUPT');
    const edge = Buffer.from(file);
    edge[10] = 20;
    edge[11] = 8;
    edge[12] = 4;
    expect(parseFileHeader(edge).kdf).toEqual({ logN: 20, r: 8, p: 4 }); // 允许范围的上限
  });

  it('恢复日志：往返、填充、密钥隔离', async () => {
    const k = await km();
    const payload = Buffer.from(JSON.stringify({ hello: '世界', n: 42 }));
    const sealed = sealJournal(payload, k.keys);
    expect(sealed.length % JOURNAL_PAD_BLOCK).toBe(0);
    expect(openJournal(sealed, k.keys).equals(payload)).toBe(true);
    expect(sealed.includes(Buffer.from('hello'))).toBe(false);

    const other = await km('another password');
    expect(codeOf(() => openJournal(sealed, other.keys))).toBe('CORRUPT');
    // 日志密钥和文件密钥是分开的：拿文件密钥解不开日志。
    expect(codeOf(() => openJournal(sealed, { ...k.keys, journalKey: k.keys.fileKey }))).toBe('CORRUPT');
    const damaged = Buffer.from(sealed);
    damaged[40] = damaged[40]! ^ 0xff;
    expect(codeOf(() => openJournal(damaged, k.keys))).toBe('CORRUPT');
    expect(codeOf(() => openJournal(Buffer.from('not a journal'), k.keys))).toBe('CORRUPT');
  });
});
