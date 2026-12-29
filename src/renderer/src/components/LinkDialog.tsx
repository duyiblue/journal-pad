import { useEffect, useRef, useState } from 'react';
import { submitLink } from '../actions';
import { useT } from '../i18n';
import { closeDialog, type DialogState } from '../store';
import { Modal } from './Modal';

/** 插入、修改一处链接：网址，和显示成什么字（规则见 editor/link.ts）。 */
export function LinkDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'link' }> }): React.JSX.Element {
  const t = useT();
  const m = t.link;
  const [url, setUrl] = useState(dialog.url);
  const [name, setName] = useState(dialog.name);
  const [wrong, setWrong] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => urlRef.current?.select(), []);

  return (
    <Modal
      title={dialog.edit ? m.editTitle : m.insertTitle}
      testId="dlg-link"
      onClose={closeDialog}
      footer={
        <>
          <button className="btn" onClick={closeDialog}>
            {t.common.cancel}
          </button>
          <button className="btn primary" type="submit" form="link-form" disabled={!url.trim()} data-testid="link-ok">
            {dialog.edit ? m.change : m.insert}
          </button>
        </>
      }
    >
      <form
        id="link-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (submitLink(url, name)) return;
          setWrong(true);
          urlRef.current?.select();
        }}
      >
        <label className="field-label" htmlFor="link-url">
          {m.url}
        </label>
        <input
          ref={urlRef}
          id="link-url"
          className="text-input"
          value={url}
          autoFocus
          spellCheck={false}
          placeholder="https://"
          data-testid="link-url"
          onChange={(e) => {
            setUrl(e.target.value);
            setWrong(false);
          }}
        />
        {wrong && (
          <div className="form-error" data-testid="link-error">
            {m.invalid}
          </div>
        )}
        {name === null ? (
          <p className="hint">{m.nameStays}</p>
        ) : (
          <>
            <label className="field-label" htmlFor="link-name">
              {m.name}
            </label>
            <input
              id="link-name"
              className="text-input"
              value={name}
              spellCheck={false}
              placeholder={m.namePlaceholder}
              data-testid="link-name"
              onChange={(e) => setName(e.target.value)}
            />
          </>
        )}
      </form>
    </Modal>
  );
}
