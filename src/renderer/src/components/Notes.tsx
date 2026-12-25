/**
 * 批注画成什么样（规则见 editor/notes.ts）。
 *
 * 批一段话的夹在正文里，画在那段话下面：那块地方是编辑器留出来的，内容由这里填进去（最后一段的除外，见 editor/notes.ts 的 NoteGroup）。
 * 批整篇的，和批的那段话已经不在了的，画在文末。
 * 朱红的线、楷体的字：和正文分得开，一眼看得出哪些是当时写的，哪些是后来想的。
 */

import { Eye, EyeOff, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { elapsed, formatStampDate, stampDay, toLocalStamp } from '../../../shared/time';
import { NOTE_MAX_CHARS, type ArticleMeta } from '../../../shared/types';
import { deleteNote, toggleNotes } from '../actions';
import { brief } from '../editor/citation';
import { controller, type NoteGroupView, type NotesView, type NoteView } from '../editor/controller';
import { useT } from '../i18n';
import { imeKey } from '../ime';
import { useStore } from '../store';

function useNotes(): NotesView {
  return useSyncExternalStore(controller.subscribe, controller.getNotes);
}

/** id 这条写完了。原来有字、现在删空了的，问一声是不是要删掉它。 */
function finish(id: string): void {
  if (controller.finishNote(id)) void deleteNote(id);
}

/** 正在写的那条的输入框。没有“提交”：写的字和正文一样随时交给主进程，点了别处就算写完。 */
function NoteInput({ note }: { note: NoteView }): React.JSX.Element {
  const t = useT();
  // 输入框自己记着写到哪儿了：等编辑器那边绕一圈再传回来，光标会跳，输入法也会断。
  const [text, setText] = useState(note.text);
  const ref = useRef<HTMLTextAreaElement>(null);

  useLayoutEffect(() => {
    const input = ref.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
    input.closest('.jp-note')?.scrollIntoView({ block: 'nearest' });
  }, []);

  // 点了别处，等鼠标松开再收起输入框：一收起来，下面的东西就往上移，松手时指针已经不在按下的那个按钮上，那一下就点空了。
  const { id } = note;
  const pressed = useRef(false);
  const left = useRef(false);
  useEffect(() => {
    const down = (): void => {
      pressed.current = true;
    };
    const up = (): void => {
      pressed.current = false;
      if (left.current) setTimeout(() => finish(id));
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
    };
  }, [id]);

  return (
    <textarea
      ref={ref}
      className="jp-note-input"
      value={text}
      rows={1}
      maxLength={NOTE_MAX_CHARS}
      placeholder={t.note.placeholder}
      spellCheck={false}
      data-testid="note-input"
      onChange={(e) => {
        setText(e.target.value);
        controller.writeNote(e.target.value);
      }}
      onFocus={() => {
        left.current = false;
      }}
      onBlur={(e) => {
        if (document.activeElement === e.currentTarget) return; // 只是切到了别的软件：回来接着写
        if (pressed.current) left.current = true;
        else finish(id);
      }}
      onKeyDown={(e) => {
        if (imeKey(e)) return;
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          e.stopPropagation();
          controller.focus(); // 光标回到正文，输入框随之收起
        }
      }}
    />
  );
}

/** 批注的文字，标出文内查找找到的地方。 */
function NoteText({ note }: { note: NoteView }): React.JSX.Element {
  const parts: React.ReactNode[] = [];
  let pos = 0;
  note.found.forEach(([start, end], i) => {
    parts.push(note.text.slice(pos, start), <span key={i} className={i === note.foundActive ? 'jp-find jp-find-active' : 'jp-find'}>{note.text.slice(start, end)}</span>);
    pos = end;
  });
  return (
    <div className="jp-note-text" data-testid="note-text">
      {parts}
      {note.text.slice(pos)}
    </div>
  );
}

