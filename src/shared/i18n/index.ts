/**
 * 界面语言。软件里写好了中文、英文两套文案（zh.ts、en.ts），两套都编译进程序：装上就都有，换语言不需要下载或重装。
 *
 * 用法：主进程和界面里凡是要给人看的文字，一律从 t() 取，例如 t().menu.save、t().errors.badPassword；
 * 带参数的文案是函数，例如 t().list.count(3)。React 组件里用 renderer/src/i18n.tsx 的 useT()，换语言时会自动重画。
 *
 * 选的是哪种语言记在本机的 config.json 里（每台电脑第一次打开时选一次，之后可以在菜单“视图 › 语言”里改）。
 * 主进程和每个窗口各有一份“当前语言”，换语言时由主进程通知所有窗口（见 main/app/menu.ts 的 applyLanguage）。
 *
 * 新增文案：先在 zh.ts 里加，再在 en.ts 里加同名的一项——类型要求两边逐项对应，少一项、多一项、参数不一样都编译不过；
 * tests/unit/i18n.test.ts 另外检查英文里没有混进中文、带参数的文案两边都能正常生成，以及源码里没有漏网的中文文案。
 */

import { en } from './en';
import { zh, type Messages } from './zh';

export type { Messages };
export type { HelpParams, HelpSection, NamedSize, NameKind } from './types';

export type Lang = 'zh' | 'en';

/** 软件支持的全部语言（语言选择页、菜单按这个顺序列出）。 */
export const LANGS: readonly Lang[] = ['zh', 'en'];

/** 每种语言用它自己的文字写的名字（不随界面语言变化）。 */
export const LANGUAGE_NAMES: Record<Lang, string> = { zh: zh.language.name, en: en.language.name };

/** 网页的 lang 属性。 */
export const HTML_LANG: Record<Lang, string> = { zh: 'zh-CN', en: 'en' };

const CATALOGS: Record<Lang, Messages> = { zh, en };

export function isLang(value: unknown): value is Lang {
  return typeof value === 'string' && (LANGS as readonly string[]).includes(value);
}

/**
 * 还没选过语言时，按系统的语言偏好猜一个（只用来决定语言选择页上默认选中哪一个、菜单先用哪种语言）。
 * locales 是系统偏好的语言列表，例如 ['zh-Hans-CN', 'en-US']：取第一个认得的；都不认得就用英文。
 */
export function guessLang(locales: readonly string[]): Lang {
  for (const locale of locales) {
    const tag = locale.toLowerCase();
    if (tag === 'zh' || tag.startsWith('zh-') || tag.startsWith('zh_')) return 'zh';
    if (tag === 'en' || tag.startsWith('en-') || tag.startsWith('en_')) return 'en';
  }
  return 'en';
}

let current: Lang = 'zh';
const listeners = new Set<() => void>();

export function getLang(): Lang {
  return current;
}

/** 换语言。只换这个进程（这个窗口）里的；记到配置里、通知别的窗口是主进程的事。 */
export function setLang(lang: Lang): void {
  if (!isLang(lang) || lang === current) return;
  current = lang;
  for (const fn of [...listeners]) fn();
}

/** 语言变了就调用 fn。返回取消订阅的函数（形状正好符合 React 的 useSyncExternalStore）。 */
export function onLangChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 当前语言的全部文案。 */
export function t(): Messages {
  return CATALOGS[current];
}

/** 指定语言的全部文案（语言选择页要同时显示两种语言）。 */
export function catalog(lang: Lang): Messages {
  return CATALOGS[lang];
}

/**
 * 菜单里“语言”那一项的名字：当前语言的“语言”一词，括号里跟着其他语言的，
 * 例如“语言（Language）”“Language (语言)”——选错了语言、看不懂眼前这种文字的人也认得出它。
 */
export function languageMenuLabel(): string {
  const others = LANGS.filter((lang) => lang !== current)
    .map((lang) => CATALOGS[lang].language.word)
    .join(' / ');
  return t().language.menu(others);
}
