import { useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { useT } from '../i18n';
import { closeDialog } from '../store';
import { Modal } from './Modal';

/**
 * 填好了才提交的对话框：“取消”和提交两个按钮。正在提交的时候关不掉，也不能再提交一次。
 * 里面填什么由 children 画；只有一个输入框的，在它里面按回车也是提交。
 */
export function FormDialog(props: {
  title: string;
  testId: string;
  /** 提交按钮上写的字；busyLabel：正在提交时写的。 */
  label: string;
  busyLabel?: string;
  danger?: boolean;
  /** 填全了。没填全时提交按钮是灰的。 */
  ready: boolean;
  /** 返回为什么没成；成了返回 null，对话框由它自己关掉。什么都不返回：还没填，不算提交。 */
  submit: () => Promise<string | null> | string | null | undefined;
  /** 没成，里面的东西又能改了：接着做什么。 */
  onFail?: () => void;
  /** 提交按钮、“为什么没成”的测试标识。 */
  okId?: string;
  errorId?: string;
  /** error：上一次为什么没成（没有就是空的），放在合适的地方；edited：又改过了，error 不再写着。 */
  children: (form: { busy: boolean; error: ReactNode; edited: () => void }) => ReactNode;
}): React.JSX.Element {
  const { label, busyLabel = label } = props;
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (): Promise<void> => {
    if (busy) return;
    const result = props.submit();
    if (result === undefined) return;
    setBusy(true);
    const message = await result;
    if (message === null) return;
    flushSync(() => {
      setError(message);
      setBusy(false);
    });
    props.onFail?.();
  };

  return (
    <Modal
      title={props.title}
      testId={props.testId}
      onClose={busy ? undefined : closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog} disabled={busy}>
            {t.common.cancel}
          </button>
          <button className={`btn ${props.danger ? 'danger' : 'primary'}`} onClick={() => void submit()} disabled={busy || !props.ready} data-testid={props.okId}>
            {busy ? busyLabel : label}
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
        {props.children({
          busy,
          edited: () => setError(''),
          error: error && (
            <div className="form-error" data-testid={props.errorId}>
              {error}
            </div>
          ),
        })}
      </form>
    </Modal>
  );
}
