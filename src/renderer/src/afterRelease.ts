/**
 * 点了别处就收起来的东西（正在写的批注、正在标的时间），鼠标还按着的时候先别收，等它松开：
 * 一收起来，下面的东西就往上移，松手时指针已经不在按下的地方，那一下会点空，或者选中一截字。
 */
export function afterRelease(close: () => void): void {
  if (!document.querySelector(':active')) return close();
  const waiting = new AbortController();
  const released = (): void => {
    waiting.abort();
    setTimeout(close); // 这一下的 click 先轮到它自己的按钮
  };
  for (const type of ['pointerup', 'pointercancel'] as const) window.addEventListener(type, released, { capture: true, signal: waiting.signal });
}
