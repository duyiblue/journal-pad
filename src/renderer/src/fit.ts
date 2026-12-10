/**
 * 地方不够时的两种让步。中栏、编辑区都可以被拖得很窄，窄到放不下完整的控件时，换一种紧凑的样子，而不是被裁掉一截。
 *
 * - useTightWhenOverflowing：一排控件放不下时给它标上 data-tight，怎么个紧凑法由样式表决定
 *   （列表上方那一排：“新建文章”只留图标）。
 * - useFittingPlaceholder：输入框里的提示文字放不下时，换成短的那一句。
 *
 * 放不放得下都是当场量出来的，不靠写死的宽度：两种语言的文字长短不同，各个系统的字体也不一样宽。
 */

import { useLayoutEffect, useState, type RefObject } from 'react';

/**
 * 一排控件放不下时换成紧凑的样子：给这一排加上 data-tight 属性。
 *
 * 怎么知道放不下：先按完整的样子排一次，看这一排有没有被撑破，撑破了才加上。
 * 两步都在这一帧画出来之前做完，屏幕上看不到中间状态。这一排变宽变窄时重新量；
 * 里面的文字换了（换语言、换了一组按钮）时，靠 deps 变化重新量。
 */
export function useTightWhenOverflowing(ref: RefObject<HTMLElement | null>, deps: readonly unknown[]): void {
  useLayoutEffect(() => {
    const row = ref.current;
    if (!row) return;
    const fit = (): void => {
      row.removeAttribute('data-tight');
      if (row.scrollWidth > row.clientWidth) row.setAttribute('data-tight', '');
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(row);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

/** 量文字宽度用的画布（不显示在页面上）。 */
let ruler: CanvasRenderingContext2D | null = null;

/** text 用 style 里的字体写出来有多宽。 */
function textWidth(text: string, style: CSSStyleDeclaration): number {
  ruler ??= document.createElement('canvas').getContext('2d');
  if (!ruler) return 0;
  ruler.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  ruler.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
  return ruler.measureText(text).width;
}

/**
 * 输入框里的提示文字：放得下就用完整的那一句（full），放不下换成短的（short）。
 * 输入框变宽变窄（拖分隔线、改窗口大小）或者换了语言，都会重新量。
 */
export function useFittingPlaceholder(ref: RefObject<HTMLInputElement | null>, full: string, short: string): string {
  const [fits, setFits] = useState(true);
  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    const measure = (): void => {
      const style = getComputedStyle(input);
      const room = input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      // 差不到一个像素不算放不下
      setFits(textWidth(full, style) <= room + 0.5);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(input);
    return () => observer.disconnect();
  }, [ref, full]);
  return fits ? full : short;
}
