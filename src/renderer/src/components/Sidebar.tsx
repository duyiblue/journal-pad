import { CalendarRange, ChevronDown, ChevronRight, Files, Folder, Hash, Plus, Settings2, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { promptNewCategory, promptNewTag, setNav, setTimeSel, toggleTagFilter } from '../actions';
import { buildCounts } from '../derive';
import { openDialog, setState, useStore } from '../store';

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
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  const articles = useStore((s) => s.articles);
  const nav = useStore((s) => s.nav);
  const tagFilter = useStore((s) => s.tagFilter);
  const tagMode = useStore((s) => s.tagMode);
  const timeSel = useStore((s) => s.timeSel);
  const counts = useMemo(() => buildCounts(articles.values()), [articles]);
  const [openYears, setOpenYears] = useState<Set<string>>(() => new Set());

  const toggleYear = (year: string): void => {
    setOpenYears((prev) => {
      const next = new Set(prev);
      if (next.has(year)) next.delete(year);
      else next.add(year);
      return next;
    });
  };

  const leaveTrash = (): void => {
    if (nav.kind === 'trash') setNav({ kind: 'all' });
  };

  return (
    <aside className="sidebar" data-testid="sidebar">
      <div className="side-scroll">
        <Item
          active={nav.kind === 'all'}
          icon={<Files size={15} />}
          label="全部文章"
          count={counts.total}
          onClick={() => setNav({ kind: 'all' })}
          testId="nav-all"
        />

        <div className="side-head">
          <span>类别</span>
          <button className="icon-btn subtle" title="新建类别" onClick={() => promptNewCategory()} data-testid="add-category">
            <Plus size={14} />
          </button>
        </div>
        {categories.length === 0 && <div className="side-empty">还没有类别</div>}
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
          <span>标签</span>
          {tagFilter.length > 1 && (
            <button
              className="side-mode"
              title="选中多个标签时：同时具有全部标签，还是具有任意一个"
              onClick={() => setState({ tagMode: tagMode === 'all' ? 'any' : 'all' })}
              data-testid="tag-mode"
            >
              {tagMode === 'all' ? '同时满足' : '任一满足'}
            </button>
          )}
          <button className="icon-btn subtle" title="新建标签" onClick={() => promptNewTag()} data-testid="add-tag">
            <Plus size={14} />
          </button>
        </div>
        {tags.length === 0 && <div className="side-empty">还没有标签</div>}
        {tags.map((t) => (
          <Item
            key={t.id}
            active={tagFilter.includes(t.id)}
            icon={<Hash size={15} />}
            label={t.name}
            count={counts.byTag.get(t.id) ?? 0}
            title={`${t.name}（按住 ${navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'} 点击可多选）`}
            onClick={(e) => {
              leaveTrash();
              toggleTagFilter(t.id, e.metaKey || e.ctrlKey || e.shiftKey);
            }}
            testId={`nav-tag-${t.name}`}
          />
        ))}

        <div className="side-head">
          <span>固有时间</span>
          <button
            className="icon-btn subtle"
            title="自定义时间范围…"
            onClick={() => {
              leaveTrash();
              openDialog({ kind: 'time-range' });
            }}
            data-testid="time-range"
          >
            <CalendarRange size={14} />
          </button>
        </div>
        {counts.years.length === 0 && <div className="side-empty">还没有文章</div>}
        {counts.years.map((y) => {
          const open = openYears.has(y.year);
          const yearActive = timeSel?.kind === 'year' && timeSel.year === y.year;
          return (
            <div key={y.year}>
              <div className={`side-item side-year ${yearActive ? 'active' : ''}`}>
                <button className="side-twisty" onClick={() => toggleYear(y.year)} title={open ? '收起' : '展开'}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <button
                  className="side-year-label"
                  data-testid={`nav-year-${y.year}`}
                  onClick={() => {
                    leaveTrash();
                    setTimeSel(yearActive ? null : { kind: 'year', year: y.year });
                  }}
                >
                  <span className="side-label">{Number(y.year)}年</span>
                  <span className="side-count">{y.count}</span>
                </button>
              </div>
              {open &&
                y.months.map((m) => {
                  const active = timeSel?.kind === 'month' && timeSel.month === m.month;
                  return (
                    <Item
                      key={m.month}
                      active={active}
                      indent={2}
                      label={`${Number(m.month.slice(5))}月`}
                      count={m.count}
                      testId={`nav-month-${m.month}`}
                      onClick={() => {
                        leaveTrash();
                        setTimeSel(active ? null : { kind: 'month', month: m.month });
                      }}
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
          label="回收站"
          count={counts.trash}
          onClick={() => setNav(nav.kind === 'trash' ? { kind: 'all' } : { kind: 'trash' })}
          testId="nav-trash"
        />
        <Item
          active={false}
          icon={<Settings2 size={15} />}
          label="管理类别与标签"
          onClick={() => openDialog({ kind: 'manage', tab: 'categories' })}
          testId="nav-manage"
        />
      </div>
    </aside>
  );
}
