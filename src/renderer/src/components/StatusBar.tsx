import { History, Image, Minus, Plus } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { ASSET_LIMIT_BYTES, ASSET_WARN_BYTES } from '../../../shared/assets';
import { formatInstant } from '../../../shared/time';
import type { ArticleMeta } from '../../../shared/types';
import { saveFile, showUnsynced, zoomBy } from '../actions';
import { saveStatus } from '../derive';
import { controller } from '../editor/controller';
import { useT } from '../i18n';
import { openDialog, useStore } from '../store';

export function StatusBar({ meta }: { meta: ArticleMeta | null }): React.JSX.Element {
  const t = useT();
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const info = useStore((s) => s.info);
  const saving = useStore((s) => s.saving);
  const savedFlashAt = useStore((s) => s.savedFlashAt);
  const zoom = useStore((s) => s.prefs.zoom);
  const mac = useStore((s) => s.platform === 'darwin');
  const [flash, setFlash] = useState(false);

  useEffect(() => {
    if (!savedFlashAt) return;
    setFlash(true);
    const timer = window.setTimeout(() => setFlash(false), 2500);
    return () => window.clearTimeout(timer);
  }, [savedFlashAt]);

  // 同步失败：有文章的最新修改只在窗口里，主进程（也就是保存和崩溃恢复）拿不到。必须让用户一直看得见——
  // 不管那篇文章此刻在不在屏幕上。
  const status = saveStatus({
    saving,
    fileDirty: info?.dirty ?? false,
    syncFailed: snap.syncFailed,
    unsyncedCount: snap.unsynced.length,
  });
  const { dirty, stuck } = status;
  const stuckElsewhere = status.kind === 'stuck-elsewhere';
  let saveLabel: string;
  if (status.kind === 'saving') saveLabel = t.status.saving;
  else if (status.kind === 'stuck-here') saveLabel = t.status.stuckHere;
  else if (stuckElsewhere) saveLabel = t.status.stuckElsewhere(snap.unsynced.length);
  else if (dirty) saveLabel = t.status.dirty(mac ? '⌘S' : 'Ctrl+S');
  else if (flash) saveLabel = t.status.saved;
  else saveLabel = info?.savedAt ? t.status.savedAt(formatInstant(info.savedAt)) : t.status.saved;

  return (
    <div className="statusbar" data-testid="statusbar">
      {/* 左边这一组在地方不够时让位（见 app.css 的 .status-left）：先截断时间，字数最后。 */}
      <div className="status-left">
      {meta ? (
        <>
          <button
            className="status-link status-count"
            title={t.status.wordsTitle}
            // 不抢走正文里的光标和选区：统计里要看选中的部分，关掉之后还能接着写。
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => openDialog({ kind: 'stats', tab: 'entry', scope: 'all' })}
            data-testid="word-count"
          >
            {t.status.words(snap.words, snap.selWords)}
          </button>
          <span className="status-dim status-count" title={t.status.charsTitle}>
            {t.status.chars(snap.chars, snap.selChars)}
          </span>
          <span className="status-dim status-time" title={t.status.createdTitle(formatInstant(meta.createdAt, true))}>
            {t.status.created(formatInstant(meta.createdAt))}
          </span>
          <button
            className="status-link status-time"
            title={t.status.historyTitle}
            onClick={() => openDialog({ kind: 'history', articleId: meta.id })}
            data-testid="open-history"
          >
            <History size={13} />
            <span className="status-link-text">
              {meta.isNew ? t.status.neverSaved : t.status.modified(formatInstant(meta.editedAt))}
              {meta.modifiedCount > 1 ? t.status.modifiedTimes(meta.modifiedCount) : ''}
            </span>
          </button>
        </>
      ) : (
        <span className="status-dim status-time">{t.status.noArticle}</span>
      )}
      </div>
      {info && info.imageBytes >= ASSET_WARN_BYTES && (
        // 文件里的图片已经很多了：文件越大，打开、保存越慢；到了上限就放不进新图片（见 shared/assets.ts）。
        <span className="status-images" title={t.status.imagesTitle(t.common.bytes(ASSET_LIMIT_BYTES))} data-testid="image-usage">
          <Image size={13} />
          {t.status.images(t.common.bytes(info.imageBytes))}
        </span>
      )}
      <button
        className={`save-state ${dirty ? 'dirty' : ''} ${stuck ? 'stuck' : ''} ${flash && !dirty ? 'flash' : ''}`}
        onClick={() => void (stuckElsewhere ? showUnsynced() : saveFile())}
        disabled={status.disabled}
        data-testid="save-state"
        title={stuckElsewhere ? t.status.stuckElsewhereTitle : dirty ? t.status.clickToSave : t.status.allSaved}
      >
        <i className="save-dot" />
        {saveLabel}
      </button>
      <span className="zoom">
        <button className="icon-btn subtle" title={t.status.zoomOut} onClick={() => zoomBy(-1)} data-testid="zoom-out">
          <Minus size={13} />
        </button>
        <button className="zoom-value" title={t.status.zoomReset} onClick={() => zoomBy(0)} data-testid="zoom-value">
          {zoom}%
        </button>
        <button className="icon-btn subtle" title={t.status.zoomIn} onClick={() => zoomBy(1)} data-testid="zoom-in">
          <Plus size={13} />
        </button>
      </span>
    </div>
  );
}
