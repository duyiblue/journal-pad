import { CalendarDays, Check, Folder, Hash, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  formatStampCompact,
  formatStampDate,
  inputValueToStamp,
  stampToInputValue,
  toLocalStamp,
} from '../../../shared/time';
import type { ArticleMeta } from '../../../shared/types';
import { createTag, patchArticle, promptNewCategory } from '../actions';
import { useStore } from '../store';
import { Popover } from './Popover';

const NEW_CATEGORY = '__new__';

function CategorySelect({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const categories = useStore((s) => s.categories);
  return (
    <label className="meta-pill" title="类别（每篇文章有且只有一个）">
      <Folder size={14} />
      <select
        value={meta.categoryId}
        disabled={disabled}
        data-testid="meta-category"
        onChange={(e) => {
          const v = e.target.value;
          if (v === NEW_CATEGORY) promptNewCategory((id) => void patchArticle(meta.id, { categoryId: id }));
          else void patchArticle(meta.id, { categoryId: v });
        }}
      >
        {categories.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
        <option disabled>──────</option>
        <option value={NEW_CATEGORY}>新建类别…</option>
      </select>
    </label>
  );
}

function TagPicker({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const tags = useStore((s) => s.tags);
  const [filter, setFilter] = useState('');
  const assigned = useMemo(() => tags.filter((t) => meta.tagIds.includes(t.id)), [tags, meta.tagIds]);
  const needle = filter.trim();
  const shown = needle ? tags.filter((t) => t.name.toLowerCase().includes(needle.toLowerCase())) : tags;
  const exact = tags.find((t) => t.name.toLowerCase() === needle.toLowerCase());

  const toggle = (id: string): void => {
    const next = meta.tagIds.includes(id) ? meta.tagIds.filter((t) => t !== id) : [...meta.tagIds, id];
    void patchArticle(meta.id, { tagIds: next });
  };

  const createAndAdd = async (): Promise<void> => {
    if (!needle) return;
    const id = await createTag(needle);
    if (id) {
      // 以最新状态为准，避免覆盖期间发生的其它改动。
      const latest = useStore.getState().articles.get(meta.id);
      const current = latest?.tagIds ?? meta.tagIds;
      if (!current.includes(id)) await patchArticle(meta.id, { tagIds: [...current, id] });
      setFilter('');
    }
  };

  return (
    <div className="meta-tags">
      {assigned.map((t) => (
        <span className="tag-chip" key={t.id} data-testid="meta-tag">
          <Hash size={12} />
          {t.name}
          {!disabled && (
            <button onClick={() => toggle(t.id)} title="移除这个标签">
              <X size={12} />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <Popover
          onOpen={() => setFilter('')}
          button={({ toggle: togglePop }) => (
            <button className="meta-add" onClick={togglePop} data-testid="meta-add-tag" title="添加或移除标签">
              <Plus size={13} /> 标签
            </button>
          )}
        >
          {() => (
            <div className="menu tag-menu" data-testid="tag-menu">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (exact) {
                    toggle(exact.id);
                    setFilter('');
                  } else void createAndAdd();
                }}
              >
                <input
                  className="menu-filter"
                  placeholder="查找或新建标签…"
                  value={filter}
                  autoFocus
                  maxLength={60}
                  data-testid="tag-input"
                  onChange={(e) => setFilter(e.target.value)}
                />
              </form>
              <div className="menu-scroll">
                {shown.map((t) => {
                  const on = meta.tagIds.includes(t.id);
                  return (
                    <button key={t.id} className={`menu-item check-item ${on ? 'on' : ''}`} onClick={() => toggle(t.id)}>
                      <span className="check-box">{on && <Check size={13} />}</span>
                      {t.name}
                    </button>
                  );
                })}
                {needle && !exact && (
                  <button className="menu-item create-item" onClick={() => void createAndAdd()} data-testid="tag-create">
                    <Plus size={13} /> 新建标签“{needle}”
                  </button>
                )}
                {!needle && tags.length === 0 && <div className="menu-empty">还没有标签。输入名字后回车即可新建。</div>}
              </div>
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}

function InherentPicker({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const [draft, setDraft] = useState('');
  const sameAsCreated = meta.inherent === toLocalStamp(meta.createdAt);
  const set = (stamp: string): void => {
    if (stamp !== meta.inherent) void patchArticle(meta.id, { inherent: stamp });
  };
  const daysAgo = (n: number): string => {
    const d = new Date();
    d.setDate(d.getDate() - n);
    return toLocalStamp(d.getTime());
  };

  return (
    <Popover
      onOpen={() => setDraft(stampToInputValue(meta.inherent))}
      button={({ toggle }) => (
        <button
          className={`meta-pill meta-time ${sameAsCreated ? '' : 'changed'}`}
          disabled={disabled}
          onClick={toggle}
          data-testid="meta-inherent"
          title="固有时间：这篇文章写的是哪一天。默认等于创建时间，可以修改。"
        >
          <CalendarDays size={14} />
          <span>
            {formatStampDate(meta.inherent)} {meta.inherent.slice(11, 16)}
          </span>
        </button>
      )}
    >
      {(close) => (
        <div className="menu time-menu" data-testid="inherent-menu">
          <div className="menu-title">固有时间</div>
          <p className="menu-note">这篇文章写的是哪一天、哪一刻。它独立于实际的创建和修改时间，列表默认按它排序。</p>
          <input
            className="text-input"
            type="datetime-local"
            value={draft}
            max="9999-12-31T23:59"
            data-testid="inherent-input"
            onChange={(e) => {
              setDraft(e.target.value);
              const stamp = inputValueToStamp(e.target.value, meta.inherent);
              if (stamp) set(stamp);
            }}
          />
          <div className="quick-row">
            <button
              className="btn small"
              onClick={() => {
                const s = daysAgo(0);
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              现在
            </button>
            <button
              className="btn small"
              onClick={() => {
                const s = `${daysAgo(1).slice(0, 10)}${meta.inherent.slice(10)}`;
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              昨天
            </button>
            <button
              className="btn small"
              onClick={() => {
                const s = `${daysAgo(2).slice(0, 10)}${meta.inherent.slice(10)}`;
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              前天
            </button>
            <button
              className="btn small"
              disabled={sameAsCreated}
              data-testid="inherent-reset"
              onClick={() => {
                const s = toLocalStamp(meta.createdAt);
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              恢复为创建时间
            </button>
          </div>
          <div className="menu-note">实际创建于 {formatStampCompact(toLocalStamp(meta.createdAt))}</div>
          <div className="menu-actions">
            <button className="btn small primary" onClick={close}>
              完成
            </button>
          </div>
        </div>
      )}
    </Popover>
  );
}

export function MetaBar({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  return (
    <div className="meta-bar" data-testid="meta-bar">
      <CategorySelect meta={meta} disabled={disabled} />
      <InherentPicker meta={meta} disabled={disabled} />
      <TagPicker meta={meta} disabled={disabled} />
    </div>
  );
}
