import { Editor } from '@tiptap/core';
import { EditorState } from '@tiptap/pm/state';
import { ArrowDown, ArrowUp, Eye, EyeOff, Pencil, Plus, Trash2, X } from 'lucide-react';
import { Fragment, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { APP_NAME, FILE_EXTENSION } from '../../../shared/brand';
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
import { availableCuratedFonts, choiceLabel, fontLabel, namedSizes, NUMERIC_SIZES } from '../editor/fonts';
import { Rich, useT } from '../i18n';
import { imeKey } from '../ime';
import { citeTarget, closeDialog, openDialog, useStore, type DialogState } from '../store';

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
  const t = useT();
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
            <button className="icon-btn subtle" onClick={onClose} title={t.common.close}>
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
  const t = useT();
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
          title={visible ? t.password.hide : t.password.show}
          onClick={() => setVisible((v) => !v)}
        >
          {visible ? <EyeOff size={15} /> : <Eye size={15} />}
        </button>
      </div>
      {caps && <div className="pw-caps">{t.password.capsLock}</div>}
    </div>
  );
}

const MIN_PASSWORD = 6;

/** 0：还不够长；1 较弱；2 一般；3 较强。 */
function strengthOf(pw: string): 0 | 1 | 2 | 3 {
  const len = [...pw].length;
  let classes = 0;
  if (/[a-z]/.test(pw)) classes++;
  if (/[A-Z]/.test(pw)) classes++;
  if (/[0-9]/.test(pw)) classes++;
  if (/[^A-Za-z0-9]/.test(pw)) classes++;
  if (len < MIN_PASSWORD) return 0;
  if (len < 8 || (len < 10 && classes <= 1)) return 1;
  if (len < 12 && classes < 3) return 2;
  return 3;
}

function StrengthBar({ password }: { password: string }): React.JSX.Element | null {
  const t = useT();
  if (!password) return null;
  const level = strengthOf(password);
  const label = [t.password.atLeast(MIN_PASSWORD), t.password.weak, t.password.fair, t.password.strong][level];
  return (
    <div className={`pw-strength level-${level}`}>
      <div className="pw-strength-bar">
        <i />
        <i />
        <i />
      </div>
      <span>{label}</span>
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
  const t = useT();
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
      setError(wrong ? t.password.wrong : errorMessage(err));
      setBusy(false);
      requestAnimationFrame(() => inputRef.current?.select());
    }
  };

  return (
    <Modal
      title={t.password.openTitle}
      testId="dlg-open"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            {t.common.cancel}
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !pw} data-testid="pw-submit">
            {busy ? t.password.unlocking : t.password.open}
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
          {t.password.openLead} <strong>{baseName(path)}</strong>
        </p>
        <p className="dialog-path" title={path}>
          {path}
        </p>
        <PasswordField value={pw} onChange={setPw} placeholder={t.password.placeholder} autoFocus testId="pw-input" disabled={busy} inputRef={inputRef} />
        {error && (
          <div className="form-error" data-testid="pw-error">
            {error}
          </div>
        )}
        {wrongCount >= 3 && (
          <p className="hint" data-testid="pw-hint">
            {t.password.wrongHint}
          </p>
        )}
      </form>
    </Modal>
  );
}

function PasswordCreateDialog({ path }: { path: string }): React.JSX.Element {
  const t = useT();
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
      title={t.password.createTitle}
      testId="dlg-create"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            {t.common.cancel}
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!ready} data-testid="pw-submit">
            {busy ? t.password.creating : t.password.createFile}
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
          {t.password.createLead} <strong>{baseName(path)}</strong>
        </p>
        <p className="dialog-path" title={path}>
          {path}
        </p>
        <label className="field-label">{t.password.password}</label>
        <PasswordField value={pw} onChange={setPw} placeholder={t.password.createPlaceholder(MIN_PASSWORD)} autoFocus testId="pw-input" disabled={busy} />
        <StrengthBar password={pw} />
        <label className="field-label">{t.password.again}</label>
        <PasswordField value={again} onChange={setAgain} placeholder={t.password.confirmPlaceholder} testId="pw-again" disabled={busy} />
        {mismatch && <div className="form-error">{t.password.mismatch}</div>}
        <div className="callout warn">
          <Rich text={t.password.noRecovery} />
        </div>
        <label className="check">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="pw-ack" disabled={busy} />
          <span>{t.password.remembered}</span>
        </label>
        {error && <div className="form-error">{error}</div>}
      </form>
    </Modal>
  );
}

