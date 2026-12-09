import { FilePlus2, FolderOpen, Languages, LockKeyhole, X } from 'lucide-react';
import { FILE_EXTENSION } from '../../../shared/brand';
import { HTML_LANG, LANGS, LANGUAGE_NAMES } from '../../../shared/i18n';
import { formatInstant } from '../../../shared/time';
import { chooseLanguage, removeRecent } from '../actions';
import { api } from '../api';
import { useLang, useT } from '../i18n';
import { useStore } from '../store';

function shortenPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export function Welcome(): React.JSX.Element {
  const t = useT();
  const lang = useLang();
  const recent = useStore((s) => s.recentFiles);
  const version = useStore((s) => s.appVersion);

  return (
    <div className="welcome">
      <div className="welcome-card">
        <div className="welcome-brand">
          <div className="welcome-logo">
            <LockKeyhole size={30} strokeWidth={1.6} />
          </div>
          <div>
            <h1>{t.app.name}</h1>
            <p>{t.app.tagline}</p>
          </div>
        </div>

        <div className="welcome-actions">
          <button className="welcome-action" data-testid="welcome-new" onClick={() => void api.startNewFile()}>
            <FilePlus2 size={22} strokeWidth={1.6} />
            <span>
              <strong>{t.welcome.newFile}</strong>
              <em>{t.welcome.newFileHint}</em>
            </span>
          </button>
          <button className="welcome-action" data-testid="welcome-open" onClick={() => void api.startOpenFile()}>
            <FolderOpen size={22} strokeWidth={1.6} />
            <span>
              <strong>{t.welcome.openFile}</strong>
              <em>{t.welcome.openFileHint(FILE_EXTENSION)}</em>
            </span>
          </button>
        </div>

        {recent.length > 0 && (
          <div className="welcome-recent">
            <h2>{t.welcome.recent}</h2>
            <ul>
              {recent.map((r) => (
                <li key={r.path}>
                  <button className="recent-item" onClick={() => void api.startOpenFile(r.path)} title={r.path}>
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-path">{shortenPath(r.path)}</span>
                    <span className="recent-time">{r.openedAt ? formatInstant(r.openedAt) : ''}</span>
                  </button>
                  <button className="icon-btn subtle" title={t.welcome.removeRecent} onClick={() => void removeRecent(r.path)}>
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="welcome-foot">
        <span>{t.welcome.footer(version)}</span>
        {/* 换界面语言（菜单“视图 › 语言”里也能换）。按钮上写的是那种语言自己的名字。 */}
        {LANGS.filter((other) => other !== lang).map((other) => (
          <button
            key={other}
            className="link welcome-lang"
            lang={HTML_LANG[other]}
            title={t.language.switchTitle}
            data-testid={`switch-language-${other}`}
            onClick={() => void chooseLanguage(other)}
          >
            <Languages size={13} />
            {LANGUAGE_NAMES[other]}
          </button>
        ))}
      </div>
    </div>
  );
}
