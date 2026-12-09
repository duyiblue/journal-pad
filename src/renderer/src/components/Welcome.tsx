import { FilePlus2, FolderOpen, LockKeyhole, X } from 'lucide-react';
import { APP_NAME, FILE_EXTENSION } from '../../../shared/brand';
import { formatInstant } from '../../../shared/time';
import { removeRecent } from '../actions';
import { api } from '../api';
import { useStore } from '../store';

function shortenPath(path: string): string {
  return path.replace(/^\/Users\/[^/]+/, '~').replace(/^[A-Za-z]:\\Users\\[^\\]+/, '~');
}

export function Welcome(): React.JSX.Element {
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
            <h1>{APP_NAME}</h1>
            <p>一个文件，装下你所有的文章。只在本机，全程加密。</p>
          </div>
        </div>

        <div className="welcome-actions">
          <button className="welcome-action" data-testid="welcome-new" onClick={() => void api.startNewFile()}>
            <FilePlus2 size={22} strokeWidth={1.6} />
            <span>
              <strong>新建文件</strong>
              <em>创建一个新的加密日记本</em>
            </span>
          </button>
          <button className="welcome-action" data-testid="welcome-open" onClick={() => void api.startOpenFile()}>
            <FolderOpen size={22} strokeWidth={1.6} />
            <span>
              <strong>打开文件</strong>
              <em>打开已有的 .{FILE_EXTENSION} 文件</em>
            </span>
          </button>
        </div>

        {recent.length > 0 && (
          <div className="welcome-recent">
            <h2>最近打开</h2>
            <ul>
              {recent.map((r) => (
                <li key={r.path}>
                  <button className="recent-item" onClick={() => void api.startOpenFile(r.path)} title={r.path}>
                    <span className="recent-name">{r.name}</span>
                    <span className="recent-path">{shortenPath(r.path)}</span>
                    <span className="recent-time">{r.openedAt ? formatInstant(r.openedAt) : ''}</span>
                  </button>
                  <button
                    className="icon-btn subtle"
                    title="从列表中移除（不会删除文件）"
                    onClick={() => void removeRecent(r.path)}
                  >
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      <div className="welcome-foot">
        {APP_NAME} {version} · 完全离线运行，不联网
      </div>
    </div>
  );
}
