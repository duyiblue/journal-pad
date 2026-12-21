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

/**
 * 量图片大小用的 <img>（见 editor/images.ts 的 measureImage）。这里不真的解码：图片一律当作 __jpImageSize 那么大；
 * 测试把它设成 null，就是“这张图片读不出来”。__jpImageDecode 不是 null 时，解码要等它（模拟一张很大、解得很慢的图片）。
 */
g.__jpImageSize = { width: 640, height: 480 };
g.__jpImageDecode = null;
g.Image = class {
  src = '';
  naturalWidth = 0;
  naturalHeight = 0;
  async decode(): Promise<void> {
    await (g.__jpImageDecode as Promise<void> | null);
    const size = g.__jpImageSize as { width: number; height: number } | null;
    if (!size) throw new Error('cannot decode');
    this.naturalWidth = size.width;
    this.naturalHeight = size.height;
  }
};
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
