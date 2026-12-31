import { useEffect, useRef, useState } from 'react';
import { submitLink } from '../actions';
import { useT } from '../i18n';
import type { DialogState } from '../store';
import { FormDialog } from './FormDialog';

/** 插入、修改一处链接：网址，和显示成什么字（规则见 editor/link.ts）。 */
export function LinkDialog({ dialog }: { dialog: Extract<DialogState, { kind: 'link' }> }): React.JSX.Element {
  const m = useT().link;
  const [url, setUrl] = useState(dialog.url);
  const [name, setName] = useState(dialog.name);
  const urlRef = useRef<HTMLInputElement>(null);
  useEffect(() => urlRef.current?.select(), []);

  return (
    <FormDialog
      title={dialog.edit ? m.editTitle : m.insertTitle}
      testId="dlg-link"
      label={dialog.edit ? m.change : m.insert}
      ready={url.trim() !== ''}
      submit={() => (submitLink(url, name) ? null : m.invalid)}
      onFail={() => urlRef.current?.select()}
      okId="link-ok"
      errorId="link-error"
    >
      {({ error, edited }) => (
        <>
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
              edited();
            }}
          />
          {error}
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
          {/* 有两个输入框的，里面得有个提交按钮，浏览器才把回车当成提交 */}
          <button type="submit" hidden disabled={!url.trim()} />
        </>
      )}
    </FormDialog>
  );
}
