import { LockKeyhole } from 'lucide-react';
import { APP_NAME, APP_NAME_EN } from '../../../shared/brand';
import { catalog, HTML_LANG, LANGS, LANGUAGE_NAMES } from '../../../shared/i18n';
import { chooseLanguage } from '../actions';
import { useStore } from '../store';

/**
 * 语言选择页：这台电脑上第一次打开时显示，选过之后就不再出现（选择记在本机配置里，可以在菜单“视图 › 语言”里改）。
 * 页面上的文字每种语言各写一遍：这时还不知道用户看得懂哪一种。默认选中按系统语言猜的那一种，直接按回车就是它。
 */
export function LanguagePicker(): React.JSX.Element {
  const suggested = useStore((s) => s.systemLanguage);
  return (
    <div className="welcome language-picker" data-testid="language-picker">
      <div className="welcome-card">
        <div className="welcome-brand">
          <div className="welcome-logo">
            <LockKeyhole size={30} strokeWidth={1.6} />
          </div>
          <div>
            <h1>
              <span lang={HTML_LANG.zh}>{APP_NAME}</span>
              <span className="picker-name-en" lang={HTML_LANG.en}>
                {APP_NAME_EN}
              </span>
            </h1>
            {LANGS.map((lang) => (
              <p key={lang} lang={HTML_LANG[lang]}>
                {catalog(lang).language.pickerPrompt}
              </p>
            ))}
          </div>
        </div>

        <div className="welcome-actions" role="group">
          {LANGS.map((lang) => (
            <button
              key={lang}
              className="welcome-action picker-option"
              lang={HTML_LANG[lang]}
              autoFocus={lang === suggested}
              data-testid={`pick-language-${lang}`}
              onClick={() => void chooseLanguage(lang)}
            >
              <span>
                <strong>{LANGUAGE_NAMES[lang]}</strong>
                <em>{catalog(lang).language.pickerButton}</em>
              </span>
            </button>
          ))}
        </div>

        <div className="picker-note">
          {LANGS.map((lang) => (
            <p key={lang} lang={HTML_LANG[lang]}>
              {catalog(lang).language.pickerNote}
            </p>
          ))}
        </div>
      </div>
    </div>
  );
}
