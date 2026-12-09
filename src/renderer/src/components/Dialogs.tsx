import { Editor } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { APP_NAME, APP_NAME_EN, FILE_EXTENSION } from '../../../shared/brand';
import { formatInstant } from '../../../shared/time';
import type { ArticleHistory, DocJson } from '../../../shared/types';
import {
  applyRecovery,
  closeFile,
  deleteCategory,
  deleteCategoryMoving,
  deleteTag,
  discardRecovery,
  moveInList,
  promptNewCategory,
  promptNewTag,
  renameCategory,
  renameTag,
  restoreVersion,
  setTimeSel,
  submitChangePassword,
  submitCreate,
  submitOpen,
  updatePrefs,
} from '../actions';
import { api, errorCode, errorMessage } from '../api';
import { buildCounts } from '../derive';
import { buildDoc, controller } from '../editor/controller';
import { createExtensions } from '../editor/extensions';
import { availableCuratedFonts, fontLabel, NAMED_SIZES, NUMERIC_SIZES } from '../editor/fonts';
import { imeKey } from '../ime';
import { closeDialog, openDialog, useStore, type DialogState } from '../store';

// ---------------------------------------------------------------------------
// 基础部件
// ---------------------------------------------------------------------------

/** 第一个对话框打开之前，焦点在页面的哪里。全部对话框关掉之后放回去。 */
let focusBeforeDialogs: HTMLElement | null = null;

const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]';

/**
 * 模态对话框。打开期间，后面的页面是“惰性”的（App.tsx 给它加了 inert）：点不到、Tab 不到，
 * 键盘输入也不会落到后面的文章里——焦点一定在对话框之内。
 */
function Modal(props: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose?: () => void;
  width?: number;
  testId?: string;
}): React.JSX.Element {
  const { onClose } = props;
  const boxRef = useRef<HTMLDivElement>(null);

  // 在渲染阶段记下焦点原来的位置（早于对话框里的 autoFocus，也早于后面的页面变成惰性）。
  useState(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== document.body && !active.closest('.modal-overlay')) {
      focusBeforeDialogs = active;
    }
    return null;
  });

  useEffect(() => {
    const box = boxRef.current;
    // 对话框里没有自己要焦点的控件时，让对话框本身拿到焦点。
    if (box && !box.contains(document.activeElement)) box.focus();
    return () => {
      // 只是换成了另一个对话框：焦点先不还。
      if (document.querySelector('.modal-overlay')) return;
      const back = focusBeforeDialogs;
      focusBeforeDialogs = null;
      if (back?.isConnected) back.focus();
    };
  }, []);

  useEffect(() => {
    if (!onClose) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !imeKey(e)) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  /** Tab 只在对话框里面转。 */
  const onTab = (e: React.KeyboardEvent): void => {
    if (e.key !== 'Tab') return;
    const box = boxRef.current;
    if (!box) return;
    const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => el.tabIndex >= 0 && !el.hasAttribute('disabled') && el.offsetParent !== null,
    );
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (!first || !last) {
      e.preventDefault();
      box.focus();
    } else if (e.shiftKey ? active === first || active === box : active === last) {
      e.preventDefault();
      (e.shiftKey ? last : first).focus();
    }
  };

  return (
    <div className="modal-overlay" onKeyDown={onTab}>
      <div
        className="modal"
        ref={boxRef}
        tabIndex={-1}
        style={{ width: props.width ?? 440 }}
        role="dialog"
        aria-modal="true"
        data-testid={props.testId}
      >
        <div className="modal-head">
          <h2>{props.title}</h2>
          {onClose && (
            <button className="icon-btn subtle" onClick={onClose} title="关闭">
              <X size={16} />
            </button>
          )}
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

function PasswordField(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoFocus?: boolean;
  testId?: string;
  disabled?: boolean;
  inputRef?: React.RefObject<HTMLInputElement | null>;
}): React.JSX.Element {
  const [visible, setVisible] = useState(false);
  const [caps, setCaps] = useState(false);
  return (
    <div className="pw-field">
      <div className="pw-input">
        <input
          ref={props.inputRef}
          type={visible ? 'text' : 'password'}
          value={props.value}
          placeholder={props.placeholder}
          autoFocus={props.autoFocus}
          disabled={props.disabled}
          data-testid={props.testId}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => props.onChange(e.target.value)}
          onKeyDown={(e) => setCaps(e.getModifierState('CapsLock'))}
          onKeyUp={(e) => setCaps(e.getModifierState('CapsLock'))}
          onBlur={() => setCaps(false)}
        />
        <button
          type="button"
          className="icon-btn subtle"
          tabIndex={-1}
          title={visible ? '隐藏密码' : '显示密码'}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </div>
      {caps && <div className="pw-caps">大写锁定已打开</div>}
    </div>
  );
}

const MIN_PASSWORD = 6;