function PasswordChangeDialog(): React.JSX.Element {
  const t = useT();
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
      setError(errorCode(err) === 'BAD_PASSWORD' ? t.password.wrongCurrent : errorMessage(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={t.password.changeTitle}
      testId="dlg-change-pw"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            {t.common.cancel}
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={!ready} data-testid="pw-submit">
            {busy ? t.password.reencrypting : t.password.change}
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
        <label className="field-label">{t.password.current}</label>
        <PasswordField value={oldPw} onChange={setOldPw} autoFocus testId="pw-old" disabled={busy} />
        <label className="field-label">{t.password.newPassword}</label>
        <PasswordField value={pw} onChange={setPw} placeholder={t.password.atLeast(MIN_PASSWORD)} testId="pw-input" disabled={busy} />
        <StrengthBar password={pw} />
        <label className="field-label">{t.password.newAgain}</label>
        <PasswordField value={again} onChange={setAgain} testId="pw-again" disabled={busy} />
        {mismatch && <div className="form-error">{t.password.newMismatch}</div>}
        <div className="callout">{t.password.changeNote(dirty)}</div>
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
  const t = useT();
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
      title={t.recovery.title}
      width={500}
      testId="dlg-recovery"
      footer={
        <>
          <button className="btn" disabled={busy} onClick={() => void run(closeFile)}>
            {t.recovery.later}
          </button>
          <span className="spacer" />
          <button className="btn danger" disabled={busy} onClick={() => void run(discardRecovery)} data-testid="recovery-discard">
            {t.recovery.discard}
          </button>
          <button className="btn primary" disabled={busy} onClick={() => void run(applyRecovery)} data-testid="recovery-apply">
            {t.recovery.apply}
          </button>
        </>
      }
    >
      <p>
        <Rich text={t.recovery.summary(recovery.articleCount, recovery.otherChanges, formatInstant(recovery.writtenAt, true))} />
      </p>
      <p>
        <Rich text={t.recovery.explain} />
      </p>
      {!recovery.baseMatches && (
        <div className="callout warn">{t.recovery.olderBase(recovery.baseSavedAt ? formatInstant(recovery.baseSavedAt) : null)}</div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 通用输入框
// ---------------------------------------------------------------------------

function PromptDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'prompt' }> }): React.JSX.Element {
  const t = useT();
  const text = t.ask[dialog.text];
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
      title={text.title}
      testId="dlg-prompt"
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            {t.common.cancel}
          </button>
          <button className="btn primary" onClick={() => void submit()} disabled={busy || !value.trim()} data-testid="prompt-ok">
            {text.confirm}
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
        <label className="field-label">{text.label}</label>
        <input
          className="text-input"
          value={value}
          autoFocus
          maxLength={60}
          placeholder={text.placeholder}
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
  const t = useT();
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
          <span className="manage-count">{t.manage.count(props.count)}</span>
          <button className="icon-btn subtle" title={t.manage.moveUp} disabled={props.first} onClick={() => props.onMove(-1)}>
            <ArrowUp size={14} />
          </button>
          <button className="icon-btn subtle" title={t.manage.moveDown} disabled={props.last} onClick={() => props.onMove(1)}>
            <ArrowDown size={14} />
          </button>
          <button
            className="icon-btn subtle"
            title={t.manage.rename}
            onClick={() => {
              cancelled.current = false;
              setValue(props.name);
              setEditing(true);
            }}
          >
            <Pencil size={14} />
          </button>
          <button className="icon-btn subtle" title={t.manage.delete} onClick={props.onDelete}>
            <Trash2 size={14} />
          </button>
        </>
      )}
    </li>
  );
}

