import { ArrowDownWideNarrow, ArrowUpNarrowWide, CaseSensitive, PenLine, Plus, Search, Trash2, WholeWord, X } from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Range } from '../../../shared/search';
import { formatStampCompact, stampWeekday } from '../../../shared/time';
import type { ArticleMeta, SearchHit, SortKey } from '../../../shared/types';
import {
  clearFilters,
  emptyTrash,
  newArticle,
  openFromList,
  searchFocus,
  setNav,
  setQuery,
  setSearchOptions,
  setTimeSel,
  toggleStarFilter,
  toggleTagFilter,
  updatePrefs,
  visibleIds,
} from '../actions';
import { buildRows, describeTimeSel, matchesFilter, monthLabel, sortArticles, type Row } from '../derive';
import { controller } from '../editor/controller';
import { useFittingPlaceholder, useTightWhenOverflowing } from '../fit';
import { useT } from '../i18n';
import { imeKey } from '../ime';
import { openDialog, useStore } from '../store';
import { StarRow } from './Stars';

const HEADER_H = 30;
const ITEM_H = 94;
const ITEM_COMPACT_H = 58;
const OVERSCAN_PX = 400;

/** 把文字按匹配区间切开，匹配的部分包进 <mark>。 */
function Highlighted({ text, ranges }: { text: string; ranges: Range[] }): React.JSX.Element {
  if (ranges.length === 0) return <>{text}</>;
  const parts: React.ReactNode[] = [];
  let pos = 0;
  ranges.forEach(([s, e], i) => {
    if (s > pos) parts.push(text.slice(pos, s));
    parts.push(<mark key={i}>{text.slice(s, e)}</mark>);
    pos = e;
  });
  if (pos < text.length) parts.push(text.slice(pos));
  return <>{parts}</>;
}

interface RowProps {
  meta: ArticleMeta;
  /** 这篇文章有修改没能交给主进程（内容目前只在窗口里）。 */
  unsynced: boolean;
  hit: SearchHit | undefined;
  active: boolean;
  compact: boolean;
  /** 按字数排序时，标题后面写上字数。 */
  showWords: boolean;
  categoryName: string;
  tagNames: string[];
  countCap: number;
}

const ArticleRow = memo(function ArticleRow({ meta, unsynced, hit, active, compact, showWords, categoryName, tagNames, countCap }: RowProps) {
  // 行是 memo 过的：父组件不重画时它也不重画，所以自己订阅语言，换语言时才会跟着变。
  const t = useT();
  const hits = hit ? hit.count + hit.noteCount : 0;
  const body = hit?.snippet ? (
    <>
      {hit.count === 0 && <span className="row-from-note">{t.list.fromNote}</span>}
      <Highlighted text={hit.snippet.text} ranges={[hit.snippet.range]} />
    </>
  ) : (
    meta.excerpt || <span className="muted">{t.list.blank}</span>
  );
  return (
    <button
      className={`article-row ${active ? 'active' : ''} ${compact ? 'compact' : ''}`}
      onClick={() => void openFromList(meta.id)}
      data-testid="article-row"
      data-id={meta.id}
    >
      <div className="row-title">
        {unsynced ? (
          <span className="dirty-dot stuck" title={t.list.unsyncedDot} data-testid="row-unsynced" />
        ) : (
          meta.dirty && <span className="dirty-dot" title={t.list.dirtyDot} />
        )}
        <span className={`row-title-text ${meta.title ? '' : 'untitled'}`}>
          {meta.title ? <Highlighted text={meta.title} ranges={hit?.titleRanges ?? []} /> : t.common.untitled}
        </span>
        {hits > 0 && <span className="row-hits">{hits >= countCap ? t.list.hits(countCap, true) : t.list.hits(hits, false)}</span>}
        {meta.noteCount > 0 && (
          <span className="row-notes" title={t.list.notes(meta.noteCount)} data-testid="row-notes">
            <PenLine size={11} />
            {meta.noteCount}
          </span>
        )}
        {meta.stars > 0 && (
          <span className="row-stars">
            <StarRow count={meta.stars} size={12} />
          </span>
        )}
        {showWords && <span className="row-words">{t.common.words(meta.words)}</span>}
      </div>
      <div className="row-meta">
        <span className="row-date">
          {formatStampCompact(meta.inherent, false)} {stampWeekday(meta.inherent)}
        </span>
        <span className="row-cat">{categoryName}</span>
        {tagNames.length > 0 && (
          <span className="row-tags">
            {tagNames.map((name) => (
              <span className="row-tag" key={name}>
                #{name}
              </span>
            ))}
          </span>
        )}
      </div>
      {!compact && <div className="row-excerpt">{body}</div>}
    </button>
  );
});

