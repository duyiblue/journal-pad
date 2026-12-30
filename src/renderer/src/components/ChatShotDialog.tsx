/**
 * 从聊天截图里取出一段聊天记录：选图片、粘贴、拖进来，认出一条条消息，对照着截图核对，再插入正文。
 * 识别不会全对，所以插入之前一定要给用户看一遍：左边是截图，右边是认出来的。改到哪条，左边就框出哪条；点左边的哪条，右边就到哪条。
 * 怎么认的见 readShot.ts、chatShot.ts。
 */

import { ArrowLeftRight, ImagePlus, Undo2, X } from 'lucide-react';
import { memo, useEffect, useReducer, useRef, useState } from 'react';
import { t as tr } from '../../../shared/i18n';
import { inputValueToStamp, stampDay, stampToInputValue, toLocalStamp } from '../../../shared/time';
import { leaveChatShot, submitChatShot } from '../actions';
import { errorCode, errorMessage, reportError } from '../api';
import { addShot, linesOf, stampOf, type Shot, type ShotBox, type ShotRow } from '../chatShot';
import { otherSide } from '../editor/chat';
import { useT } from '../i18n';
import { readShot } from '../readShot';
import { toast } from '../store';
import { DateField } from './DateField';
import { Modal } from './Modal';

interface State {
  /** 各张截图（blob: 网址）。 */
  pictures: string[];
  rows: ShotRow[];
  name: string;
  /** 截图是哪天的（日期框里的字；没有填全是空的）。 */
  day: string;
  /** 最后一张截图最下面写着的时间，还没有消息可标（见 addShot）。 */
  tail: string | null;
  /** 各张截图加起来，和前一张重复了几条。 */
  repeated: number;
}

type Action =
  | { do: 'add'; picture: string; shot: Shot; day: string }
  | { do: 'name'; name: string }
  | { do: 'day'; day: string }
  | { do: 'edit'; id: number; patch: Partial<Pick<ShotRow, 'side' | 'text' | 'label' | 'time' | 'removed'>> };

function reduce(s: State, action: Action): State {
  switch (action.do) {
    case 'add': {
      const day = s.day || action.day;
      const { rows, repeated } = addShot(s.rows, action.shot, s.pictures.length, s.tail, day);
      return { pictures: [...s.pictures, action.picture], rows, name: s.name || action.shot.name, day, tail: action.shot.tail, repeated: s.repeated + repeated };
    }
    case 'name':
      return { ...s, name: action.name };
    case 'day':
      return { ...s, day: action.day, rows: action.day ? s.rows.map((r) => (r.label ? { ...r, time: stampOf(r.label, action.day) } : r)) : s.rows };
    case 'edit':
      return { ...s, rows: s.rows.map((r) => (r.id === action.id ? { ...r, ...action.patch } : r)) };
  }
}

