import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FileSession, SessionEnv } from '../../src/main/fileSession';
import { decodePayload, sealedLength } from '../../src/main/storage/codec';
import type { KdfParams } from '../../src/main/storage/container';
import { Vault, type SaveContent } from '../../src/main/vault';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';

/** 测试里用很低的 KDF 强度，否则每次派生密钥都要半秒。 */
export const FAST_KDF: KdfParams = { logN: 10, r: 8, p: 1 };

/** 一段文字（和编辑器存下来的一样，写明默认对齐状态）。 */
export function para(text: string): DocJson {
  const attrs = { textAlign: DEFAULT_ALIGN };
  return text ? { type: 'paragraph', attrs, content: [{ type: 'text', text }] } : { type: 'paragraph', attrs };
}

export function doc(...paragraphs: string[]): DocJson {
  return { type: 'doc', content: paragraphs.length ? paragraphs.map(para) : [para('')] };
}

/** 一版要保存的内容写成 payload（不经过磁盘）。图片一张挨着一张摆。 */
export function payloadOf(content: SaveContent): Buffer {
  const at = new Map<string, number>();
  let end = 0;
  for (const image of content.images) {
    at.set(image.id, end);
    end += sealedLength(image);
  }
  return Buffer.concat(content.build(at).parts);
}

/** 从 payload 重建 Vault（不经过磁盘）。图片区有多长不在 payload 里，这里当作足够长。 */
export function vaultOf(payload: Buffer): Vault {
  const { index, blobArea } = decodePayload(payload, 2 ** 40);
  return Vault.fromIndex(index, blobArea);
}

/**
 * 假装程序在这里崩溃：什么都不收拾，磁盘上的东西原样留着。只做系统会替崩溃的进程做的事：关掉它开着的文件。
 * （直接丢开这个对象不行：在同一个进程里，它还算“开着”，它的恢复日志就不会被当成崩溃留下的。）
 */
export async function crash(session: FileSession): Promise<void> {
  await session.idle();
  await (session as unknown as { release(): Promise<void> }).release();
}

export interface TempEnv {
  dir: string;
  env: SessionEnv;
  /** 可手动拨动的时钟。 */
  clock: { now: number };
  file: (name?: string) => string;
  cleanup: () => Promise<void>;
}

export async function makeTempEnv(): Promise<TempEnv> {
  // 取真实路径（macOS 上临时目录是个符号链接）：会话里记的路径总是解开符号链接之后的。
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'journal-pad-test-')));
  const clock = { now: Date.UTC(2026, 11, 8, 12, 0, 0) };
  const env: SessionEnv = {
    recoveryDir: join(dir, 'app', 'recovery'),
    backupRoot: join(dir, 'app', 'backups'),
    appVersion: 'test',
    kdf: FAST_KDF,
    now: () => clock.now,
    journalDelayMs: 5,
    journalMaxWaitMs: 20,
  };
  return {
    dir,
    env,
    clock,
    file: (name = 'diary.jp') => join(dir, name),
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}
