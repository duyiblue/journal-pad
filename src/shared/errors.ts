/** 贯穿主进程与渲染进程的错误类型。 */

export type ErrorCode =
  | 'NOT_JOURNAL_PAD' // 不是日本文件
  | 'TOO_NEW' // 由更新版本的软件创建
  | 'CORRUPT' // 文件损坏或被篡改
  | 'BAD_PASSWORD' // 密码错误
  | 'WEAK_PASSWORD' // 密码不符合最低要求
  | 'IO' // 读写磁盘失败
  | 'EXTERNAL_CHANGE' // 文件在磁盘上被别的程序改动过
  | 'FILE_MISSING' // 文件已不在原位置
  | 'ALREADY_OPEN' // 该文件已在另一个窗口打开
  | 'INVALID' // 参数不合法
  | 'NOT_FOUND' // 找不到对象
  | 'NO_SESSION' // 当前窗口没有打开文件
  | 'CANCELLED' // 用户取消
  | 'INTERNAL';

export class JournalPadError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'JournalPadError';
    this.code = code;
  }
}

export interface ErrorInfo {
  code: ErrorCode;
  message: string;
}

export function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof JournalPadError) return { code: err.code, message: err.message };
  const anyErr = err as { code?: unknown; message?: unknown } | null;
  // Node 的文件系统错误：只保留错误码，避免把路径以外的细节带出去。
  if (anyErr && typeof anyErr.code === 'string' && /^E[A-Z0-9_]+$/.test(anyErr.code)) {
    return { code: 'IO', message: describeFsError(anyErr.code) };
  }
  return { code: 'INTERNAL', message: '内部错误' };
}

export function describeFsError(code: string): string {
  switch (code) {
    case 'ENOENT':
      return '文件或文件夹不存在';
    case 'EACCES':
    case 'EPERM':
      return '没有读写权限';
    case 'ENOSPC':
      return '磁盘空间不足';
    case 'EROFS':
      return '磁盘是只读的';
    case 'EBUSY':
      return '文件正被其他程序占用';
    case 'EISDIR':
      return '目标是一个文件夹';
    case 'EEXIST':
      return '文件已存在';
    default:
      return `磁盘读写失败（${code}）`;
  }
}
