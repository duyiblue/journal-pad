import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { inNativeField } from '../fieldHistory';
import { imeKey } from '../ime';

/** 浮层离它所在区域的左右边缘至少这么远。 */
const EDGE = 8;

/** 浮层在水平方向上不能超出的范围：从它的按钮往上找，最近的那个会把它裁掉（或因此能横向滚动）的元素；没有就是整个窗口。 */
function clipperOf(wrap: HTMLElement | null): HTMLElement {
  for (let p = wrap; p; p = p.parentElement) {
    if (getComputedStyle(p).overflowX !== 'visible') return p;
  }
  return document.documentElement;
}

/**
 * 简单的下拉浮层：点按钮展开，点外面或按 Esc 收起。
 *
 * 浮层和按钮的左边对齐。编辑区窄的时候这样会伸到编辑区外面去（被裁掉一截），
 * 所以展开时、以及之后所在区域变宽变窄时都量一下：伸出去多少，就往回挪多少。
 */
export function Popover(props: {
  button: (state: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  className?: string;
  onOpen?: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  /** 展开之前，所在区域横向滚动到了哪里。 */
  const scrolledBefore = useRef(0);
  const { onOpen } = props;

  useLayoutEffect(() => {
    const pop = popRef.current;
    if (!open || !pop) return;
    const within = clipperOf(wrapRef.current);
    // 浮层刚出来、还没挪好的那一下如果伸到了外面，里面自动获得焦点的输入框会让这块区域横着滚动一点
    //（整页跟着往旁边跳）：滚回原处，再把浮层挪进来。这些都发生在画出来之前。
    if (within.scrollLeft !== scrolledBefore.current) within.scrollLeft = scrolledBefore.current;
    // 现在挪了多少。再量的时候不把浮层先放回原位（那会让这块区域的横向滚动条一出一没），而是从量到的位置里把它减掉。
    let shift = 0;
    const place = (): void => {
      const box = pop.getBoundingClientRect();
      const bounds = within.getBoundingClientRect();
      const left = bounds.left + within.clientLeft + EDGE;
      const right = bounds.left + within.clientLeft + within.clientWidth - EDGE;
      // 不挪的话它在哪儿。纸面可以缩放，但有浮层的两处（工具栏、标题下面那一行）都保持原大小，所以量出来多少就是多少。
      const natural = { left: box.left - shift, right: box.right - shift };
      // 右边伸出去了就往左挪，但不挪过左边界；左边伸出去了就往右挪，同样不挪过右边界。
      let next = 0;
      if (natural.right > right) next = -Math.min(natural.right - right, Math.max(0, natural.left - left));
      else if (natural.left < left) next = Math.min(left - natural.left, Math.max(0, right - natural.right));
      if (next === shift) return;
      shift = next;
      pop.style.translate = next === 0 ? '' : `${next}px`;
    };
    place();
    // 之后这块区域变宽变窄（窗口大小变了）、浮层自己变大变小，都再量一次。
    // 看的是外框（border-box）：浮层伸出去的那一下，这块区域会冒出滚动条、里面能用的地方变小，挪回来又恢复——
    // 要是这也算“大小变了”，就成了自己触发自己（浏览器会为此报错）。
    const observer = new ResizeObserver(place);
    observer.observe(within, { box: 'border-box' });
    observer.observe(pop, { box: 'border-box' });
    return () => observer.disconnect();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: Event): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    // 光标去了外面的输入框也一样（按 ⌘N 是新文章的标题，⌘F 是查找框）：浮层还开着的话，点里面的一项，改的就是看不见光标的正文。
    // 焦点回到正文不算：切到别的软件再回来也会这样
    const onFocus = (e: FocusEvent): void => {
      if (inNativeField()) onDown(e);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !imeKey(e)) {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('focusin', onFocus);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const toggle = (): void => {
    if (!open) scrolledBefore.current = clipperOf(wrapRef.current).scrollLeft;
    setOpen((v) => {
      if (!v) onOpen?.();
      return !v;
    });
  };

  return (
    <div className={`popover-wrap ${props.className ?? ''}`} ref={wrapRef}>
      {props.button({ open, toggle })}
      {open && (
        <div className="popover" ref={popRef}>
          {props.children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}