function strengthOf(pw: string): { level: 0 | 1 | 2 | 3; label: string } {
  const len = [...pw].length;
  let classes = 0;
  if (/[a-z]/.test(pw)) classes++;
  if (/[A-Z]/.test(pw)) classes++;
  if (/[0-9]/.test(pw)) classes++;
  if (/[^A-Za-z0-9]/.test(pw)) classes++;
  if (len < MIN_PASSWORD) return { level: 0, label: `至少 ${MIN_PASSWORD} 个字符` };
  if (len < 8 || (len < 10 && classes <= 1)) return { level: 1, label: '强度：较弱，容易被暴力破解' };
  if (len < 12 && classes < 3) return { level: 2, label: '强度：一般' };
  return { level: 3, label: '强度：较强' };
}

function StrengthBar({ password }: { password: string }): React.JSX.Element | null {
  if (!password) return null;
  const s = strengthOf(password);
  return (
    <div className={`pw-strength level-${s.level}`}>
      <div className="pw-strength-bar">
        <i />
        <i />
        <i />
      </div>
      <span>{s.label}</span>
    </div>
  );
}

function baseName(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const ext = `.${FILE_EXTENSION}`;
  return name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name;
}

// ---------------------------------------------------------------------------
// 密码：打开 / 新建 / 修改
// ---------------------------------------------------------------------------

/** 密码框关掉时还没进入文件（用户取消了，或者换成了别的文件）：告诉主进程这个窗口不再等这个路径。 */
function useReleaseOnClose(kind: 'open' | 'create', path: string): void {
  useEffect(
    () => () => {
      if (useStore.getState().phase !== 'workspace') void api.releaseOffer(kind, path).catch(() => undefined);
    },
    [kind, path],
  );
}

function PasswordOpenDialog({ path }: { path: string }): React.JSX.Element {
  useReleaseOnClose('open', path);
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wrongCount, setWrongCount] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = async (): Promise<void> => {
    if (busy || !pw) return;
    setBusy(true);
    setError('');
    try {
      await submitOpen(path, pw);
    } catch (err) {
      const wrong = errorCode(err) === 'BAD_PASSWORD';
      if (wrong) setWrongCount((n) => n + 1);
      setError(wrong ? '密码不正确，请再试一次。' : errorMessage(err));
      setBusy(false);
      requestAnimationFrame(() => inputRef.current?.select());
    }
  };

  return (
    <Modal
      title="输入密码"
      testId="dlg-open"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !pw} data-testid="pw-submit">
            {busy ? '正在解锁…' : '打开'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="dialog-lead">
          打开 <strong>{baseName(path)}</strong>
        </p>
        <p className="dialog-path" title={path}>
          {path}
        </p>
        <PasswordField value={pw} onChange={setPw} placeholder="这个文件的密码" autoFocus testId="pw-input" disabled={busy} inputRef={inputRef} />
        {error && (
          <div className="form-error" data-testid="pw-error">
            {error}
          </div>
        )}
        {wrongCount >= 3 && (
          <p className="hint" data-testid="pw-hint">
            试了几次都不对？留意大小写锁定和输入法。密码无法找回；另外，文件开头的一小段如果损坏了，也会表现为“密码不正确”——
            那种情况可以到自动备份里找前几天的版本（位置见“帮助 › 使用说明”）。
          </p>
        )}
      </form>
    </Modal>
  );
}

function PasswordCreateDialog({ path }: { path: string }): React.JSX.Element {
  useReleaseOnClose('create', path);
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const tooShort = [...pw].length < MIN_PASSWORD;
  const mismatch = again.length > 0 && pw !== again;
  const ready = !tooShort && pw === again && ack && !busy;

  const submit = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await submitCreate(path, pw);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="为新文件设置密码"
      testId="dlg-create"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!ready} data-testid="pw-submit">
            {busy ? '正在创建…' : '创建文件'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <p className="dialog-lead">
          新文件 <strong>{baseName(path)}</strong>
        </p>
        <p className="dialog-path" title={path}>
          {path}
        </p>
        <label className="field-label">密码</label>
        <PasswordField value={pw} onChange={setPw} placeholder={`至少 ${MIN_PASSWORD} 个字符，越长越安全`} autoFocus testId="pw-input" disabled={busy} />
        <StrengthBar password={pw} />
        <label className="field-label">再输入一次</label>
        <PasswordField value={again} onChange={setAgain} placeholder="确认密码" testId="pw-again" disabled={busy} />
        {mismatch && <div className="form-error">两次输入的密码不一样。</div>}
        <div className="callout warn">
          这个文件的全部内容都用这个密码加密。<strong>密码没有任何找回办法</strong>——忘记密码，文件就永远打不开了。
        </div>
        <label className="check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="pw-ack" disabled={busy} />
          <span>我已记牢这个密码</span>
        </label>
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}

