import { CalendarDays, Check, Folder, Hash, Plus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  formatStamp,
  formatStampCompact,
  inputValueToStamp,
  stampToInputValue,
  toLocalStamp,
} from '../../../shared/time';
import type { ArticleMeta } from '../../../shared/types';
import { createTag, patchArticle, promptNewCategory } from '../actions';
import { useT } from '../i18n';
import { useStore } from '../store';
import { CitedPill } from './CitedDialog';
import { DateField } from './DateField';
import { NotesToggle } from './Notes';
import { Popover } from './Popover';
import { StarPicker } from './Stars';

const NEW_CATEGORY = '__new__';

function CategorySelect({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const t = useT();
  const categories = useStore((s) => s.categories);
  return (
    <label className="meta-pill" title={t.meta.categoryTitle}>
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
        <option value={NEW_CATEGORY}>{t.meta.newCategory}</option>
      </select>
    </label>
  );
}

function TagPicker({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const t = useT();
  const tags = useStore((s) => s.tags);
  const [filter, setFilter] = useState('');
  const assigned = useMemo(() => tags.filter((tag) => meta.tagIds.includes(tag.id)), [tags, meta.tagIds]);
  const needle = filter.trim();
  const shown = needle ? tags.filter((tag) => tag.name.toLowerCase().includes(needle.toLowerCase())) : tags;
  const exact = tags.find((tag) => tag.name.toLowerCase() === needle.toLowerCase());

  const toggle = (id: string): void => {
    const next = meta.tagIds.includes(id) ? meta.tagIds.filter((x) => x !== id) : [...meta.tagIds, id];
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
      {assigned.map((tag) => (
        <span className="tag-chip" key={tag.id} data-testid="meta-tag">
          <Hash size={12} />
          <span className="tag-chip-name">{tag.name}</span>
          {!disabled && (
            <button onClick={() => toggle(tag.id)} title={t.meta.removeTag}>
              <X size={12} />
            </button>
          )}
        </span>
      ))}
      {!disabled && (
        <Popover
          onOpen={() => setFilter('')}
          button={({ toggle: togglePop }) => (
            <button className="meta-add" onClick={togglePop} data-testid="meta-add-tag" title={t.meta.editTags}>
              <Plus size={13} /> {t.meta.tags}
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
                  placeholder={t.meta.tagFilter}
                  value={filter}
                  autoFocus
                  maxLength={60}
                  data-testid="tag-input"
                  onChange={(e) => setFilter(e.target.value)}
                />
              </form>
              <div className="menu-scroll">
                {shown.map((tag) => {
                  const on = meta.tagIds.includes(tag.id);
                  return (
                    <button key={tag.id} className={`menu-item check-item ${on ? 'on' : ''}`} onClick={() => toggle(tag.id)}>
                      <span className="check-box">{on && <Check size={13} />}</span>
                      {tag.name}
                    </button>
                  );
                })}
                {needle && !exact && (
                  <button className="menu-item create-item" onClick={() => void createAndAdd()} data-testid="tag-create">
                    <Plus size={13} /> {t.meta.createTag(needle)}
                  </button>
                )}
                {!needle && tags.length === 0 && <div className="menu-empty">{t.meta.noTags}</div>}
              </div>
            </div>
          )}
        </Popover>
      )}
    </div>
  );
}

function InherentPicker({ meta, disabled }: { meta: ArticleMeta; disabled: boolean }): React.JSX.Element {
  const t = useT();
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
          title={t.meta.inherentTitle}
        >
          <CalendarDays size={14} />
          <span>{formatStamp(meta.inherent)}</span>
        </button>
      )}
    >
      {(close) => (
        <div className="menu time-menu" data-testid="inherent-menu">
          <div className="menu-title">{t.meta.inherent}</div>
          <p className="menu-note">{t.meta.inherentNote}</p>
          <DateField
            type="datetime-local"
            value={draft}
            required
            testId="inherent-input"
            onChange={(value) => {
              setDraft(value);
              const stamp = inputValueToStamp(value, meta.inherent);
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
              {t.meta.now}
            </button>
            <button
              className="btn small"
              onClick={() => {
                const s = `${daysAgo(1).slice(0, 10)}${meta.inherent.slice(10)}`;
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              {t.meta.yesterday}
            </button>
            <button
              className="btn small"
              onClick={() => {
                const s = `${daysAgo(2).slice(0, 10)}${meta.inherent.slice(10)}`;
                set(s);
                setDraft(stampToInputValue(s));
              }}
            >
              {t.meta.dayBefore}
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
              {t.meta.resetToCreated}
            </button>
          </div>
          <div className="menu-note">{t.meta.createdAt(formatStampCompact(toLocalStamp(meta.createdAt)))}</div>
          <div className="menu-actions">
            <button className="btn small primary" onClick={close}>
              {t.common.done}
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
      <StarPicker meta={meta} disabled={disabled} />
      <TagPicker meta={meta} disabled={disabled} />
      <NotesToggle />
      <CitedPill id={meta.id} />
    </div>
  );
}
