/**
 * 主进程这一侧的界面语言：启动时用哪一种。
 *
 * 选定的语言记在 config.json 里（每台电脑第一次打开时由用户选，见界面的语言选择页）。
 * 还没选过的时候，菜单和系统对话框先按系统的语言偏好猜一种；用户一选，就换成他选的（见 menu.ts 的 applyLanguage）。
 *
 * 另有一处只能在启动时定：Chromium 自己画的控件（日期、时间输入框；弹出的日历是界面自己画的）用的语言，
 * 由启动参数 --lang 决定（见 index.ts）。运行中换了语言，它们要到下次启动才跟着换。
 */

import { app } from 'electron';
import { guessLang, type Lang } from '../../shared/i18n';
import type { AppConfig } from './config';

/** 按系统的语言偏好猜的界面语言。 */
export function systemLanguage(): Lang {
  let locales: string[] = [];
  try {
    locales = app.getPreferredSystemLanguages();
  } catch {
    /* 取不到就看下面的 */
  }
  return guessLang(locales.length > 0 ? locales : [app.getLocale()]);
}

/** 传给 Chromium 的 --lang（决定日期、时间输入框的显示格式）。 */
export function chromiumLocale(lang: Lang): string {
  return lang === 'zh' ? 'zh-CN' : 'en-US';
}

/** 这次启动时主进程用哪种语言：选过的就用选过的，没选过就先按系统猜。 */
export function startupLanguage(config: AppConfig): Lang {
  return config.language ?? systemLanguage();
}