function PasswordChangeDialog(): React.JSX.Element {
  const dirty = useStore((s) => s.info?.dirty ?? false);
  const [oldPw, setOldPw] = useState('');
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const tooShort = [...pw].length < MIN_PASSWORD;
  const mismatch = again.length > 0 && pw !== again;
  const ready = oldPw.length > 0 && !tooShort && pw === again && !busy;

  const submit = async (): Promise<void> => {
    if (!ready) return;
    setBusy(true);
    setError('');
    try {
      await submitChangePassword(oldPw, pw);
    } catch (err) {
      setError(errorCode(err) === 'BAD_PASSWORD' ? '当前密码不正确。' : errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title="修改密码"
      testId="dlg-change-pw"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!ready} data-testid="pw-submit">
            {busy ? '正在重新加密…' : '修改密码'}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field-label">当前密码</label>
        <PasswordField value={oldPw} onChange={setOldPw} autoFocus testId="pw-old" disabled={busy} />
        <label className="field-label">新密码</label>
        <PasswordField value={pw} onChange={setPw} placeholder={`至少 ${MIN_PASSWORD} 个字符`} testId="pw-input" disabled={busy} />
        <StrengthBar password={pw} />
        <label className="field-label">再输入一次新密码</label>
        <PasswordField value={again} onChange={setAgain} testId="pw-again" disabled={busy} />
        {mismatch && <div className="form-error">两次输入的新密码不一样。</div>}
        <div className="callout">
          修改后，磁盘上的文件会立刻用新密码重新加密，旧密码随即失效；用旧密码加密的自动备份会被清除。
          {dirty && ' 你当前未保存的修改不受影响，仍需另行保存。'}
        </div>
        {error && (
          <div className="form-error" data-testid="pw-error">
            {error}
          </div>
        )}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 崩溃恢复
// ---------------------------------------------------------------------------

function RecoveryDialog(): React.JSX.Element | null {
  const recovery = useStore((s) => s.recovery);
  const [busy, setBusy] = useState(false);
  if (!recovery) return null;
  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title="发现上次没有保存的内容"
      width={500}
      testId="dlg-recovery"
      footer={
        <>
          <button className="btn" disabled={busy} onClick={() => void run(closeFile)}>
            稍后再决定（关闭文件）
          </button>
          <span className="spacer" />
          <button className="btn danger" disabled={busy} onClick={() => void run(discardRecovery)} data-testid="recovery-discard">
            放弃这些内容…
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void run(applyRecovery)} data-testid="recovery-apply">
            恢复
          </button>
        </>
      }
    >
      <p>
        上次使用时，软件没有正常关闭（可能是崩溃、断电或被强制退出）。当时有{' '}
        {recovery.articleCount > 0 ? (
          <>
            <strong>{recovery.articleCount}</strong> 篇文章的修改{recovery.otherChanges && '（以及类别、标签的改动）'}
          </>
        ) : (
          '对类别、标签的改动'
        )}
        还没有保存，最后记录于 <strong>{formatInstant(recovery.writtenAt, true)}</strong>。
      </p>
      <p>
        选择“恢复”会把这些修改找回来，作为<strong>未保存的修改</strong>放回文件里：你可以检查之后再决定是否保存。
      </p>
      {!recovery.baseMatches && (
        <div className="callout warn">
          注意：这些修改是在较早的一版文件（保存于 {recovery.baseSavedAt ? formatInstant(recovery.baseSavedAt) : '未知时间'}
          ）之上做的，而磁盘上现在是另一版。恢复会用它们替换相应文章现在的内容——请恢复后仔细核对再保存。
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 通用输入框
// ---------------------------------------------------------------------------

function PromptDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'prompt' }> }): React.JSX.Element {
  const [value, setValue] = useState(dialog.initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const message = await dialog.submit(value);
    if (message !== null) {
      setError(message);
      setBusy(false);
    }
  };

  return (
    <Modal
      title={dialog.title}
      testId="dlg-prompt"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            取消
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !value.trim()} data-testid="prompt-ok">
            {dialog.confirmLabel}
          </button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <label className="field-label">{dialog.label}</label>
        <input
          className="text-input"
          value={value}
          autoFocus
          maxLength={60}
          placeholder={dialog.placeholder}
          data-testid="prompt-input"
          onChange={(e) => {
            setValue(e.target.value);
            setError('');
          }}
        />
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 管理类别与标签
// ---------------------------------------------------------------------------

function ManageRow(props: {
  name: string;
  count: number;
  first: boolean;
  last: boolean;
  onRename: (name: string) => Promise<string | null>;
  onDelete: () => void;
  onMove: (dir: -1 | 1) => void;
}): React.JSX.Element {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(props.name);
  const [error, setError] = useState('');
  /** 按了 Esc 放弃：随后输入框消失时触发的“失焦”不能再把改了一半的名字交上去。 */
  const cancelled = useRef(false);

  const commit = async (): Promise<void> => {
    if (cancelled.current) return;
    if (value.trim() === props.name) {
      setEditing(false);
      return;
    }
    const message = await props.onRename(value);
    if (message) setError(message);
    else {
      setEditing(false);
      setError('');
    }
  };

  return (
    <li className="manage-row">
      {editing ? (
        <form
          className="manage-edit"
          onSubmit={(e) => {
            e.preventDefault();
            void commit();
          }}
        >
          <input
            className="text-input"
            value={value}
            autoFocus
            maxLength={60}
            onChange={(e) => {
              setValue(e.target.value);
              setError('');
            }}
            onKeyDown={(e) => {
              // 输入法选词时按 Esc 是取消选词。
              if (e.key === 'Escape' && !imeKey(e)) {
                e.stopPropagation();
                cancelled.current = true;
                setEditing(false);
                setValue(props.name);
                setError('');
              }
            }}
            onBlur={() => void commit()}
          />
          {error && <div className="form-error">{error}</div>}
        </form>
      ) : (
        <>
          <span className="manage-name">{props.name}</span>
          <span className="manage-count">{props.count} 篇</span>
          <button className="icon-btn subtle" title="上移" disabled={props.first} onClick={() => props.onMove(-1)}>
            <ArrowUp size={14} />
          </button>
          <button className="icon-btn subtle" title="下移" disabled={props.last} onClick={() => props.onMove(1)}>
            <ArrowDown size={14} />
          </button>
          <button
            className="icon-btn subtle"
            title="重命名"
            onClick={() => {
              cancelled.current = false;
              setValue(props.name);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
          <button className="icon-btn subtle" title="删除" onClick={props.onDelete}>
            <Trash2 size={14} />
          </button>
        </>
      )}
    </li>
  );
}

function ManageDialog({ tab }: { tab: 'categories' | 'tags' }): React.JSX.Element {
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  const articles = useStore((s) => s.articles);
  const counts = useMemo(() => {
    const byCategory = new Map<string, number>();
    const byTag = new Map<string, number>();
    for (const a of articles.values()) {
      byCategory.set(a.categoryId, (byCategory.get(a.categoryId) ?? 0) + 1);
      for (const t of a.tagIds) byTag.set(t, (byTag.get(t) ?? 0) + 1);
    }
    return { byCategory, byTag };
  }, [articles]);

  const isCat = tab === 'categories';
  const list = isCat ? categories : tags;

  return (
    <Modal title="管理类别与标签" width={480} testId="dlg-manage" onClose={closeDialog}>
      <div className="tabs">
        <button className={isCat ? 'active' : ''} onClick={() => openDialog({ kind: 'manage', tab: 'categories' })}>
          类别（{categories.length}）
        </button>
        <button className={!isCat ? 'active' : ''} onClick={() => openDialog({ kind: 'manage', tab: 'tags' })}>
          标签（{tags.length}）
        </button>
      </div>
      <p className="hint">
        {isCat ? '每篇文章有且只有一个类别。' : '一篇文章可以没有标签，也可以有多个标签。'}
        篇数包含回收站里的文章。
      </p>
      {list.length === 0 ? (
        <div className="empty-note">{isCat ? '还没有类别。' : '还没有标签。'}</div>
      ) : (
        <ul className="manage-list">
          {list.map((item, i) => (
            <ManageRow
              key={item.id}
              name={item.name}
              count={(isCat ? counts.byCategory : counts.byTag).get(item.id) ?? 0}
              first={i === 0}
              last={i === list.length - 1}
              onRename={(name) => (isCat ? renameCategory(item.id, name) : renameTag(item.id, name))}
              onDelete={() => void (isCat ? deleteCategory(item.id) : deleteTag(item.id))}
              onMove={(dir) => void moveInList(isCat ? 'category' : 'tag', item.id, dir)}
            />
          ))}
        </ul>
      )}
      <button
        className="btn"
        onClick={() => {
          const back = (): void => openDialog({ kind: 'manage', tab });
          if (isCat) promptNewCategory(back);
          else promptNewTag(back);
        }}
      >
        <Plus size={14} /> {isCat ? '新建类别' : '新建标签'}
      </button>
    </Modal>
  );
}

function DeleteCategoryDialog({ id }: { id: string }): React.JSX.Element | null {
  const categories = useStore((s) => s.categories);
  const articles = useStore((s) => s.articles);
  const cat = categories.find((c) => c.id === id);
  const others = categories.filter((c) => c.id !== id);
  const [target, setTarget] = useState(others[0]?.id ?? '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!cat) return null;
  const count = [...articles.values()].filter((a) => a.categoryId === id).length;

  const submit = async (): Promise<void> => {
    if (!target || busy) return;
    setBusy(true);
    const message = await deleteCategoryMoving(id, target);
    if (message) {
      setError(message);
      setBusy(false);
    } else closeDialog();
  };

  return (
    <Modal
      title={`删除类别“${cat.name}”`}
      testId="dlg-delete-category"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button className="btn danger" disabled={!target || busy} onClick={() => void submit()}>
            移动文章并删除类别
          </button>
        </>
      }
    >
      <p>
        这个类别下有 <strong>{count}</strong> 篇文章（包含回收站里的）。每篇文章都必须属于一个类别，所以删除之前，需要先决定把它们移到哪里。
      </p>
      {others.length === 0 ? (
        <div className="callout warn">这是唯一的类别，没有别处可移。请先新建另一个类别。</div>
      ) : (
        <>
          <label className="field-label">把这些文章移动到</label>
          <select className="text-input" value={target} onChange={(e) => setTarget(e.target.value)}>
            {others.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </>
      )}
      {error && <div className="form-error">{error}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 历史版本与修改记录
// ---------------------------------------------------------------------------

function DocPreview({ doc }: { doc: DocJson | null }): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !doc) return;
    const editor = new Editor({
      element: el,
      extensions: createExtensions(),
      editable: false,
      injectCSS: false,
      editorProps: { attributes: { class: 'jp-doc' } },
    });
    const { node } = buildDoc(editor.schema, doc);
    editor.view.updateState(EditorState.create({ doc: node, plugins: editor.state.plugins }));
    return () => editor.destroy();
  }, [doc]);
  return <div className="history-doc" ref={ref} />;
}

type HistoryEntry =
  | { key: string; kind: 'unsaved'; t: number }
  | { key: string; kind: 'current'; t: number }
  | { key: string; kind: 'version'; t: number; title: string; words: number }
  | { key: string; kind: 'thinned'; t: number };

function HistoryDialog({ articleId }: { articleId: string }): React.JSX.Element | null {
  const meta = useStore((s) => s.articles.get(articleId));
  // 屏幕上是不是正显示着这篇文章、而且可以编辑：只有这样，“恢复”才有地方可写。
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const onScreen = useStore((s) => s.currentId === articleId) && snap.articleId === articleId;
  const [history, setHistory] = useState<ArticleHistory | null>(null);
  const [selected, setSelected] = useState<string>('');
  const [preview, setPreview] = useState<{ key: string; title: string; doc: DocJson } | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api.getHistory(articleId).then(
      (h) => alive && setHistory(h),
      (err: unknown) => alive && setError(errorMessage(err)),
    );
    return () => {
      alive = false;
    };
  }, [articleId]);

  const entries = useMemo<HistoryEntry[]>(() => {
    if (!history || !meta) return [];
    const out: HistoryEntry[] = [];
    if (meta.dirty) out.push({ key: 'unsaved', kind: 'unsaved', t: meta.editedAt });
    const versionTimes = new Set(history.versions.map((v) => v.t));
    const lastSaved = history.modified.length ? history.modified[history.modified.length - 1]! : null;
    if (lastSaved !== null) out.push({ key: 'current', kind: 'current', t: lastSaved });
    const rest: HistoryEntry[] = history.versions.map((v) => ({ key: `v${v.t}`, kind: 'version', t: v.t, title: v.title, words: v.words }));
    for (const t of history.modified.slice(0, -1)) {
      if (!versionTimes.has(t)) rest.push({ key: `m${t}`, kind: 'thinned', t });
    }
    rest.sort((a, b) => b.t - a.t);
    return [...out, ...rest];
  }, [history, meta]);

  useEffect(() => {
    if (!selected && entries.length > 0) {
      const firstVersion = entries.find((e) => e.kind === 'version');
      setSelected((firstVersion ?? entries[0]!).key);
    }
  }, [entries, selected]);

  const entry = entries.find((e) => e.key === selected);

  useEffect(() => {
    if (!entry) return;
    let alive = true;
    if (entry.kind === 'version') {
      api.getVersion(articleId, entry.t).then(
        (v) => alive && setPreview({ key: entry.key, title: v.title, doc: v.doc }),
        (err: unknown) => alive && setError(errorMessage(err)),
      );
    } else if (onScreen && (entry.kind === 'unsaved' || (entry.kind === 'current' && !meta?.dirty))) {
      setPreview({ key: entry.key, title: useStore.getState().titleDraft, doc: controller.editor.getJSON() as DocJson });
    } else {
      setPreview(null);
    }
    return () => {
      alive = false;
    };
  }, [entry?.key, articleId, onScreen]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!meta) return null;
  const canRestore =
    entry?.kind === 'version' && preview?.key === entry.key && meta.deletedAt === null && onScreen && snap.editable;

  const restore = (): void => {
    if (!canRestore || !preview) return;
    restoreVersion(articleId, preview);
    closeDialog();
  };

  const label = (e: HistoryEntry): string => {
    if (e.kind === 'unsaved') return '正在编辑（尚未保存）';
    if (e.kind === 'current') return meta.dirty ? '上次保存的版本' : '当前版本';
    return formatInstant(e.t, true);
  };

  return (
    <Modal
      title="历史版本与修改记录"
      width={860}
      testId="dlg-history"
      onClose={closeDialog}
      footer={
        <>
          <span className="hint">
            每次保存时，内容有变化的文章会留下一个旧版本。较早的版本会自动精简（24 小时内全部保留；30 天内每小时一个；更早每天一个）。
          </span>
          <span className="spacer" />
          <button className="btn" onClick={closeDialog}>
            关闭
          </button>
          <button className="btn primary" disabled={!canRestore} onClick={restore} data-testid="history-restore">
            恢复到这个版本
          </button>
        </>
      }
    >
      <div className="history">
        <div className="history-list">
          <div className="history-created">创建于 {formatInstant(meta.createdAt, true)}</div>
          {error && <div className="form-error">{error}</div>}
          {!history && !error && <div className="empty-note">正在读取…</div>}
          {history && entries.length === 0 && <div className="empty-note">这篇文章还没有保存过。</div>}
          <ul>
            {entries.map((e) => (
              <li key={e.key}>
                <button
                  className={`history-item ${e.key === selected ? 'active' : ''} ${e.kind === 'thinned' ? 'thinned' : ''}`}
                  onClick={() => setSelected(e.key)}
                  data-kind={e.kind}
                >
                  <span className="history-time">{label(e)}</span>
                  <span className="history-sub">
                    {e.kind === 'version' && `${e.words} 字 · 可恢复`}
                    {e.kind === 'thinned' && '有修改记录，内容已精简'}
                    {e.kind === 'current' && `修改于 ${formatInstant(e.t, true)}`}
                    {e.kind === 'unsaved' && `修改于 ${formatInstant(e.t, true)}`}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="history-preview">
          {preview ? (
            <>
              <div className="history-title">{preview.title || '无标题'}</div>
              <DocPreview doc={preview.doc} />
            </>
          ) : (
            <div className="empty-note">
              {entry?.kind === 'thinned'
                ? '这次修改只保留了时间记录，当时的内容已被自动精简。'
                : entry?.kind === 'current'
                  ? '这是磁盘上已保存的版本。想回到它，可以撤销，或使用“文件 › 放弃未保存的修改”。'
                  : '选择左侧的一个版本查看内容。'}
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 自定义时间范围
// ---------------------------------------------------------------------------

function TimeRangeDialog(): React.JSX.Element {
  const current = useStore((s) => s.timeSel);
  const [from, setFrom] = useState(current?.kind === 'range' ? current.from : '');
  const [to, setTo] = useState(current?.kind === 'range' ? current.to : '');
  const invalid = !!from && !!to && from > to;
  return (
    <Modal
      title="按固有时间筛选"
      testId="dlg-time-range"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            取消
          </button>
          <button
            className="btn primary"
            disabled={invalid || (!from && !to)}
            data-testid="time-range-ok"
            onClick={() => {
              setTimeSel({ kind: 'range', from, to });
              closeDialog();
            }}
          >
            筛选
          </button>
        </>
      }
    >
      <p className="hint">只显示固有时间落在这个范围内的文章。两端都包含；留空表示不限。</p>
      <div className="range-row">
        <label>
          <span className="field-label">从</span>
          <input className="text-input" type="date" value={from} max="9999-12-31" onChange={(e) => setFrom(e.target.value)} data-testid="range-from" />
        </label>
        <label>
          <span className="field-label">到</span>
          <input className="text-input" type="date" value={to} max="9999-12-31" onChange={(e) => setTo(e.target.value)} data-testid="range-to" />
        </label>
      </div>
      {invalid && <div className="form-error">开始日期不能晚于结束日期。</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 显示偏好：正文默认字体与字号
// ---------------------------------------------------------------------------

function DefaultsDialog(): React.JSX.Element {
  const prefs = useStore((s) => s.prefs);
  const fonts = useMemo(() => availableCuratedFonts(), []);
  const known = prefs.defaultFontFamily === '' || fonts.some((f) => f.value === prefs.defaultFontFamily);
  const sizes = useMemo(() => {
    const all = new Map<number, string>();
    for (const s of NAMED_SIZES) all.set(s.pt, `${s.label}（${s.pt} 磅）`);
    for (const pt of NUMERIC_SIZES) if (!all.has(pt)) all.set(pt, `${pt} 磅`);
    if (!all.has(prefs.defaultFontSize)) all.set(prefs.defaultFontSize, `${prefs.defaultFontSize} 磅`);
    return [...all.entries()].sort((a, b) => a[0] - b[0]);
  }, [prefs.defaultFontSize]);

  return (
    <Modal
      title="正文默认字体与字号"
      testId="dlg-defaults"
      onClose={closeDialog}
      footer={
        <button className="btn primary" onClick={closeDialog}>
          完成
        </button>
      }
    >
      <p className="hint">
        没有单独设置过字体、字号的文字，会按这里的默认值显示。这只是本机的显示偏好，对所有文件生效，不会改动任何文章的内容。
      </p>
      <label className="field-label">默认字体</label>
      <select
        className="text-input"
        value={prefs.defaultFontFamily}
        data-testid="default-font"
        onChange={(e) => updatePrefs({ defaultFontFamily: e.target.value })}
      >
        <option value="">系统字体</option>
        {fonts.map((f) => (
          <option key={f.value} value={f.value}>
            {f.label}
          </option>
        ))}
        {!known && <option value={prefs.defaultFontFamily}>{fontLabel(prefs.defaultFontFamily)}</option>}
      </select>
      <label className="field-label">默认字号</label>
      <select
        className="text-input"
        value={String(prefs.defaultFontSize)}
        data-testid="default-size"
        onChange={(e) => updatePrefs({ defaultFontSize: Number(e.target.value) })}
      >
        {sizes.map(([pt, label]) => (
          <option key={pt} value={String(pt)}>
            {label}
          </option>
        ))}
      </select>
      <label className="check">
        <input type="checkbox" checked={prefs.showExcerpt} onChange={(e) => updatePrefs({ showExcerpt: e.target.checked })} />
        <span>文章列表里显示正文摘要</span>
      </label>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 关于 / 使用说明
// ---------------------------------------------------------------------------

function AboutDialog(): React.JSX.Element {
  const version = useStore((s) => s.appVersion);
  const info = useStore((s) => s.info);
  const articles = useStore((s) => s.articles);
  const stats = useMemo(() => {
    const counts = buildCounts(articles.values());
    let words = 0;
    for (const a of articles.values()) if (a.deletedAt === null) words += a.words;
    return { total: counts.total, trash: counts.trash, words };
  }, [articles]);

  return (
    <Modal title={`关于${APP_NAME}`} width={500} testId="dlg-about" onClose={closeDialog}>
      <p>
        <strong>{APP_NAME}</strong>（{APP_NAME_EN}）{version}
      </p>
      <p className="hint">
        本地、加密、以“文章”为单位的写作与日记编辑器。完全离线运行，不联网、不上传、不收集任何信息。
        每个文件用 scrypt 派生的密钥和 AES-256-GCM 整体加密；没有密码，除了文件的大致长度，什么都看不出来。
      </p>
      {info && (
        <>
          <h3>当前文件</h3>
          <dl className="kv">
            <dt>位置</dt>
            <dd className="selectable">{info.path}</dd>
            <dt>创建于</dt>
            <dd>{formatInstant(info.fileCreatedAt, true)}</dd>
            <dt>上次保存</dt>
            <dd>
              {info.savedAt ? formatInstant(info.savedAt, true) : '—'}（第 {info.saveCount} 次）
            </dd>
            <dt>文章</dt>
            <dd>
              {stats.total} 篇，共 {stats.words.toLocaleString()} 字{stats.trash ? `；回收站 ${stats.trash} 篇` : ''}
            </dd>
          </dl>
          <div className="row-actions">
            <button className="btn" onClick={() => void api.showInFolder()}>
              在文件夹中显示
            </button>
            <button className="btn" onClick={() => void api.showBackups()}>
              打开自动备份文件夹
            </button>
          </div>
          <p className="hint">
            自动备份：每天第一次保存前，会把旧文件原样留一份（同样是加密的），保留最近 7 份。
            要用某一份备份时，先把它<strong>复制到别的文件夹</strong>，再用当时的密码打开复制出来的那一份。
          </p>
        </>
      )}
    </Modal>
  );
}

function Kbd({ children }: { children: ReactNode }): React.JSX.Element {
  return <kbd>{children}</kbd>;
}

/** 各系统上自动备份所在的位置（应用数据目录下的 backups）。 */
const BACKUPS_PATH = {
  darwin: `~/Library/Application Support/${APP_NAME}/backups`,
  win32: `%APPDATA%\\${APP_NAME}\\backups`,
  linux: `~/.config/${APP_NAME}/backups`,
} as const;

function HelpDialog(): React.JSX.Element {
  const platform = useStore((s) => s.platform);
  const mac = platform === 'darwin';
  const mod = mac ? '⌘' : 'Ctrl+';
  const backupsPath = BACKUPS_PATH[platform];
  return (
    <Modal title="使用说明" width={620} testId="dlg-help" onClose={closeDialog}>
      <div className="help">
        <h3>文件与文章</h3>
        <ul>
          <li>一个{APP_NAME}文件里可以存放成千上万篇独立的<strong>文章</strong>。每篇文章有标题、一个<strong>类别</strong>、任意多个<strong>标签</strong>。</li>
          <li>
            每篇文章有三种时间：<strong>创建时间</strong>、<strong>历次修改时间</strong>（自动记录），以及可以自己改的
            <strong>固有时间</strong>——它表示“这篇文章写的是哪一天”，补写前几天的日记时把它改成那一天即可。列表默认按固有时间排序。
          </li>
        </ul>
        <h3>保存</h3>
        <ul>
          <li>
            和 Word 一样，修改<strong>不会自动保存</strong>。按 <Kbd>{mod}S</Kbd> 才会写入文件；不保存就关闭，文件会保持上次保存时的样子。
          </li>
          <li>万一软件崩溃或断电，未保存的修改会在下次打开这个文件时提示恢复。</li>
          <li>每次保存，有变化的文章会留下旧版本，可在“文章 › 历史版本与修改记录”里查看和恢复。</li>
        </ul>
        <h3>查找</h3>
        <ul>
          <li>左上方的搜索框在<strong>所有文章</strong>的标题和正文里做精确匹配（<Kbd>{mod}⇧F</Kbd>）。</li>
          <li><Kbd>{mod}F</Kbd> 在<strong>当前文章</strong>内查找、替换。</li>
          <li>左侧栏可按类别、标签、固有时间筛选，条件可以叠加。</li>
        </ul>
        <h3>快捷键</h3>
        <div className="keys">
          <span>撤销 / 重做</span>
          <span>
            <Kbd>{mod}Z</Kbd> / <Kbd>{mac ? '⇧⌘Z' : 'Ctrl+Y'}</Kbd>
            {mac && (
              <>
                {' '}
                （也支持 <Kbd>Ctrl+Z</Kbd> / <Kbd>Ctrl+Y</Kbd>）
              </>
            )}
          </span>
          <span>加粗 / 斜体 / 下划线</span>
          <span>
            <Kbd>{mod}B</Kbd> / <Kbd>{mod}I</Kbd> / <Kbd>{mod}U</Kbd>
          </span>
          <span>项目符号 / 编号列表</span>
          <span>
            <Kbd>{mod}⇧8</Kbd> / <Kbd>{mod}⇧7</Kbd>，或在行首输入 <Kbd>-</Kbd>、<Kbd>1.</Kbd> 加空格
          </span>
          <span>列表缩进 / 取消缩进</span>
          <span>
            <Kbd>Tab</Kbd> / <Kbd>⇧Tab</Kbd>
          </span>
          <span>新建文章</span>
          <span>
            <Kbd>{mod}N</Kbd>
          </span>
          <span>保存 / 另存为</span>
          <span>
            <Kbd>{mod}S</Kbd> / <Kbd>{mod}⇧S</Kbd>
          </span>
        </div>
        <h3>密码</h3>
        <ul>
          <li>每个文件有自己的密码，可在“文件 › 修改密码”里更改。<strong>密码无法找回</strong>，请务必记牢。</li>
        </ul>
        <h3>备份</h3>
        <ul>
          <li>
            每天第一次保存前，软件会把旧文件原样留一份（同样是加密的），保留最近 7 份，放在 <code>{backupsPath}</code>{' '}
            下面。要用某一份时，先把它<strong>复制到别的文件夹</strong>再打开。
          </li>
          <li>
            自动备份和原文件通常在同一块硬盘上，防不了硬盘损坏。请自己定期把 <code>.{FILE_EXTENSION}</code>{' '}
            文件复制到别处——它是加密的，放在哪里都安全。
          </li>
        </ul>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------

export function DialogHost(): React.JSX.Element | null {
  const current = useStore((s) => s.dialog);
  const recovering = useStore((s) => s.recovery !== null);
  // 恢复数据还没处理时，“恢复”对话框必须一直在：没有它，工作区是锁着的，用户无路可走。
  const dialog: DialogState | null = current ?? (recovering ? { kind: 'recovery' } : null);
  if (!dialog) return null;
  switch (dialog.kind) {
    case 'password-open':
      return <PasswordOpenDialog key={dialog.path} path={dialog.path} />;
    case 'password-create':
      return <PasswordCreateDialog key={dialog.path} path={dialog.path} />;
    case 'password-change':
      return <PasswordChangeDialog />;
    case 'recovery':
      return <RecoveryDialog />;
    case 'prompt':
      return <PromptDialog key={dialog.title} dialog={dialog} />;
    case 'manage':
      return <ManageDialog tab={dialog.tab} />;
    case 'delete-category':
      return <DeleteCategoryDialog key={dialog.id} id={dialog.id} />;
    case 'history':
      return <HistoryDialog key={dialog.articleId} articleId={dialog.articleId} />;
    case 'time-range':
      return <TimeRangeDialog />;
    case 'defaults':
      return <DefaultsDialog />;
    case 'about':
      return <AboutDialog />;
    case 'help':
      return <HelpDialog />;
  }
}
