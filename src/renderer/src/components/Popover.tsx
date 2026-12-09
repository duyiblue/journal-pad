import { useEffect, useRef, useState, type ReactNode } from 'react';
import { imeKey } from '../ime';

/**
 * 简单的下拉浮层：点按钮展开，点外面或按 Esc 收起。
 * keepFocus 为真时，点按钮和浮层里的条目都不会抢走编辑器的焦点（工具栏用）。
 */
export function Popover(props: {
  button: (state: { open: boolean; toggle: () => void }) => ReactNode;
  children: (close: () => void) => ReactNode;
  align?: 'left' | 'right';
  className?: string;
  onOpen?: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const { onOpen } = props;

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent): void => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !imeKey(e)) {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const toggle = (): void => {
    setOpen((v) => {
      if (!v) onOpen?.();
      return !v;
    });
  };

  return (
    <div className={`popover-wrap ${props.className ?? ''}`} ref={wrapRef}>
      {props.button({ open, toggle })}
      {open && <div className={`popover ${props.align === 'right' ? 'right' : ''}`}>{props.children(() => setOpen(false))}</div>}
    </div>
  );
}
