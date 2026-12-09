/** 渲染进程访问主进程的唯一入口。 */

import type { Bridge, RendererApi } from '../../shared/api';
import type { ErrorCode, ErrorInfo } from '../../shared/errors';
import { t } from '../../shared/i18n';

declare global {
  interface Window {
    journalPad: Bridge;
  }
}

export class ApiError extends Error {
  readonly code: ErrorCode;
  constructor(info: ErrorInfo) {
    super(info.message);
    this.name = 'ApiError';
    this.code = info.code;
  }
}

export function errorCode(err: unknown): ErrorCode | null {
  return err instanceof ApiError ? err.code : null;
}

export function errorMessage(err: unknown): string {
  return err instanceof ApiError ? err.message : t().errors.unexpected;
}

export const bridge: Bridge = window.journalPad;

export const api = new Proxy({} as RendererApi, {
  get(_target, method: string) {
    return async (...args: unknown[]): Promise<unknown> => {
      const result = await bridge.invoke(method, args);
      if (result.ok) return result.value;
      throw new ApiError(result.error);
    };
  },
});

/** 把界面里发生的错误记到本机日志。只传错误类别和调用栈，不传任何内容。 */
export function reportError(source: string, err: unknown): void {
  try {
    const e = err as { name?: unknown; stack?: unknown } | null;
    void api
      .reportError({
        source,
        name: typeof e?.name === 'string' ? e.name : 'Error',
        stack: typeof e?.stack === 'string' ? e.stack : '',
      })
      .catch(() => undefined);
  } catch {
    /* 上报本身出错就算了 */
  }
}
