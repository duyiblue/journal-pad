import { useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { controller } from '../editor/controller';
import { useT } from '../i18n';

/** 离光标、离编辑区左右边缘至少这么远。 */
const GAP = 6;

/**
 * 刚粘贴完，光标下面的两个按钮：纯文本、带格式（规则见 editor/paste.ts）。点一下，粘贴的内容就在原处换；接着写就没有了。
 * 它浮在正文上面，不在正文里面：光标旁边多一个元素，输入法组字时会出岔子。焦点一直留在正文里，离开正文时不显示。
 */
export function PasteOptions(): React.JSX.Element | null {
  const t = useT();
  const { paste, editable, focused } = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const pasted = editable && focused ? paste : null;
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const box = ref.current;
    const area = box?.parentElement; // 能滚动的编辑区：跟着正文一起滚，不跟着纸面缩放
    if (!box || !area) return;
    const place = (): void => {
      const caret = controller.caretBox();
      const { left, top } = area.getBoundingClientRect();
      const x = Math.min(caret.left - left, area.clientWidth - box.offsetWidth - GAP);
      box.style.left = `${Math.max(GAP, x)}px`;
      box.style.top = `${caret.bottom - top + area.scrollTop + GAP}px`;
    };
    place();
    box.scrollIntoView({ block: 'nearest' });
    // 正文没变，光标的位置也会变：窗口宽窄、缩放、上面的图片刚显示出来
    const observer = new ResizeObserver(place);
    observer.observe(area);
    observer.observe(controller.host);
    return () => observer.disconnect();
  }, [pasted]);

  if (!pasted) return null;
  const { style } = pasted;
  const { label, plain, plainTip, rich, richTip } = t.paste;
  return (
    <div className="paste-options" ref={ref} role="group" aria-label={label} onMouseDown={(e) => e.preventDefault()} data-testid="paste-options">
      <button className={style === 'plain' ? 'on' : ''} aria-pressed={style === 'plain'} title={plainTip} onClick={() => controller.setPasteStyle('plain')} data-testid="paste-plain">
        {plain}
      </button>
      <button className={style === 'rich' ? 'on' : ''} aria-pressed={style === 'rich'} title={richTip} onClick={() => controller.setPasteStyle('rich')} data-testid="paste-rich">
        {rich}
      </button>
    </div>
  );
}
