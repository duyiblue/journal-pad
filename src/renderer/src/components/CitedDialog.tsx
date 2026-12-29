/**
 * 一篇文章的被引列表（被哪些文章引用、每年各有几篇），和所有文章的被引排名，两个对话框互相点得过去。怎么数见 cited.ts。
 * 只看不改。在列表里点一处引用就跳到那里，“返回”又回到这个列表（见 actions.ts 的 openFromCited、citeBack）。
 */

import { ListOrdered, Quote, X } from 'lucide-react';
import { useLayoutEffect, useMemo, useRef } from 'react';
import { formatStampCompact, formatStampDate, stampYear, toLocalStamp } from '../../../shared/time';
import type { ArticleMeta } from '../../../shared/types';
import { openCited, openFromCited } from '../actions';
import { citedByYear, citedCounts, citingOf, rankCited } from '../cited';
import { useT } from '../i18n';
import { closeDialog, openDialog, useStore, type DialogState } from '../store';
import { Modal } from './Modal';

type CitedState = Extract<DialogState, { kind: 'cited' }>;

/** 标题下面那一行里的“被引 3”。没有被引用就不显示。 */
export function CitedPill({ id }: { id: string }): React.JSX.Element | null {
  const t = useT();
  const articles = useStore((s) => s.articles);
  const count = useMemo(() => citedCounts(articles.values()).get(id), [articles, id]);
  if (!count) return null;
  return (
    <button
      className="meta-pill"
      title={t.cited.countTitle(count)}
      onMouseDown={(e) => e.preventDefault()} // 不抢走正文里的光标：看完关掉，还能接着写
      onClick={() => void openCited({ articleId: id })}
      data-testid="cited-pill"
    >
      <Quote size={13} />
      <span>{t.cited.count(count)}</span>
    </button>
  );
}

/** 一篇文章的标题。没有标题的写“无标题”，后面跟着正文开头（excerpt），好认出是哪篇。 */
function EntryTitle({ title, excerpt }: { title: string; excerpt?: string }): React.JSX.Element {
  const t = useT();
  return <span className={`cited-title ${title ? '' : 'muted'}`}>{title || [t.common.untitled, excerpt].filter(Boolean).join(' · ')}</span>;
}

/** 打开时回到上次离开的那一行（at）：滚到眼前，焦点也放上去，看得出刚才点的是哪一行。 */
function useReturnTo(at: string | undefined): React.RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = at ? ref.current?.querySelector<HTMLElement>(`[data-at="${at}"]`) : null;
    row?.scrollIntoView({ block: 'center' });
    row?.focus({ preventScroll: true });
  }, [at]);
  return ref;
}

// ---------------------------------------------------------------------------
// 一篇文章的被引列表
// ---------------------------------------------------------------------------

/** 只列这一年的；undefined：都列。 */
const ofYear = (dialog: CitedState, year: number | undefined): CitedState => ({ ...dialog, list: { articleId: dialog.list.articleId, year } });

/** 每年有几篇文章引用了它，一年一根柱子。点一根，下面只列那一年的；再点一下又都列出来。 */
function YearChart({ citing, dialog }: { citing: readonly ArticleMeta[]; dialog: CitedState }): React.JSX.Element {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  const years = useMemo(() => citedByYear(citing, Number(stampYear(toLocalStamp(Date.now())))), [citing]);
  const most = Math.max(...years.map((y) => y?.count ?? 0));
  // 年份太多、一屏放不下时可以横着滚：先看最近的那几年
  useLayoutEffect(() => {
    if (ref.current) ref.current.scrollLeft = ref.current.scrollWidth;
  }, []);
  return (
    <div className="cited-years" ref={ref} data-testid="cited-years">
      {years.map((y, i) => {
        if (!y) return <span key={`gap${i}`} className="cited-gap">…</span>;
        const { year, count } = y;
        const on = dialog.list.year === year;
        return (
          <button
            key={year}
            className={`cited-year ${on ? 'on' : ''}`}
            aria-pressed={on}
            disabled={count === 0}
            title={t.common.colon(t.time.year(year), t.cited.by(count))}
            onClick={() => openDialog(ofYear(dialog, on ? undefined : year))}
            data-testid={`cited-year-${year}`}
          >
            <span className="cited-year-count">{count > 0 && count}</span>
            {count > 0 && <i style={{ height: `${Math.max(2, (count / most) * 92)}px` }} />}
            <span className="cited-year-tick">{year}</span>
          </button>
        );
      })}
    </div>
  );
}