const SORT_KEYS: SortKey[] = ['inherent', 'created', 'edited', 'title', 'words'];

export function ArticleList(): React.JSX.Element {
  const t = useT();
  const articles = useStore((s) => s.articles);
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  const nav = useStore((s) => s.nav);
  const tagFilter = useStore((s) => s.tagFilter);
  const tagMode = useStore((s) => s.tagMode);
  const starFilter = useStore((s) => s.starFilter);
  const timeSel = useStore((s) => s.timeSel);
  const query = useStore((s) => s.query);
  const search = useStore((s) => s.search);
  const searchOptions = useStore((s) => s.searchOptions);
  const currentId = useStore((s) => s.currentId);
  const sortKey = useStore((s) => s.prefs.sortKey);
  const sortDesc = useStore((s) => s.prefs.sortDesc);
  const showExcerpt = useStore((s) => s.prefs.showExcerpt);
  const locked = useStore((s) => s.recovery !== null);

  const searchRef = useRef<HTMLInputElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(600);

  useEffect(() => {
    const focus = (): void => {
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    searchFocus.listeners.add(focus);
    return () => {
      searchFocus.listeners.delete(focus);
    };
  }, []);

  const categoryNames = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);
  const tagNames = useMemo(() => new Map(tags.map((tag) => [tag.id, tag.name])), [tags]);
  const tagOrder = useMemo(() => new Map(tags.map((tag, i) => [tag.id, i])), [tags]);

  const hits = useMemo(() => {
    if (!query) return null;
    const map = new Map<string, SearchHit>();
    for (const h of search?.hits ?? []) map.set(h.id, h);
    return map;
  }, [query, search]);
  const searching = !!query && search === null;

  const sorted = useMemo(() => {
    const filter = { nav, tagIds: tagFilter, tagMode, stars: starFilter, time: timeSel };
    const list: ArticleMeta[] = [];
    for (const a of articles.values()) {
      if (!matchesFilter(a, filter)) continue;
      if (hits && !hits.has(a.id)) continue;
      list.push(a);
    }
    return sortArticles(list, sortKey, sortDesc);
  }, [articles, nav, tagFilter, tagMode, starFilter, timeSel, hits, sortKey, sortDesc]);

  const rows = useMemo(() => buildRows(sorted, sortKey), [sorted, sortKey]);
  visibleIds.current = useMemo(() => sorted.map((a) => a.id), [sorted]);

  const itemH = showExcerpt ? ITEM_H : ITEM_COMPACT_H;
  const offsets = useMemo(() => {
    const o = new Float64Array(rows.length + 1);
    for (let i = 0; i < rows.length; i++) o[i + 1] = o[i]! + (rows[i]!.kind === 'header' ? HEADER_H : itemH);
    return o;
  }, [rows, itemH]);
  const totalH = offsets[rows.length] ?? 0;

  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const measure = (): void => setViewH(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 换了排序方式：从头看起。停在原来的位置的话，眼前只是中间不相干的一段，看不到最新的、最长的那几篇。
  useEffect(() => {
    if (listRef.current) listRef.current.scrollTop = 0;
  }, [sortKey, sortDesc]);

  // 选中的文章不在可视范围内时，滚到能看见的位置。
  useEffect(() => {
    const el = listRef.current;
    if (!el || !currentId) return;
    const i = rows.findIndex((r) => r.kind === 'item' && r.meta.id === currentId);
    if (i === -1) return;
    const top = offsets[i]!;
    const bottom = offsets[i + 1]!;
    if (top < el.scrollTop) el.scrollTop = Math.max(0, top - HEADER_H);
    else if (bottom > el.scrollTop + el.clientHeight) el.scrollTop = bottom - el.clientHeight;
  }, [currentId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 可视范围内的行
  let first = 0;
  {
    let lo = 0;
    let hi = rows.length;
    const target = scrollTop - OVERSCAN_PX;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (offsets[mid + 1]! <= target) lo = mid + 1;
      else hi = mid;
    }
    first = lo;
  }
  const visible: number[] = [];
  for (let i = first; i < rows.length && offsets[i]! < scrollTop + viewH + OVERSCAN_PX; i++) visible.push(i);

  // 同步失败的文章要在列表里一直标着（这个列表只在真的有变化时才换对象，平时打字不会引起重画）
  const unsynced = useSyncExternalStore(controller.subscribe, controller.getUnsynced);

  const onListKey = (e: React.KeyboardEvent): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const ids = visibleIds.current;
    if (ids.length === 0) return;
    const i = currentId ? ids.indexOf(currentId) : -1;
    const next = e.key === 'ArrowDown' ? Math.min(ids.length - 1, i + 1) : Math.max(0, i - 1);
    const id = ids[next];
    if (id && id !== currentId) void openFromList(id);
  };

  const renderRow = (row: Row): React.ReactNode => {
    if (row.kind === 'header') {
      return (
        <div className="list-group">
          <span>{monthLabel(row.month)}</span>
          <span className="list-group-count">
            <span>{t.list.count(row.count)}</span>
            <span> · {t.common.words(row.words)}</span>
          </span>
        </div>
      );
    }
    const m = row.meta;
    const names = [...m.tagIds]
      .sort((a, b) => (tagOrder.get(a) ?? 0) - (tagOrder.get(b) ?? 0))
      .map((id) => tagNames.get(id) ?? '')
      .filter(Boolean);
    return (
      <ArticleRow
        meta={m}
        unsynced={unsynced.includes(m.id)}
        hit={hits?.get(m.id)}
        active={m.id === currentId}
        compact={!showExcerpt}
        showWords={sortKey === 'words'}
        categoryName={categoryNames.get(m.categoryId) ?? ''}
        tagNames={names}
        countCap={search?.countCap ?? 999}
      />
    );
  };

  const inTrash = nav.kind === 'trash';
  // 在回收站里搜索时，列着的只是一部分，“清空回收站”清的却是整个回收站
  const trashEmpty = useMemo(() => [...articles.values()].every((a) => a.deletedAt === null), [articles]);
  // 中栏可以拖得很窄：搜索框里的提示放不下就换成短的；排序那一排放不下，“新建文章”就只留图标。
  const searchHint = useFittingPlaceholder(searchRef, t.list.searchPlaceholder, t.list.searchPlaceholderShort);
  useTightWhenOverflowing(toolsRef, [t, inTrash, sortKey]);
  const matchesIn = (where: 'count' | 'noteCount'): number => (hits ? sorted.reduce((n, a) => n + (hits.get(a.id)?.[where] ?? 0), 0) : 0);
  const totalWords = useMemo(() => sorted.reduce((n, a) => n + a.words, 0), [sorted]);
  const hasChips = nav.kind === 'category' || tagFilter.length > 0 || starFilter.length > 0 || timeSel !== null;

  return (
    <section className="list-pane" data-testid="list-pane">
      <div className="list-head">
        <div className="search-box">
          <Search size={15} className="search-icon" />
          <input
            ref={searchRef}
            value={query}
            placeholder={searchHint}
            title={t.list.searchTitle}
            spellCheck={false}
            data-testid="search-input"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              // 输入法选词期间的 Esc、回车、方向键是给输入法的。
              if (imeKey(e)) return;
              if (e.key === 'Escape' && query) {
                e.stopPropagation();
                setQuery('');
              } else if (e.key === 'ArrowDown' || e.key === 'Enter') {
                const firstId = visibleIds.current[0];
                if (firstId && e.key === 'Enter') void openFromList(firstId);
                if (e.key === 'ArrowDown') listRef.current?.focus();
              }
            }}
          />
          {query && (
            <button className="icon-btn subtle" title={t.list.clearSearch} onClick={() => setQuery('')}>
              <X size={14} />
            </button>
          )}
          <button
            className={`icon-btn toggle ${searchOptions.caseSensitive ? 'on' : ''}`}
            title={t.list.matchCase}
            data-testid="search-case"
            onClick={() => setSearchOptions({ ...searchOptions, caseSensitive: !searchOptions.caseSensitive })}
          >
            <CaseSensitive size={16} />
          </button>
          <button
            className={`icon-btn toggle ${searchOptions.wholeWord ? 'on' : ''}`}
            title={t.list.wholeWord}
            data-testid="search-word"
            onClick={() => setSearchOptions({ ...searchOptions, wholeWord: !searchOptions.wholeWord })}
          >
            <WholeWord size={16} />
          </button>
        </div>

        <div className="list-tools" ref={toolsRef} data-testid="list-tools">
          <select
            className="mini-select"
            value={sortKey}
            title={t.list.sortBy}
            data-testid="sort-key"
            onChange={(e) => updatePrefs({ sortKey: e.target.value as SortKey })}
          >
            {SORT_KEYS.map((k) => (
              <option key={k} value={k}>
                {t.list.sort[k]}
              </option>
            ))}
          </select>
          <button
            className="icon-btn"
            title={sortKey === 'words' ? (sortDesc ? t.list.mostFirst : t.list.fewestFirst) : sortDesc ? t.list.newestFirst : t.list.oldestFirst}
            data-testid="sort-dir"
            onClick={() => updatePrefs({ sortDesc: !sortDesc })}
          >
            {sortDesc ? <ArrowDownWideNarrow size={16} /> : <ArrowUpNarrowWide size={16} />}
          </button>
          <span className="spacer" />
          {inTrash ? (
            <button
              className="btn small danger"
              onClick={() => void emptyTrash()}
              disabled={trashEmpty || locked}
              data-testid="empty-trash"
              title={t.list.emptyTrash}
              aria-label={t.list.emptyTrash}
            >
              <Trash2 size={14} className="tight-only" />
              <span className="btn-label">{t.list.emptyTrash}</span>
            </button>
          ) : (
            <button
              className="btn small primary"
              onClick={() => void newArticle()}
              disabled={locked}
              data-testid="new-article"
              title={t.list.newArticle}
              aria-label={t.list.newArticle}
            >
              <Plus size={14} />
              <span className="btn-label">{t.list.newArticle}</span>
            </button>
          )}
        </div>

        {(hasChips || query) && (
          <div className="chips" data-testid="filter-chips">
            {nav.kind === 'category' && (
              <span className="chip">
                <span className="chip-text">{t.list.categoryChip(categoryNames.get(nav.id) ?? '')}</span>
                <button onClick={() => setNav({ kind: 'all' })} title={t.list.removeFilter}>
                  <X size={12} />
                </button>
              </span>
            )}
            {tagFilter.map((tagId) => (
              <span className="chip" key={tagId}>
                <span className="chip-text">#{tagNames.get(tagId) ?? ''}</span>
                <button onClick={() => toggleTagFilter(tagId, true)} title={t.list.removeFilter}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {starFilter.map((n) => (
              <span className="chip" key={n}>
                {n ? <StarRow count={n} size={12} /> : <span className="chip-text">{t.common.stars(n)}</span>}
                <button onClick={() => toggleStarFilter(n, true)} title={t.list.removeFilter}>
                  <X size={12} />
                </button>
              </span>
            ))}
            {timeSel && (
              <span className="chip">
                <span className="chip-text">{describeTimeSel(timeSel)}</span>
                <button onClick={() => setTimeSel(null)} title={t.list.removeFilter}>
                  <X size={12} />
                </button>
              </span>
            )}
            {query && (
              <span className="chip-note" data-testid="search-summary">
                {searching ? t.list.searching : t.list.found(sorted.length, matchesIn('count'), matchesIn('noteCount'))}
              </span>
            )}
            <button className="link" onClick={clearFilters}>
              {t.list.clearAll}
            </button>
          </div>
        )}
      </div>

      <div
        className="vlist"
        ref={listRef}
        tabIndex={0}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={onListKey}
        data-testid="article-list"
      >
        {rows.length === 0 ? (
          <div className="list-empty">
            {searching
              ? t.list.searching
              : query
                ? t.list.noMatches
                : inTrash
                  ? t.list.trashEmpty
                  : articles.size === 0
                    ? t.list.noArticles
                    : t.list.noneMatch}
          </div>
        ) : (
          <div style={{ height: totalH, position: 'relative' }}>
            {visible.map((i) => {
              const row = rows[i]!;
              return (
                <div
                  key={row.key}
                  style={{ position: 'absolute', top: offsets[i], left: 0, right: 0, height: row.kind === 'header' ? HEADER_H : itemH }}
                >
                  {renderRow(row)}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <button
        className="list-foot"
        title={t.list.totalTitle}
        onClick={() => openDialog({ kind: 'stats', tab: 'file', scope: 'list' })}
        data-testid="list-foot"
      >
        <span data-testid="list-count">{inTrash ? t.list.trashCount(sorted.length) : t.list.count(sorted.length)}</span>
        <span> · {t.list.total(totalWords)}</span>
      </button>
    </section>
  );
}
