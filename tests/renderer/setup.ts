/**
 * 界面逻辑测试的运行环境。
 *
 * 这些测试不启动浏览器，也不渲染组件：只把 actions / store / 编辑器控制器这几层“有流程的逻辑”
 * 原样跑起来，对面接一个假的主进程（见 harness.ts）。所以这里只需要补上它们碰得到的那一点全局对象。
 */

const g = globalThis as unknown as Record<string, unknown>;

g.window = g;
g.document = {
  createElement: () => ({ className: '', style: {}, remove() {}, appendChild() {} }),
  documentElement: { style: {} },
  activeElement: null,
  addEventListener() {},
  querySelector: () => null,
};
g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(Date.now()), 0);
g.HTMLInputElement = class {};
g.HTMLTextAreaElement = class {};
g.HTMLSelectElement = class {};

/** 当前这次测试用的假主进程；每次 bootRenderer() 都会换一个新的。 */
g.__jpMain = null;

interface BridgeImpl {
  invoke(method: string, args: unknown[]): Promise<unknown>;
  on(event: string, listener: (payload: unknown) => void): () => void;
  flushDone(token: number, unsynced: boolean): void;
}
const impl = (): BridgeImpl => g.__jpMain as BridgeImpl;

// preload 暴露给页面的那个对象。页面代码在加载时就会把它存起来，所以这里放一个固定的转发器。
g.journalPad = {
  invoke: (method: string, args: unknown[]) => impl().invoke(method, args),
  on: (event: string, listener: (payload: unknown) => void) => impl().on(event, listener),
  flushDone: (token: number, unsynced: boolean) => impl().flushDone(token, unsynced),
};
