import { History, Minus, Plus } from 'lucide-react';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { formatInstant } from '../../../shared/time';
import type { ArticleMeta } from '../../../shared/types';
import { saveFile, showUnsynced, zoomBy } from '../actions';
import { saveStatus } from '../derive';
import { controller } from '../editor/controller';
import { openDialog, useStore } from '../store';

export function StatusBar({ meta }: { meta: ArticleMeta | null }): React.JSX.Element {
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
    const t = window.setTimeout(() => setFlash(false), 2500);
    return () => window.clearTimeout(t);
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
  if (status.kind === 'saving') saveLabel = '正在保存…';
  else if (status.kind === 'stuck-here') saveLabel = '修改没能存进后台 · 点这里重试';
  else if (stuckElsewhere) saveLabel = `有 ${snap.unsynced.length} 篇文章的修改没能存进后台 · 点这里查看`;
  else if (dirty) saveLabel = `有未保存的修改 · ${mac ? '⌘S' : 'Ctrl+S'} 保存`;
  else if (flash) saveLabel = '已保存';
  else saveLabel = info?.savedAt ? `已保存于 ${formatInstant(info.savedAt)}` : '已保存';

  return (
    <div className="statusbar" data-testid="statusbar">
      {meta ? (
        <>
          <span data-testid="word-count" title="中文按字、英文按词统计">
            {snap.selWords > 0 ? `已选 ${snap.selWords.toLocaleString()} / ` : ''}
            {snap.words.toLocaleString()} 字
          </span>
          <span className="status-dim" title="不计空白的字符数">
            {snap.selChars > 0 ? `${snap.selChars.toLocaleString()} / ` : ''}
            {snap.chars.toLocaleString()} 字符
          </span>
          <span className="status-dim" title={`创建于 ${formatInstant(meta.createdAt, true)}`}>
            创建 {formatInstant(meta.createdAt)}
          </span>
          <button
            className="status-link"
            title="查看历次修改时间与历史版本"
            onClick={() => openDialog({ kind: 'history', articleId: meta.id })}
            data-testid="open-history"
          >
            <History size={13} />
            {meta.isNew ? '尚未保存过' : `修改 ${formatInstant(meta.editedAt)}`}
            {meta.modifiedCount > 1 ? ` · 共 ${meta.modifiedCount} 次` : ''}
          </button>
        </>
      ) : (
        <span className="status-dim">未选择文章</span>
      )}
      <span className="spacer" />
      <button
        className={`save-state ${dirty ? 'dirty' : ''} ${stuck ? 'stuck' : ''} ${flash && !dirty ? 'flash' : ''}`}
        onClick={() => void (stuckElsewhere ? showUnsynced() : saveFile())}
        disabled={status.disabled}
        data-testid="save-state"
        title={
          stuckElsewhere
            ? '这些修改目前只在这个窗口里。点击打开那篇文章（打开时会再试一次）'
            : dirty
              ? '点击保存'
              : '所有修改都已写入文件'
        }
      >
        <i className="save-dot" />
        {saveLabel}
      </button>
      <span className="zoom">
        <button className="icon-btn subtle" title="缩小" onClick={() => zoomBy(-1)} data-testid="zoom-out">
          <Minus size={13} />
        </button>
        <button className="zoom-value" title="恢复 100%" onClick={() => zoomBy(0)} data-testid="zoom-value">
          {zoom}%
        </button>
        <button className="icon-btn subtle" title="放大" onClick={() => zoomBy(1)} data-testid="zoom-in">
          <Plus size={13} />
        </button>
      </span>
    </div>
  );
}