function NoteCard(props: { note: NoteView; inherent: string; writing: boolean; editable: boolean; again: boolean; linked: boolean }): React.JSX.Element {
  const { note, inherent, writing, editable, again, linked } = props;
  const t = useT();
  const m = t.note;
  const created = toLocalStamp(note.createdAt);
  const edited = toLocalStamp(note.editedAt);
  const gap = elapsed(inherent, created);
  return (
    <article
      className="jp-note"
      data-note={note.id}
      data-testid="note"
      onMouseEnter={linked ? () => controller.pointAtNote(note.id) : undefined}
      onMouseLeave={linked ? () => controller.pointAtNote(null) : undefined}
    >
      <header className="jp-note-head">
        <time data-testid="note-time">
          {formatStampDate(created, false)} {created.slice(11, 16)}
        </time>
        {gap && <span data-testid="note-later">{m.later(gap.years, gap.months, gap.days)}</span>}
        {stampDay(edited) !== stampDay(created) && <span data-testid="note-edited">{m.edited(formatStampDate(edited, false))}</span>}
        {writing ? (
          <span className="jp-note-tools on">
            <button onClick={() => finish(note.id)} data-testid="note-done">
              {m.done}
            </button>
          </span>
        ) : (
          editable && (
            <span className="jp-note-tools">
              {again && (
                <button onClick={() => controller.annotateAgain(note.id)} data-testid="note-again">
                  {m.again}
                </button>
              )}
              <button title={m.edit} aria-label={m.edit} onClick={() => controller.editNote(note.id)} data-testid="note-edit">
                <Pencil size={13} />
              </button>
              <button title={m.remove} aria-label={m.remove} onClick={() => void deleteNote(note.id)} data-testid="note-delete">
                <Trash2 size={13} />
              </button>
            </span>
          )
        )}
      </header>
      {writing ? <NoteInput note={note} /> : <NoteText note={note} />}
    </article>
  );
}

function NoteGroup({ group, inherent, writing }: { group: NoteGroupView; inherent: string; writing: string | null }): React.JSX.Element {
  const t = useT();
  const editable = useSyncExternalStore(controller.subscribe, () => controller.getSnapshot().editable);
  const { kind, quote, notes } = group;
  const line = quote === null ? '' : brief(quote, kind === 'gone' ? 200 : 40);
  const label = kind === 'entry' ? t.note.onEntry : kind === 'gone' ? (line ? t.note.gone(line) : t.note.goneObject) : line && t.common.quote(line);
  return (
    <>
      {label && (
        <div className="jp-note-label" data-testid="note-label">
          {label}
        </div>
      )}
      {notes.map((note) => (
        <NoteCard
          key={note.id}
          note={note}
          inherent={inherent}
          writing={writing === note.id}
          editable={editable}
          again={kind !== 'gone'}
          linked={kind === 'passage'}
        />
      ))}
    </>
  );
}

/** 夹在正文里的批注：每一组画进编辑器给它留的那个元素里。 */
export function NotesInText({ meta }: { meta: ArticleMeta }): React.JSX.Element {
  const { groups, writing } = useNotes();
  const shown = useStore((s) => s.prefs.showNotes);
  return (
    <>
      {shown &&
        groups
          .filter((g) => g.inside)
          .map((g) => createPortal(<NoteGroup group={g} inherent={meta.inherent} writing={writing} />, controller.noteElement(g.key), g.key))}
    </>
  );
}

/** 正文之后的批注：先是批最后一段的，紧挨着它；隔一道线，是批整篇的，和批的那段话已经不在正文里的。 */
export function NotesAtEnd({ meta }: { meta: ArticleMeta }): React.JSX.Element | null {
  const { groups, writing } = useNotes();
  const shown = useStore((s) => s.prefs.showNotes);
  if (!shown) return null;
  const outside = (passage: boolean): React.JSX.Element[] =>
    groups
      .filter((g) => !g.inside && (g.kind === 'passage') === passage)
      .map((g) => (
        <div key={g.key} className="jp-notes" data-testid={`notes-${g.kind}`}>
          <NoteGroup group={g} inherent={meta.inherent} writing={writing} />
        </div>
      ));
  const rest = outside(false);
  return (
    <>
      {outside(true)}
      {rest.length > 0 && (
        <div className="notes-end" data-testid="notes-end">
          {rest}
        </div>
      )}
    </>
  );
}

/** 标题下面那一行里的“批注 3”：点它收起全部批注，只看原文；再点一次又都出来。一条批注都没有就不显示。 */
export function NotesToggle(): React.JSX.Element | null {
  const t = useT();
  const { count } = useNotes();
  const shown = useStore((s) => s.prefs.showNotes);
  if (count === 0) return null;
  return (
    <button className={`meta-pill meta-notes ${shown ? 'on' : ''}`} title={shown ? t.note.hide : t.note.show} aria-pressed={shown} onClick={toggleNotes} data-testid="notes-toggle">
      {shown ? <Eye size={14} /> : <EyeOff size={14} />}
      <span>{t.note.count(count)}</span>
    </button>
  );
}
