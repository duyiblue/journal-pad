import { ArrowLeft, FilePenLine, Plus, RotateCcw, Trash2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { formatInstant } from '../../../shared/time';
import { changeTitle, citeBack, citeName, dismissCiteTrail, focusRequest, newArticle, purgeArticle, restoreArticle } from '../actions';
import { controller } from '../editor/controller';
import { SYSTEM_FONT_STACK } from '../editor/fonts';
import { resetFieldHistory } from '../fieldHistory';
import { useT } from '../i18n';
import { imeKey } from '../ime';
import { useStore } from '../store';
import { FindBar } from './FindBar';
import { MetaBar } from './MetaBar';
import { NotesAtEnd, NotesInText } from './Notes';
import { PasteOptions } from './PasteOptions';
import { StatusBar } from './StatusBar';
import { Toolbar } from './Toolbar';

/**
 * 顺着一处引用（或者从被引列表）跳走之后，编辑区上方的“返回”：回到跳走之前的那篇文章、那个位置（那个列表）。
 * 一路跳了好几次的话，每按一次往回走一步。
 */
function CiteTrail(): React.JSX.Element | null {
  const t = useT();
  const leap = useStore((s) => s.citeTrail.at(-1) ?? null);
  const here = useStore((s) => s.currentId);
  const mac = useStore((s) => s.platform === 'darwin');
  /** 名字写的是哪篇：要回去的那篇；从被引列表跳走的，是列表说的那篇。 */
  const named = leap && ('cited' in leap ? leap.cited.articleId : leap.articleId);
  // 它改了标题、日期时，这里写的名字跟着变。
  useStore((s) => (named ? s.articles.get(named) : undefined));
  if (!leap || !named) return null;
  const label = 'cited' in leap ? t.cited.backToList(citeName(named)) : named === here ? t.cite.backHere : t.cite.backTo(citeName(named));
  return (
    <div className="cite-trail" data-testid="cite-trail">
      <button className="cite-back" onClick={() => void citeBack()} title={t.common.shortcut(label, mac ? '⌘[' : 'Ctrl+[')} data-testid="cite-back">
        <ArrowLeft size={14} />
        <span>{label}</span>
      </button>
      <button className="icon-btn subtle" onClick={dismissCiteTrail} title={t.cite.dismissTrail} aria-label={t.cite.dismissTrail} data-testid="cite-dismiss">
        <X size={14} />
      </button>
    </div>
  );
}

export function EditorPane(): React.JSX.Element {
  const t = useT();
  const meta = useStore((s) => (s.currentId ? (s.articles.get(s.currentId) ?? null) : null));
  const titleDraft = useStore((s) => s.titleDraft);
  const findOpen = useStore((s) => s.findOpen);
  const prefs = useStore((s) => s.prefs);
  const locked = useStore((s) => s.recovery !== null);
  const hasArticles = useStore((s) => s.articles.size > 0);
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  const scrollRef = useRef<HTMLDivElement>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLInputElement>(null);
  const open = meta !== null;

  // 把（全局唯一的）编辑器挂到页面里。
  useLayoutEffect(() => {
    if (!open) return;
    const host = hostRef.current;
    host?.appendChild(controller.host);
    controller.setScroller(scrollRef.current);
    return () => {
      controller.setScroller(null);
      controller.host.remove();
    };
  }, [open]);

  useEffect(() => {
    const onFocus = (): void => {
      const target = focusRequest.target;
      focusRequest.target = null;
      requestAnimationFrame(() => {
        if (target === 'title') {
          titleRef.current?.focus();
          titleRef.current?.select();
        } else if (target === 'body') controller.focus();
      });
    };
    focusRequest.listeners.add(onFocus);
    return () => {
      focusRequest.listeners.delete(onFocus);
    };
  }, []);

  // 换了一篇文章：标题框里“撤销”能回到的，只能是这一篇的标题。
  const articleId = meta?.id ?? null;
  useEffect(() => {
    resetFieldHistory(titleRef.current);
  }, [articleId]);

  const trashed = meta !== null && meta.deletedAt !== null;
  const readOnly = trashed || locked;

  const pageStyle = {
    '--doc-font': prefs.defaultFontFamily || SYSTEM_FONT_STACK,
    '--doc-size': `${prefs.defaultFontSize}pt`,
    '--zoom': String(prefs.zoom / 100),
    zoom: prefs.zoom / 100,
  } as React.CSSProperties;

  return (
    <section className="editor-pane" data-testid="editor-pane">
      <Toolbar />
      <CiteTrail />
      <div className="editor-area">
        {open && findOpen && <FindBar />}
        {meta === null ? (
          <div className="editor-empty">
            <FilePenLine size={40} strokeWidth={1.2} />
            <p>{hasArticles ? t.editor.pickOne : t.editor.noArticles}</p>
            <button className="btn primary" onClick={() => void newArticle()} disabled={locked} data-testid="empty-new">
              <Plus size={15} /> {t.editor.newArticle}
            </button>
          </div>
        ) : (
          <div className="editor-scroll" ref={scrollRef} data-testid="editor-scroll">
            {trashed && (
              <div className="banner" data-testid="trash-banner">
                <span>{t.editor.inTrash(meta.deletedAt ? formatInstant(meta.deletedAt) : null)}</span>
                <button className="btn small" onClick={() => void restoreArticle(meta.id)} disabled={locked} data-testid="restore-article">
                  <RotateCcw size={13} /> {t.editor.restore}
                </button>
                <button className="btn small danger" onClick={() => void purgeArticle(meta.id)} disabled={locked} data-testid="purge-article">
                  <Trash2 size={13} /> {t.editor.purge}
                </button>
              </div>
            )}
            {snap.degraded && !trashed && (
              <div className="banner warn">
                <span>{t.editor.degraded}</span>
                <button className="btn small" onClick={() => controller.forceEditable()}>
                  {t.editor.forceEdit}
                </button>
              </div>
            )}
            <div className="page" style={pageStyle}>
              <input
                ref={titleRef}
                className="title-input"
                value={titleDraft}
                placeholder={t.editor.titlePlaceholder}
                disabled={readOnly}
                maxLength={300}
                spellCheck={false}
                data-testid="title-input"
                onChange={(e) => changeTitle(e.target.value)}
                onBlur={() => void controller.flush()}
                onKeyDown={(e) => {
                  // 输入法选词期间的回车、方向键是给输入法的，不是“跳到正文”。
                  if (imeKey(e)) return;
                  if (e.key === 'Enter' || e.key === 'ArrowDown') {
                    e.preventDefault();
                    controller.focus('start');
                  }
                }}
              />
              <MetaBar meta={meta} disabled={readOnly} />
              <div className="page-rule" />
              {/* data-painter：格式刷拿在手里时，正文上的鼠标指针换成刷子（样式表里） */}
              <div className="page-body" ref={hostRef} data-painter={snap.painter ?? undefined} />
              <NotesInText meta={meta} />
              <NotesAtEnd meta={meta} />
              <div
                className="page-fill"
                onMouseDown={(e) => {
                  // 点正文下方的空白处：把光标放到文末。
                  e.preventDefault();
                  if (snap.editable) controller.focus('end');
                }}
              />
            </div>
            <PasteOptions />
          </div>
        )}
      </div>
      <StatusBar meta={meta} />
    </section>
  );
}
