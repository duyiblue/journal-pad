/**
 * 界面里用文案的两样小工具（文案本身见 src/shared/i18n）。
 *
 * - useT()：组件里取当前语言的文案。语言一换，用到它的组件就重画——包括用 memo 包起来、
 *   父组件没有重画的那些，所以凡是显示文字的组件都要自己调用它，而不是靠父组件传下来。
 * - <Rich text="…" />：把文案里的简单标记画出来：**加粗**、[[按键]]、`代码`。
 *   只用在文案自己的文字上（里面可以拼进数字、时间、快捷键）；文件名、标题这类用户写的东西不要拼进去。
 */

import { Fragment, useSyncExternalStore, type ReactNode } from 'react';
import { catalog, getLang, HTML_LANG, onLangChange, type Lang, type Messages } from '../../shared/i18n';

export function useLang(): Lang {
  return useSyncExternalStore(onLangChange, getLang);
}

export function useT(): Messages {
  return catalog(useLang());
}

/** 网页的 lang 属性跟着界面语言（读屏软件用它决定怎么念）。 */
export function applyDocumentLang(lang: Lang): void {
  if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = HTML_LANG[lang];
}

const TOKEN = /(\*\*[^*]+\*\*|\[\[[^\]]+\]\]|`[^`]+`)/;

export function Rich({ text }: { text: string }): React.JSX.Element {
  const parts: ReactNode[] = text.split(TOKEN).map((part, i) => {
    if (i % 2 === 0) return part; // 普通文字
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>;
    if (part.startsWith('[[')) return <kbd key={i}>{part.slice(2, -2)}</kbd>;
    return <code key={i}>{part.slice(1, -1)}</code>;
  });
  return <Fragment>{parts}</Fragment>;
}
