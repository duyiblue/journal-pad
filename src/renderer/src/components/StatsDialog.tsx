/**
 * “字数统计”对话框。两页：屏幕上这篇文章的明细；整个文件（或者列表里现在列着的那些文章）的统计。
 * 只看不改：打开它、在里面翻看，都不会让任何文章变成“未保存”。
 */

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { TextDetail } from '../../../shared/text';
import { formatStampCompact, formatStampDate, stampYear, toLocalStamp } from '../../../shared/time';
import type { ArticleMeta, DayWords, WordsWritten } from '../../../shared/types';
import { isFiltered, openFromStats, visibleIds } from '../actions';
import { api, errorMessage } from '../api';
import { controller } from '../editor/controller';
import { useT } from '../i18n';
import { calendarOf, daysByDate, groupWords, levelsOf, longestOf, totalsOf, yearsOf, type GroupWords, type YearWords } from '../stats';
import { closeDialog, openDialog, useStore, type DialogState } from '../store';
import { Modal } from './Modal';

type StatsState = Extract<DialogState, { kind: 'stats' }>;
/** 一年的图按什么看：文章的固有时间，还是实际动笔的那天。 */
type Basis = 'date' | 'writing';

/** 几选一的一排小按钮。 */
function Choice<K extends string>(props: {
  value: K;
  options: readonly { key: K; label: string; title?: string }[];
  onChange: (key: K) => void;
  testId: string;
}): React.JSX.Element {
  return (
    <div className="stats-choice">
      {props.options.map(({ key, label, title }) => (
        <button
          key={key}
          className={key === props.value ? 'on' : ''}
          aria-pressed={key === props.value}
          title={title}
          onClick={() => props.onChange(key)}
          data-testid={`${props.testId}-${key}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** 这些文章另外有多少批注：批注不算在文章的字数里，单独写一行。 */
function NotesLine({ articles }: { articles: readonly ArticleMeta[] }): React.JSX.Element | null {
  const t = useT();
  const count = articles.reduce((n, a) => n + a.noteCount, 0);
  if (count === 0) return null;
  return (
    <p className="hint stats-notes" data-testid="stats-notes">
      {t.stats.notes(count, articles.reduce((n, a) => n + a.noteWords, 0))}
    </p>
  );
}

// ---------------------------------------------------------------------------
// 这篇文章
// ---------------------------------------------------------------------------

const PARTS = ['han', 'punct', 'latin', 'numbers', 'other'] as const;

function EntryStats(): React.JSX.Element {
  const t = useT();
  const m = t.stats;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const meta = useStore((s) => (s.currentId ? s.articles.get(s.currentId) : undefined));
  const detail = useMemo(() => (snap.articleId === null ? null : controller.textDetail()), [snap]);
  if (!detail) return <div className="empty-note">{t.status.noArticle}</div>;
  const { all, selection } = detail;

  /** 一行：全文是多少；选中了文字的话，后面一列是选中的部分。part：这一行是字数的一部分，画上它占多大。 */
  const row = (key: string, label: string, value: (d: TextDetail) => number, part = false): React.JSX.Element => (
    <tr key={key} className={part ? 'stats-part' : ''} data-testid={`stat-${key}`}>
      <th scope="row">{label}</th>
      <td className="stats-bar">{part && <i style={{ width: `${all.words ? (value(all) / all.words) * 100 : 0}%` }} />}</td>
      <td>{value(all).toLocaleString()}</td>
      {selection && <td>{value(selection).toLocaleString()}</td>}
    </tr>
  );

  return (
    <>
      <table className="stats-table stats-entry">
        {selection && (
          <thead>
            <tr>
              <td />
              <td />
              <th scope="col">{m.whole}</th>
              <th scope="col">{m.selection}</th>
            </tr>
          </thead>
        )}
        <tbody>
          {row('words', m.words, (d) => d.words)}
          {PARTS.filter((part) => part !== 'other' || all.other > 0).map((part) => row(part, m.parts[part], (d) => d[part], true))}
          {row('words-no-punct', m.wordsNoPunct, (d) => d.words - d.punct)}
          {row('chars', m.chars, (d) => d.chars)}
          {row('chars-with-spaces', m.charsWithSpaces, (d) => d.chars + d.spaces)}
          {row('paragraphs', m.paragraphs, (d) => d.paragraphs)}
          {row('sentences', m.sentences, (d) => d.sentences)}
        </tbody>
      </table>
      <p className="hint">{m.entryHint}</p>
      {meta && <NotesLine articles={[meta]} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// 整个文件
// ---------------------------------------------------------------------------

/**
 * 一年的图：上面十二根柱子是每个月，下面的日历一格是一天，越深写得越多；柱子正对着它那个月的格子。
 * 鼠标指着哪个月、哪一天，底下那一行就写出它的数。
 */
function YearChart({ data, basis, hint }: { data: YearWords; basis: Basis; hint: string }): React.JSX.Element {
  const t = useT();
  const m = t.stats;
  const year = Number(data.year);
  const [pointed, setPointed] = useState<{ label: string; words: WordsWritten | undefined } | null>(null);
  const weeks = useMemo(() => calendarOf(data.year), [data.year]);
  const level = useMemo(() => levelsOf(data.days.values()), [data]);
  const most = Math.max(1, ...data.months.map((w) => w.added));

  const summary = (w: WordsWritten | undefined): string =>
    !w || w.entries === 0 ? m.nothing : basis === 'date' ? m.dateSummary(w.entries, w.added) : m.writingSummary(w.added, w.removed);
  /** 某个月从日历的第几列开始（网格的列从 1 数起）。 */
  const columnOf = (month: number): number =>
    month > 12 ? weeks.length + 1 : weeks.findIndex((week) => week.includes(`${data.year}-${String(month).padStart(2, '0')}-01`)) + 1;

  return (
    <div className="stats-year" onPointerLeave={() => setPointed(null)}>
      <div className="stats-months">
        {data.months.map((w, i) => (
          <div
            key={i}
            className="stats-month"
            style={{ gridColumn: `${columnOf(i + 1)} / ${columnOf(i + 2)}` }}
            onPointerEnter={() => setPointed({ label: t.time.yearMonth(year, i + 1), words: w })}
            data-testid={`stats-month-${i + 1}`}
          >
            <span className="stats-month-words">{w.added > 0 && w.added.toLocaleString()}</span>
            {w.added > 0 && <i style={{ height: `${Math.max(2, (w.added / most) * 64)}px` }} />}
            <span className="stats-tick">{t.time.monthShort(i + 1)}</span>
          </div>
        ))}
      </div>
      <div className="stats-calendar">
        <div className="stats-weekdays">
          {[1, 3, 5].map((day) => (
            <span key={day} className="stats-tick" style={{ gridRow: day }}>
              {t.time.weekdays[day]}
            </span>
          ))}
        </div>
        <div
          className="stats-days"
          onPointerOver={(e) => {
            const day = (e.target as HTMLElement).dataset.day;
            if (day) setPointed({ label: formatStampDate(`${day}T00:00:00`), words: data.days.get(day) });
          }}
        >
          {weeks.flat().map((day, i) => (day ? <i key={i} data-day={day} data-level={level(data.days.get(day)?.added ?? 0)} /> : <span key={i} />))}
        </div>
      </div>
      <div className="stats-foot">
        <span className="stats-readout" data-testid="stats-readout">
          {pointed ? t.common.colon(pointed.label, summary(pointed.words)) : hint}
        </span>
        <span className="stats-scale" aria-hidden="true">
          {m.less}
          {[0, 1, 2, 3, 4].map((n) => (
            <i key={n} data-level={n} />
          ))}
          {m.more}
        </span>
      </div>
    </div>
  );
}

/** 各类别（或各标签）各有几篇、多少字。条的长短和最多的那个比。 */
function Groups({ title, groups, empty, testId }: { title: string; groups: GroupWords[]; empty: string; testId: string }): React.JSX.Element {
  const t = useT();
  if (groups.length === 0) {
    return (
      <section data-testid={testId}>
        <h3>{title}</h3>
        <div className="hint">{empty}</div>
      </section>
    );
  }
  const most = Math.max(1, groups[0]!.words);
  return (
    <section data-testid={testId}>
      <table className="stats-table">
        <thead>
          <tr>
            <th scope="col" colSpan={2}>
              <h3>{title}</h3>
            </th>
            <th scope="col">{t.stats.entries}</th>
            <th scope="col">{t.stats.words}</th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => (
            <tr key={g.id}>
              <th scope="row" title={g.name}>
                {g.name}
              </th>
              <td className="stats-bar">
                <i style={{ width: `${(g.words / most) * 100}%` }} />
              </td>
              <td>{g.entries.toLocaleString()}</td>
              <td>{g.words.toLocaleString()}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function FileStats({ dialog }: { dialog: StatsState }): React.JSX.Element {
  const t = useT();
  const m = t.stats;
  const articles = useStore((s) => s.articles);
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  /** 列表里是不是只列着一部分文章（选了类别、标签、时间，正在搜索，或者在看回收站）。 */
  const narrowed = useStore((s) => s.nav.kind !== 'all') || isFiltered();
  const [basis, setBasis] = useState<Basis>('date');
  const [year, setYear] = useState(() => stampYear(toLocalStamp(Date.now())));
  const [log, setLog] = useState<DayWords[]>([]);
  const [error, setError] = useState('');

  const chosen = useMemo<ArticleMeta[]>(
    () =>
      dialog.scope === 'list'
        ? visibleIds.current.flatMap((id) => articles.get(id) ?? [])
        : [...articles.values()].filter((a) => a.deletedAt === null),
    [articles, dialog.scope],
  );
  const byDate = useMemo(() => daysByDate(chosen), [chosen]);

  useEffect(() => {
    let alive = true;
    api.getWritingLog(chosen.map((a) => a.id)).then(
      (days) => alive && setLog(days),
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [chosen]);

  const totals = useMemo(() => totalsOf(chosen), [chosen]);
  const years = useMemo(() => yearsOf(basis === 'date' ? byDate : log), [basis, byDate, log]);
  const at = years.findIndex((y) => y.year === year);
  // 选着的这一年没有内容（换了范围、换了看法，或者今年还没写）：看最近的一年。
  const shown = at === -1 ? years.length - 1 : at;
  const data = years[shown];
  const turn = (to: number): void => setYear(years[to]!.year);

  return (
    <>
      {narrowed && (
        <Choice
          value={dialog.scope}
          options={[
            { key: 'all', label: m.scope.all },
            { key: 'list', label: m.scope.list },
          ]}
          onChange={(scope) => openDialog({ ...dialog, scope })}
          testId="stats-scope"
        />
      )}
      <dl className="stats-totals">
        {(['entries', 'total', 'average', 'days'] as const).map((key) => (
          <div key={key}>
            <dt>{m[key]}</dt>
            <dd data-testid={`stats-${key}`}>{(key === 'total' ? totals.words : totals[key]).toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      <NotesLine articles={chosen} />
      {chosen.length === 0 && <div className="empty-note">{m.empty}</div>}
      {error && <div className="form-error">{error}</div>}

      {chosen.length > 0 && (
        <>
          <div className="stats-year-head">
            {data && (
              <>
                <button className="icon-btn subtle" title={m.previousYear} disabled={shown === 0} onClick={() => turn(shown - 1)} data-testid="stats-year-prev">
                  <ChevronLeft size={15} />
                </button>
                <strong data-testid="stats-year">{t.time.year(Number(data.year))}</strong>
                <button
                  className="icon-btn subtle"
                  title={m.nextYear}
                  disabled={shown === years.length - 1}
                  onClick={() => turn(shown + 1)}
                  data-testid="stats-year-next"
                >
                  <ChevronRight size={15} />
                </button>
                <span className="hint" data-testid="stats-year-total">
                  {basis === 'date' ? m.dateSummary(data.total.entries, data.total.added) : m.writingSummary(data.total.added, data.total.removed)}
                </span>
              </>
            )}
            <span className="spacer" />
            <Choice
              value={basis}
              options={(['date', 'writing'] as const).map((key) => ({ key, label: m.basis[key], title: m.basisTitle[key] }))}
              onChange={setBasis}
              testId="stats-basis"
            />
          </div>
          {/* 列出来的文章都还没动过笔（比如刚新建的一篇空白文章）：按实际动笔看，哪一年都没有 */}
          {data ? <YearChart data={data} basis={basis} hint={basis === 'date' ? m.dateHint : m.writingHint} /> : <div className="empty-note">{m.nothingWritten}</div>}

          <div className="stats-columns">
            <div>
              <Groups title={m.categories} groups={groupWords(chosen, categories, (a) => [a.categoryId])} empty={m.empty} testId="stats-categories" />
              <h3>{m.longest}</h3>
              <div className="stats-longest" data-testid="stats-longest">
                {longestOf(chosen, 5).map((a) => (
                  <button key={a.id} onClick={() => void openFromStats(a.id)}>
                    <span className="stats-longest-title">{a.title || t.common.untitled}</span>
                    <span>{formatStampCompact(a.inherent, false)}</span>
                    <span>{t.common.words(a.words)}</span>
                  </button>
                ))}
              </div>
            </div>
            <Groups title={m.tags} groups={groupWords(chosen, tags, (a) => a.tagIds)} empty={m.noTags} testId="stats-tags" />
          </div>
        </>
      )}
    </>
  );
}

export function StatsDialog({ dialog }: { dialog: StatsState }): React.JSX.Element {
  const t = useT();
  // 宽度放得下 54 列的日历（从周日开始的闰年，例如 2012 年），外加旁边的滚动条。
  return (
    <Modal title={t.stats.title} width={784} testId="dlg-stats" onClose={closeDialog} closeOnOutsideClick>
      <div className="tabs">
        {(['entry', 'file'] as const).map((tab) => (
          <button key={tab} className={tab === dialog.tab ? 'active' : ''} onClick={() => openDialog({ ...dialog, tab })} data-testid={`stats-tab-${tab}`}>
            {tab === 'entry' ? t.stats.entryTab : t.stats.fileTab}
          </button>
        ))}
      </div>
      {dialog.tab === 'entry' ? <EntryStats /> : <FileStats dialog={dialog} />}
    </Modal>
  );
}
