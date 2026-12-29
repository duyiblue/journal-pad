/**
 * 点一下就让指针底下的东西换掉的（收起日历，出来或者收起一个对话框）：习惯双击的人，第二下会落在新露出来的东西上。
 * 那一下不是冲着它去的，不算；一直到另外点一下为止。
 *
 * “另外点一下”不能只看 mousedown：有的东西按下时就不让浏览器再发它了（栏与栏之间的分隔线），那里先来的是 click。
 */
export function ignoreSecondClick(): void {
  const waiting = new AbortController();
  const listener = (e: MouseEvent): void => {
    if (e.detail > 1) {
      e.preventDefault();
      e.stopPropagation();
    } else waiting.abort();
  };
  for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) window.addEventListener(type, listener, { capture: true, signal: waiting.signal });
}