export function ChatShotDialog(): React.JSX.Element {
  const t = useT();
  const m = t.chatShot;
  const [state, dispatch] = useReducer(reduce, { pictures: [], rows: [], name: '', day: '', tail: null, repeated: 0 });
  const { pictures, rows, name, day, repeated } = state;
  /** 还有几张正在认。 */
  const [reading, setReading] = useState(0);
  /** 正在核对的是哪一条。 */
  const [active, setActive] = useState<number | null>(null);
  const markRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  /** 一张张按先后来：后一张要接在前一张后面。对话框关掉以后，正在认的就不要了。 */
  const add = useRef<(files: File[]) => void>(() => undefined);
  useEffect(() => {
    let open = true;
    let turn = Promise.resolve();
    const urls: string[] = [];
    const readOne = async (file: File): Promise<void> => {
      if (!open) return;
      try {
        const { image, shot } = await readShot(file);
        if (!open) return;
        if (!shot.messages.length) toast(tr().chatShot.nothing(file.name), 'warn');
        else {
          const picture = URL.createObjectURL(image);
          urls.push(picture);
          dispatch({ do: 'add', picture, shot, day: stampDay(toLocalStamp(file.lastModified)) });
        }
      } catch (err) {
        if (!open) return;
        if (errorCode(err) === null) reportError('chatShot', err);
        toast(tr().chatShot.failed(file.name, errorMessage(err)), 'warn');
      } finally {
        if (open) setReading((n) => n - 1);
      }
    };
    add.current = (files) => {
      setReading((n) => n + files.length);
      for (const file of files) turn = turn.then(() => readOne(file));
    };
    const onPaste = ({ clipboardData }: ClipboardEvent): void => {
      // 还有文字的，粘贴的是文字：照常进输入框
      if (!clipboardData?.getData('text/plain')) add.current([...(clipboardData?.files ?? [])]);
    };
    const onDrop = ({ dataTransfer }: DragEvent): void => add.current(byName([...(dataTransfer?.files ?? [])]));
    window.addEventListener('paste', onPaste);
    window.addEventListener('drop', onDrop);
    return () => {
      open = false;
      window.removeEventListener('paste', onPaste);
      window.removeEventListener('drop', onDrop);
      for (const url of urls) URL.revokeObjectURL(url);
    };
  }, []);

  const started = pictures.length > 0;
  // 认出来了：从第一条开始核对
  useEffect(() => {
    if (started) listRef.current?.querySelector('textarea')?.focus();
  }, [started]);
  // 要写花括号：scrollIntoView 现在会返回一个 Promise，交给 React 就成了“收尾时要调用的函数”
  useEffect(() => {
    markRef.current?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const choose = (): void => fileRef.current?.click();
  /** 右边到这一条。 */
  const goTo = (id: number): void => listRef.current?.querySelector<HTMLElement>(`[data-id="${id}"] textarea`)?.focus();
  const ready = linesOf(rows).length;

  return (
    <Modal
      title={m.title}
      testId="dlg-chat-shot"
      width={started ? 960 : 480}
      onClose={() => void leaveChatShot(started)}
      footer={
        started && (
          <>
            <button className="btn" onClick={choose} disabled={reading > 0} title={m.moreTip} data-testid="shot-more">
              <ImagePlus size={14} />
              {m.more}
            </button>
            <span className="hint shot-note" role="status">
              {reading > 0 ? m.reading : repeated > 0 ? m.repeated(repeated) : null}
            </span>
            <button className="btn" onClick={() => void leaveChatShot(started)}>
              {t.common.cancel}
            </button>
            <button className="btn primary" disabled={reading > 0 || ready === 0} onClick={() => submitChatShot(name, rows)} data-testid="shot-insert">
              {t.chat.insert(ready)}
            </button>
          </>
        )
      }
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*,.heic,.heif"
        multiple
        hidden
        data-testid="shot-file"
        onChange={(e) => {
          add.current(byName([...(e.target.files ?? [])]));
          e.target.value = ''; // 再选同一张也要认
        }}
      />
      {!started ? (
        <div className="shot-drop">
          <p>{reading > 0 ? m.reading : m.drop}</p>
          <button className="btn primary" onClick={choose} disabled={reading > 0} autoFocus data-testid="shot-choose">
            {m.choose}
          </button>
          <p className="hint">{m.local}</p>
        </div>
      ) : (
        <div className="shot">
          <div className="shot-pictures" data-testid="shot-pictures">
            {pictures.map((url, i) => (
              <div key={url} className="shot-picture">
                <img src={url} alt="" />
                {rows.map(({ id, shot, read }) => {
                  const on = id === active;
                  if (shot !== i) return null;
                  return <div key={id} className={`shot-spot ${on ? 'on' : ''}`} ref={on ? markRef : null} style={percent(read.box)} onClick={() => goTo(id)} data-testid={on ? 'shot-mark' : 'shot-spot'} />;
                })}
              </div>
            ))}
          </div>
          <div className="shot-side">
            <div className="shot-fields">
              <label>
                <span className="field-label">{t.chat.nameHint}</span>
                <input className="text-input" value={name} spellCheck={false} data-testid="shot-name" onChange={(e) => dispatch({ do: 'name', name: e.target.value })} />
              </label>
              {rows.some((r) => r.label) && (
                <div>
                  <label className="field-label" htmlFor="shot-day" title={m.dayTip}>
                    {m.day}
                  </label>
                  <DateField type="date" id="shot-day" required value={day} testId="shot-day" onChange={(value) => dispatch({ do: 'day', day: value })} />
                </div>
              )}
            </div>
            <p className="hint">{m.check}</p>
            <div className="shot-rows" ref={listRef}>
              {rows.map((row) => (
                <Row key={row.id} row={row} dispatch={dispatch} onActive={setActive} />
              ))}
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** 一次选了、拖了好几张：按文件名排先后（截图的文件名里是时间或者顺序号）。 */
function byName(files: File[]): File[] {
  return files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function percent({ x, y, w, h }: ShotBox): React.CSSProperties {
  const of = (n: number): string => `${n * 100}%`;
  return { left: of(x), top: of(y), width: of(w), height: of(h) };
}

/** 一条消息：气泡里的字能改，旁边两个按钮是换人说、去掉。去掉了的变灰，留在原处，再点一下就放回来。 */
const Row = memo(function Row(props: { row: ShotRow; dispatch: React.Dispatch<Action>; onActive: (id: number) => void }): React.JSX.Element {
  const { row, dispatch, onActive } = props;
  const { id, side, text, time, read, removed } = row;
  const t = useT();
  const m = t.chatShot;
  /** 正在改的时间，框里现在的字：没有填全的时候，time 是 null。 */
  const [typed, setTyped] = useState<string | null>(null);
  const edit = (patch: Extract<Action, { do: 'edit' }>['patch']): void => dispatch({ do: 'edit', id, patch });
  /** 提醒用户看一眼的。字改过了、不要了，就是看过了。 */
  const note = text !== read.text || removed ? null : read.doubtful ? m.doubtful : read.cut ? m.cut : read.emoji ? m.emoji : null;
  const shown = row.label && time ? stampToInputValue(time) : (typed ?? (time && stampToInputValue(time)));

  return (
    <div className={`shot-row ${removed ? 'removed' : ''}`} data-side={side} data-id={id} data-testid="shot-row" onFocus={() => onActive(id)}>
      {shown !== null && (
        <div className="shot-time">
          <DateField
            type="datetime-local"
            value={shown}
            testId="shot-time"
            onChange={(value) => {
              setTyped(value);
              edit({ label: null, time: inputValueToStamp(value) });
            }}
          />
          <button
            className="icon-btn subtle"
            title={t.chat.removeTime}
            data-testid="shot-time-remove"
            onClick={() => {
              setTyped(null);
              edit({ label: null, time: null });
            }}
          >
            <X size={13} />
          </button>
        </div>
      )}
      <div className="shot-line">
        <textarea
          rows={1}
          value={text}
          spellCheck={false}
          placeholder={m.blank}
          readOnly={removed}
          data-testid="shot-text"
          onChange={(e) => edit({ text: e.target.value })}
        />
        <button className="icon-btn subtle" title={t.chat.ops.switchSide} disabled={removed} onClick={() => edit({ side: otherSide(side) })} data-testid="shot-switch">
          <ArrowLeftRight size={13} />
        </button>
        <button className="icon-btn subtle" title={removed ? m.putBack : t.chat.remove} onClick={() => edit({ removed: !removed })} data-testid="shot-remove">
          {removed ? <Undo2 size={13} /> : <X size={13} />}
        </button>
      </div>
      {note && (
        <div className="shot-doubt" data-testid="shot-doubt">
          {note}
        </div>
      )}
    </div>
  );
});
