import { CalendarRange, ChevronDown, ChevronRight, Files, Folder, Hash, PenLine, Plus, Settings2, Star, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { STARS } from '../../../shared/types';
import { isNarrowed, promptNewCategory, promptNewTag, setNav, setTimeSel, showWhole, toggleStarFilter, toggleTagFilter } from '../actions';
import { buildCounts, litTime } from '../derive';
import { useT } from '../i18n';
import { openDialog, setState, useStore } from '../store';
import { StarRow } from './Stars';

/** 按着它点可以多选（按着 ⇧ 也行）。 */
const SEVERAL_KEY = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl';
const several = (e: React.MouseEvent): boolean => e.metaKey || e.ctrlKey || e.shiftKey;

function Item(props: {
  active: boolean;
  icon?: React.ReactNode;
  label: string;
  count?: number;
  indent?: number;
  onClick: (e: React.MouseEvent) => void;
  testId?: string;
  title?: string;
}): React.JSX.Element {
  return (
    <button
      className={`side-item ${props.active ? 'active' : ''}`}
      style={props.indent ? { paddingLeft: 10 + props.indent * 16 } : undefined}
      onClick={props.onClick}
      data-testid={props.testId}
      title={props.title ?? props.label}
    >
      {props.icon && <span className="side-icon">{props.icon}</span>}
      <span className="side-label">{props.label}</span>
      {props.count !== undefined && <span className="side-count">{props.count}</span>}
    </button>
  );
}

export function Sidebar(): React.JSX.Element {
  const t = useT();
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  const articles = useStore((s) => s.articles);
  const nav = useStore((s) => s.nav);
  const tagFilter = useStore((s) => s.tagFilter);
  const tagMode = useStore((s) => s.tagMode);
  const starFilter = useStore((s) => s.starFilter);
  const timeSel = useStore((s) => s.timeSel);
  const narrowed = useStore(isNarrowed);
  const counts = useMemo(() => buildCounts(articles.values()), [articles]);
  const [openYears, setOpenYears] = useState<Set<string>>(() => new Set());
  const time = litTime(timeSel, counts.years, openYears);

  const toggleYear = (year: string): void => {
    setOpenYears((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  };

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="side-scroll">
        <Item
          active={!narrowed}
          icon={<Files size={15} />}
          label={t.sidebar.all}
          count={counts.total}
          onClick={() => showWhole('all')}
          testId="nav-all"
        />
        {/* 从来没写过批注的话，不多出这一项 */}
        {(counts.noted > 0 || nav.kind === 'noted') && (
          <Item
            active={nav.kind === 'noted'}
            icon={<PenLine size={15} />}
            label={t.sidebar.noted}
            count={counts.noted}
            onClick={() => setNav(nav.kind === 'noted' ? { kind: 'all' } : { kind: 'noted' })}
            testId="nav-noted"
          />
        )}

        <div className="side-head">
          <span>{t.sidebar.categories}</span>
          <button className="icon-btn subtle" title={t.sidebar.newCategory} onClick={() => promptNewCategory()} data-testid="add-category">
            <Plus size={14} />
          </button>
        </div>
        {categories.length === 0 && <div className="side-empty">{t.sidebar.noCategories}</div>}
        {categories.map((c) => (
          <Item
            key={c.id}
            active={nav.kind === 'category' && nav.id === c.id}
            icon={<Folder size={15} />}
            label={c.name}
            count={counts.byCategory.get(c.id) ?? 0}
            onClick={() => setNav(nav.kind === 'category' && nav.id === c.id ? { kind: 'all' } : { kind: 'category', id: c.id })}
            testId={`nav-category-${c.name}`}
          />
        ))}

        <div className="side-head">
          <span>{t.sidebar.tags}</span>
          {tagFilter.length > 1 && (
            <button
              className="side-mode"
              title={t.sidebar.tagModeTitle}
              onClick={() => setState({ tagMode: tagMode === 'all' ? 'any' : 'all' })}
              data-testid="tag-mode"
            >
              {tagMode === 'all' ? t.sidebar.tagModeAll : t.sidebar.tagModeAny}
            </button>
          )}
          <button className="icon-btn subtle" title={t.sidebar.newTag} onClick={() => promptNewTag()} data-testid="add-tag">
            <Plus size={14} />
          </button>
        </div>
        {tags.length === 0 && <div className="side-empty">{t.sidebar.noTags}</div>}
        {tags.map((tag) => (
          <Item
            key={tag.id}
            active={tagFilter.includes(tag.id)}
            icon={<Hash size={15} />}
            label={tag.name}
            count={counts.byTag.get(tag.id) ?? 0}
            title={t.sidebar.severalTitle(tag.name, SEVERAL_KEY)}
            onClick={(e) => toggleTagFilter(tag.id, several(e))}
            testId={`nav-tag-${tag.name}`}
          />
        ))}

        <div className="side-head">
          <span>{t.sidebar.stars}</span>
        </div>
        {/* 一颗星都没标过的话，不列出那几项 */}
        {counts.byStars[0] === counts.total && starFilter.length === 0 ? (
          <div className="side-empty">{t.sidebar.noStars}</div>
        ) : (
          STARS.map((n) => (
            <Item
              key={n}
              active={starFilter.includes(n)}
              icon={n ? <StarRow count={n} size={15} /> : <Star size={15} />}
              label={n ? '' : t.common.stars(n)}
              count={counts.byStars[n]}
              title={t.sidebar.severalTitle(t.common.stars(n), SEVERAL_KEY)}
              onClick={(e) => toggleStarFilter(n, several(e))}
              testId={`nav-stars-${n}`}
            />
          ))
        )}

        <div className="side-head">
          <span>{t.sidebar.time}</span>
          <button
            className={`icon-btn subtle ${time === 'range' ? 'on' : ''}`}
            title={t.sidebar.customRange}
            onClick={() => openDialog({ kind: 'time-range' })}
            data-testid="time-range"
          >
            <CalendarRange size={14} />
          </button>
        </div>
        {counts.years.length === 0 && <div className="side-empty">{t.sidebar.noArticles}</div>}
        {counts.years.map((y) => {
          const open = openYears.has(y.year);
          const yearActive = time === y.year;
          return (
            <div key={y.year}>
              <div className={`side-item side-year ${yearActive ? 'active' : ''}`}>
                <button className="side-twisty" onClick={() => toggleYear(y.year)} title={open ? t.sidebar.collapse : t.sidebar.expand}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <button
                  className="side-year-label"
                  data-testid={`nav-year-${y.year}`}
                  onClick={() => setTimeSel(yearActive ? null : { kind: 'year', year: y.year })}
                >
                  <span className="side-label">{t.time.year(Number(y.year))}</span>
                  <span className="side-count">{y.count}</span>
                </button>
              </div>
              {open &&
                y.months.map((m) => {
                  const active = time === m.month;
                  return (
                    <Item
                      key={m.month}
                      active={active}
                      indent={2}
                      label={t.time.month(Number(m.month.slice(5)))}
                      count={m.count}
                      testId={`nav-month-${m.month}`}
                      onClick={() => setTimeSel(active ? null : { kind: 'month', month: m.month })}
                    />
                  );
                })}
            </div>
          );
        })}
      </div>

      <div className="side-foot">
        <Item
          active={nav.kind === 'trash'}
          icon={<Trash2 size={15} />}
          label={t.sidebar.trash}
          count={counts.trash}
          onClick={() => setNav(nav.kind === 'trash' ? { kind: 'all' } : { kind: 'trash' })}
          testId="nav-trash"
        />
        <Item
          active={false}
          icon={<Settings2 size={15} />}
          label={t.sidebar.manage}
          onClick={() => openDialog({ kind: 'manage', tab: 'categories' })}
          testId="nav-manage"
        />
      </div>
    </aside>
  );
}
