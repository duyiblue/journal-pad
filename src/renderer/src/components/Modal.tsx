import { X } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useT } from '../i18n';
import { imeKey } from '../ime';
import { ignoreSecondClick } from '../secondClick';

/** 第一个对话框打开之前，焦点在页面的哪里。全部对话框关掉之后放回去。 */
let focusBeforeDialogs: HTMLElement | null = null;

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]';

/**
 * 模态对话框。打开期间，后面的页面是“惰性”的（App.tsx 给它加了 inert）：点不到、Tab 不到，
 * 键盘输入也不会落到后面的文章里——焦点一定在对话框之内。
 */
export function Modal(props: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose?: () => void;
  /**
   * 点对话框外面也关掉。给关了不会丢什么的对话框用：只看不填的，或者改了立即生效的。
   * 填好了才提交、要用户做决定的不用：不能因为点歪了一下，就丢掉填到一半的内容。
   */
  closeOnOutsideClick?: boolean;
  width?: number;
  testId?: string;
}): React.JSX.Element {
  const { onClose } = props;
  const t = useT();
  const boxRef = useRef<HTMLDivElement>(null);

  // 在渲染阶段记下焦点原来的位置（早于对话框里的 autoFocus，也早于后面的页面变成惰性）。
  useState(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !active.closest('.modal-overlay')) {
      focusBeforeDialogs = active;
    }
    return null;
  });

  useEffect(() => {
    const box = boxRef.current;
    // 对话框里没有自己要焦点的控件时，让对话框本身拿到焦点。
    if (box && !box.contains(document.activeElement)) box.focus();
    return () => {
      // 只是换成了另一个对话框：焦点先不还。
      if (document.querySelector('.modal-overlay')) return;
      const back = focusBeforeDialogs;
      focusBeforeDialogs = null;
      if (back?.isConnected) back.focus();
    };
  }, []);

  // 对话框一出来、一收起，指针底下的东西就换了：双击的第二下不算
  useEffect(() => {
    ignoreSecondClick();
    return ignoreSecondClick;
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !imeKey(e)) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Tab 只在对话框里面转。 */
  const onTab = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    const box = boxRef.current;
    if (!box) return;
    const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled') && el.offsetParent !== null,
    );
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!first || !last) {
      e.preventDefault();
      box.focus();
    } else if (e.shiftKey ? active === first || active === box : active === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };

  return (
    <div className="modal-overlay" onKeyDown={onTab}>
      {/* 外面这一片单独是一个元素：按下和松开都在它上面，浏览器才算点了它。在对话框里按住、拖到外面才松开的（或者反过来）不算。 */}
      {props.closeOnOutsideClick && <div className="modal-outside" onClick={onClose} />}
      <div
        className="modal"
        ref={boxRef}
        tabIndex={-1}
        style={{ width: props.width ?? 440 }}
        role="dialog"
        aria-modal="true"
        data-testid={props.testId}
      >
        <div className="modal-head">
          <h2>{props.title}</h2>
          {onClose && (
            <button className="icon-btn subtle" onClick={onClose} title={t.common.close}>
              <X size={16} />
            </button>
          )}
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}
