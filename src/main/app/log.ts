/**
 * 本机诊断日志。
 *
 * 原则：日志里绝不出现任何文章内容、标题、标签、密码或文件路径。
 * 只记录“什么时候、哪个环节、哪类错误、调用栈（函数名 + 源文件名 + 行号）”。
 * 普通异常的 message 可能夹带数据片段（例如 JSON 解析错误会引用原文），所以一律不记。
 */

import { appendFile, mkdir, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { JournalPadError } from '../../shared/errors';

const MAX_LOG_BYTES = 512 * 1024;

let logFile = '';
let queue: Promise<void> = Promise.resolve();

export function initLog(dir: string): void {
  logFile = join(dir, 'journal-pad.log');
  queue = queue.then(() => mkdir(dir, { recursive: true, mode: 0o700 }).then(() => undefined)).catch(() => undefined);
}

/** 只保留调用栈里的 “at …” 行，并把绝对路径缩成文件名。 */
export function scrubStack(stack: unknown): string {
  if (typeof stack !== 'string') return '';
  return stack
    .split('\n')
    .filter((line) => /^\s*at /.test(line))
    .slice(0, 14)
    .map((line) =>
      line
        .trim()
        .replace(/(?:file:\/\/|app:\/\/)?[^\s()]*[\\/]([^\\/\s():]+:\d+:\d+)/g, '$1')
        .slice(0, 160),
    )
    .join(' | ');
}

export function describeError(err: unknown): string {
  if (err instanceof JournalPadError) return `JournalPadError[${err.code}]`;
  const e = err as { name?: unknown; code?: unknown; stack?: unknown } | null;
  const name = typeof e?.name === 'string' && /^[A-Za-z]{1,40}$/.test(e.name) ? e.name : 'Error';
  const code = typeof e?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(e.code) ? ` code=${e.code}` : '';
  return `${name}${code} ${scrubStack(e?.stack)}`.trim();
}

function write(level: string, where: string, detail: string): void {
  if (!logFile) return;
  const line = `${new Date().toISOString()} ${level} ${where}${detail ? ` ${detail}` : ''}\n`;
  queue = queue
    .then(async () => {
      try {
        if ((await stat(logFile)).size > MAX_LOG_BYTES) await rename(logFile, `${logFile}.1`);
      } catch {
        /* 文件还不存在 */
      }
      await appendFile(logFile, line, { mode: 0o600 });
    })
    .catch(() => undefined);
}

export function logInfo(where: string, detail = ''): void {
  write('INFO ', where, detail);
}

export function logWarn(where: string, detail = ''): void {
  write('WARN ', where, detail);
}

export function logError(where: string, err: unknown): void {
  write('ERROR', where, describeError(err));
}

export function flushLog(): Promise<void> {
  return queue;
}