function ManageDialog({ tab }: { tab: 'categories' | 'tags' }): React.JSX.Element {
  const t = useT();
  const categories = useStore((s) => s.categories);
  const tags = useStore((s) => s.tags);
  const articles = useStore((s) => s.articles);
  const counts = useMemo(() => {
    const byCategory = new Map<string, number>();
    const byTag = new Map<string, number>();
    for (const a of articles.values()) {
      byCategory.set(a.categoryId, (byCategory.get(a.categoryId) ?? 0) + 1);
      for (const tagId of a.tagIds) byTag.set(tagId, (byTag.get(tagId) ?? 0) + 1);
    }
    return { byCategory, byTag };
  }, [articles]);

  const isCat = tab === 'categories';
  const list = isCat ? categories : tags;

  return (
    <Modal title={t.manage.title} width={480} testId="dlg-manage" onClose={closeDialog}>
      <div className="tabs">
        <button className={isCat ? 'active' : ''} onClick={() => openDialog({ kind: 'manage', tab: 'categories' })}>
          {t.manage.categoriesTab(categories.length)}
        </button>
        <button className={!isCat ? 'active' : ''} onClick={() => openDialog({ kind: 'manage', tab: 'tags' })}>
          {t.manage.tagsTab(tags.length)}
        </button>
      </div>
      <p className="hint">{t.manage.hint(isCat ? 'category' : 'tag')}</p>
      {list.length === 0 ? (
        <div className="empty-note">{isCat ? t.manage.noCategories : t.manage.noTags}</div>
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
        <Plus size={14} /> {isCat ? t.manage.newCategory : t.manage.newTag}
      </button>
    </Modal>
  );
}

function DeleteCategoryDialog({ id }: { id: string }): React.JSX.Element | null {
  const t = useT();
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
      title={t.deleteCategory.title(cat.name)}
      testId="dlg-delete-category"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            {t.common.cancel}
          </button>
          <button className="btn danger" disabled={!target || busy} onClick={() => void submit()}>
            {t.deleteCategory.submit}
          </button>
        </>
      }
    >
      <p>
        <Rich text={t.deleteCategory.explain(count)} />
      </p>
      {others.length === 0 ? (
        <div className="callout warn">{t.deleteCategory.onlyOne}</div>
      ) : (
        <>
          <label className="field-label">{t.deleteCategory.moveTo}</label>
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
      extensions: createExtensions({ lookup: citeTarget }),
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
  const t = useT();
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
    for (const time of history.modified.slice(0, -1)) {
      if (!versionTimes.has(time)) rest.push({ key: `m${time}`, kind: 'thinned', t: time });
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
    if (e.kind === 'unsaved') return t.history.editing;
    if (e.kind === 'current') return meta.dirty ? t.history.lastSaved : t.history.current;
    return formatInstant(e.t, true);
  };

  return (
    <Modal
      title={t.history.title}
      width={860}
      testId="dlg-history"
      onClose={closeDialog}
      footer={
        <>
          <span className="hint">{t.history.hint}</span>
          <span className="spacer" />
          <button className="btn" onClick={closeDialog}>
            {t.common.close}
          </button>
          <button className="btn primary" disabled={!canRestore} onClick={restore} data-testid="history-restore">
            {t.history.restore}
          </button>
        </>
      }
    >
      <div className="history">
        <div className="history-list">
          <div className="history-created">{t.history.created(formatInstant(meta.createdAt, true))}</div>
          {error && <div className="form-error">{error}</div>}
          {!history && !error && <div className="empty-note">{t.history.loading}</div>}
          {history && entries.length === 0 && <div className="empty-note">{t.history.neverSaved}</div>}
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
                    {e.kind === 'version' && t.history.versionSub(e.words)}
                    {e.kind === 'thinned' && t.history.thinnedSub}
                    {(e.kind === 'current' || e.kind === 'unsaved') && t.history.modifiedAt(formatInstant(e.t, true))}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
        <div className="history-preview">
          {preview ? (
            <>
              <div className="history-title">{preview.title || t.common.untitled}</div>
              <DocPreview doc={preview.doc} />
            </>
          ) : (
            <div className="empty-note">
              {entry?.kind === 'thinned'
                ? t.history.thinnedNote
                : entry?.kind === 'current'
                  ? t.history.currentNote
                  : t.history.pickNote}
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
  const t = useT();
  const current = useStore((s) => s.timeSel);
  const [from, setFrom] = useState(current?.kind === 'range' ? current.from : '');
  const [to, setTo] = useState(current?.kind === 'range' ? current.to : '');
  const invalid = !!from && !!to && from > to;
  return (
    <Modal
      title={t.timeRange.title}
      testId="dlg-time-range"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            {t.common.cancel}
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
            {t.timeRange.apply}
          </button>
        </>
      }
    >
      <p className="hint">{t.timeRange.hint}</p>
      <div className="range-row">
        <label>
          <span className="field-label">{t.timeRange.from}</span>
          <input className="text-input" type="date" value={from} max="9999-12-31" onChange={(e) => setFrom(e.target.value)} data-testid="range-from" />
        </label>
        <label>
          <span className="field-label">{t.timeRange.to}</span>
          <input className="text-input" type="date" value={to} max="9999-12-31" onChange={(e) => setTo(e.target.value)} data-testid="range-to" />
        </label>
      </div>
      {invalid && <div className="form-error">{t.timeRange.invalid}</div>}
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 显示偏好：正文默认字体与字号
// ---------------------------------------------------------------------------

function DefaultsDialog(): React.JSX.Element {
  const t = useT();
  const prefs = useStore((s) => s.prefs);
  const fonts = useMemo(() => availableCuratedFonts(), []);
  const known = prefs.defaultFontFamily === '' || fonts.some((f) => f.value === prefs.defaultFontFamily);
  const sizes = useMemo(() => {
    const all = new Map<number, string>();
    for (const s of namedSizes()) all.set(s.pt, t.fonts.namedPoints(s.label, s.pt));
    for (const pt of NUMERIC_SIZES) if (!all.has(pt)) all.set(pt, t.fonts.points(pt));
    if (!all.has(prefs.defaultFontSize)) all.set(prefs.defaultFontSize, t.fonts.points(prefs.defaultFontSize));
    return [...all.entries()].sort((a, b) => a[0] - b[0]);
  }, [prefs.defaultFontSize, t]);

  return (
    <Modal
      title={t.defaults.title}
      testId="dlg-defaults"
      onClose={closeDialog}
      footer={
        <button className="btn primary" onClick={closeDialog}>
          {t.common.done}
        </button>
      }
    >
      <p className="hint">{t.defaults.hint}</p>
      <label className="field-label">{t.defaults.font}</label>
      <select
        className="text-input"
        value={prefs.defaultFontFamily}
        data-testid="default-font"
        onChange={(e) => updatePrefs({ defaultFontFamily: e.target.value })}
      >
        <option value="">{t.fonts.system}</option>
        {fonts.map((f) => (
          <option key={f.value} value={f.value}>
            {choiceLabel(f)}
          </option>
        ))}
        {!known && <option value={prefs.defaultFontFamily}>{fontLabel(prefs.defaultFontFamily)}</option>}
      </select>
      <label className="field-label">{t.defaults.size}</label>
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
        <span>{t.defaults.showExcerpt}</span>
      </label>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// 关于 / 使用说明
// ---------------------------------------------------------------------------

function AboutDialog(): React.JSX.Element {
  const t = useT();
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
    <Modal title={t.menu.about} width={500} testId="dlg-about" onClose={closeDialog}>
      <p>
        <Rich text={t.about.heading(version)} />
      </p>
      <p className="hint">{t.about.description}</p>
      {info && (
        <>
          <h3>{t.about.currentFile}</h3>
          <dl className="kv">
            <dt>{t.about.location}</dt>
            <dd className="selectable">{info.path}</dd>
            <dt>{t.about.created}</dt>
            <dd>{formatInstant(info.fileCreatedAt, true)}</dd>
            <dt>{t.about.lastSaved}</dt>
            <dd>
              {info.savedAt ? formatInstant(info.savedAt, true) : '—'}
              {t.about.saveCount(info.saveCount)}
            </dd>
            <dt>{t.about.articles}</dt>
            <dd>{t.about.stats(stats.total, stats.words, stats.trash)}</dd>
          </dl>
          <div className="row-actions">
            <button className="btn" onClick={() => void api.showInFolder()}>
              {t.about.showInFolder}
            </button>
            <button className="btn" onClick={() => void api.showBackups()}>
              {t.about.openBackups}
            </button>
          </div>
          <p className="hint">
            <Rich text={t.about.backupsHint} />
          </p>
        </>
      )}
    </Modal>
  );
}

/** 各系统上自动备份所在的位置（应用数据目录下的 backups）。 */
const BACKUPS_PATH = {
  darwin: `~/Library/Application Support/${APP_NAME}/backups`,
  win32: `%APPDATA%\\${APP_NAME}\\backups`,
  linux: `~/.config/${APP_NAME}/backups`,
} as const;

function HelpDialog(): React.JSX.Element {
  const t = useT();
  const platform = useStore((s) => s.platform);
  const mac = platform === 'darwin';
  const sections = t.help.sections({ mod: mac ? '⌘' : 'Ctrl+', mac, backups: BACKUPS_PATH[platform], ext: FILE_EXTENSION });
  return (
    <Modal title={t.help.title} width={620} testId="dlg-help" onClose={closeDialog}>
      <div className="help">
        {sections.map((section) => (
          <Fragment key={section.heading}>
            <h3>{section.heading}</h3>
            {section.items && (
              <ul>
                {section.items.map((item) => (
                  <li key={item}>
                    <Rich text={item} />
                  </li>
                ))}
              </ul>
            )}
            {section.keys && (
              <div className="keys">
                {section.keys.map(([what, keys]) => (
                  <Fragment key={what}>
                    <span>{what}</span>
                    <span>
                      <Rich text={keys} />
                    </span>
                  </Fragment>
                ))}
              </div>
            )}
          </Fragment>
        ))}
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
      return <PromptDialog key={dialog.text} dialog={dialog} />;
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