export function CitedDialog({ dialog }: { dialog: CitedState }): React.JSX.Element | null {
  const t = useT();
  const m = t.cited;
  const { list, places } = dialog;
  const { articleId, year } = list;
  const articles = useStore((s) => s.articles);
  const onScreen = useStore((s) => s.currentId === articleId);
  const meta = articles.get(articleId);
  const citing = useMemo(() => citingOf(articles.values(), articleId), [articles, articleId]);
  const ref = useReturnTo(list.at);
  if (!meta) return null;
  const listed = year === undefined ? citing : citing.filter((a) => Number(stampYear(a.inherent)) === year);

  return (
    <Modal title={m.title} width={640} testId="dlg-cited" onClose={closeDialog} closeOnOutsideClick>
      <div className="cited" ref={ref}>
        <div className="cited-head">
          <button className="cited-entry" title={m.openEntry} onClick={() => (onScreen ? closeDialog() : void openFromCited(list, articleId))} data-testid="cited-entry">
            <EntryTitle title={meta.title} excerpt={meta.excerpt} />
          </button>
          <button className="link" onClick={() => openDialog({ kind: 'ranking', at: articleId })} data-testid="cited-to-ranking">
            <ListOrdered size={14} /> {m.ranking}
          </button>
        </div>
        <p className="hint" data-testid="cited-count">
          {formatStampDate(meta.inherent)} · {citing.length > 0 ? m.by(citing.length) : m.none}
        </p>
        {citing.length > 0 && <YearChart citing={citing} dialog={dialog} />}
        {year !== undefined && (
          <span className="chip" data-testid="cited-chip">
            <span className="chip-text">{t.time.year(year)}</span>
            <button onClick={() => openDialog(ofYear(dialog, undefined))} title={t.list.removeFilter}>
              <X size={12} />
            </button>
          </span>
        )}
        <ul className="cited-list">
          {listed.map((a) => (
            <li key={a.id} data-testid="cited-row">
              {places.get(a.id)?.map(({ text, range: [start, end] }, nth) => {
                const at = `${a.id}/${nth}`;
                return (
                  <button key={nth} data-at={at} onClick={() => void openFromCited({ ...list, at }, a.id, nth)} data-testid="cited-place">
                    {nth === 0 && (
                      <span className="cited-line">
                        <EntryTitle title={a.title} />
                        <span className="cited-date">{formatStampCompact(a.inherent, false)}</span>
                      </span>
                    )}
                    <span className="cited-text">
                      {text.slice(0, start)}
                      <b>{text.slice(start, end)}</b>
                      {text.slice(end)}
                    </span>
                  </button>
                );
              })}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 被引排名
// ---------------------------------------------------------------------------

export function RankingDialog({ at }: { at?: string }): React.JSX.Element {
  const t = useT();
  const articles = useStore((s) => s.articles);
  const ranked = useMemo(() => rankCited(articles), [articles]);
  const ref = useReturnTo(at);
  return (
    <Modal title={t.cited.ranking} width={640} testId="dlg-ranking" onClose={closeDialog} closeOnOutsideClick>
      <div className="cited" ref={ref}>
        {ranked.length === 0 && <div className="empty-note">{t.cited.noneRanked}</div>}
        {ranked.length > 0 && <p className="hint">{t.cited.rankingHint}</p>}
        <ol className="cited-ranking">
          {ranked.map(({ meta, count, rank }) => (
            <li key={meta.id}>
              <button data-at={meta.id} title={t.cited.by(count)} onClick={() => void openCited({ articleId: meta.id })} data-testid="cited-rank">
                <span className="cited-no">{rank}</span>
                <EntryTitle title={meta.title} excerpt={meta.excerpt} />
                <span className="cited-date">{formatStampCompact(meta.inherent, false)}</span>
                <span className="stats-bar">
                  <i style={{ width: `${(count / ranked[0]!.count) * 100}%` }} />
                </span>
                <span className="cited-times">{count}</span>
              </button>
            </li>
          ))}
        </ol>
      </div>
    </Modal>
  );
}
