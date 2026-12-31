import { useMemo, useRef, useState } from 'react';
import type { ExportFormat } from '../../../shared/export';
import { exportIds, isNarrowed, submitExport, type ExportScope } from '../actions';
import { Rich, useT } from '../i18n';
import { useStore } from '../store';
import { Choice } from './Choice';
import { FormDialog } from './FormDialog';
import { PasswordField } from './PasswordField';

/**
 * 导出：哪些文章，存成什么，PDF 要不要加密。
 * 只想导出一部分的，不在这里挑：左侧栏、搜索筛出来的列表是什么，“当前列表”就是什么。
 * 总要输一遍这个文件的密码。加密的 PDF 就用它；不加密的，是让人停一下：导出来的东西谁都能看。
 */
export function ExportDialog(): React.JSX.Element {
  const t = useT();
  const m = t.export;
  const current = useStore((s) => s.currentId);
  const narrowed = useStore(isNarrowed);
  const [scope, setScope] = useState<ExportScope>(current ? 'entry' : narrowed ? 'list' : 'all');
  const [format, setFormat] = useState<ExportFormat>('pdf');
  const [wanted, setWanted] = useState(true);
  const [password, setPassword] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const encrypt = format === 'pdf' && wanted;
  const count = useMemo(() => exportIds(scope).length, [scope]);
  const ready = password !== '' && count > 0;
  const scopes: ExportScope[] = [...(current ? (['entry'] as const) : []), ...(narrowed ? (['list'] as const) : []), 'all'];

  return (
    <FormDialog
      title={m.title}
      testId="dlg-export"
      label={m.submit}
      busyLabel={m.working}
      ready={ready}
      submit={() => (ready ? submitExport(scope, { format, encrypt, password }) : undefined)}
      onFail={() => input.current?.select()}
      okId="export-ok"
      errorId="export-error"
    >
      {({ busy, error }) => (
        <fieldset className="export-form" disabled={busy}>
          <label className="field-label">{m.what}</label>
          <Choice value={scope} options={scopes.map((key) => ({ key, label: m.scope[key] }))} onChange={setScope} testId="export-scope" />
          {scope !== 'entry' && (
            <span className="hint" data-testid="export-count">
              {m.count(count)}
            </span>
          )}
          {!narrowed && <p className="hint">{m.filterHint}</p>}
          <label className="field-label">{m.format}</label>
          <Choice value={format} options={(['pdf', 'txt'] as const).map((key) => ({ key, label: m.formats[key] }))} onChange={setFormat} testId="export-format" />
          <label className="check">
            <input type="checkbox" checked={encrypt} disabled={format !== 'pdf'} onChange={(e) => setWanted(e.target.checked)} data-testid="export-encrypt" />
            <span>{m.encrypt}</span>
          </label>
          <div className={`callout ${encrypt ? '' : 'warn'}`} data-testid="export-note">
            <Rich text={encrypt ? m.encrypted : m.plain} />
          </div>
          <label className="field-label">{t.password.placeholder}</label>
          <PasswordField value={password} onChange={setPassword} autoFocus testId="export-password" inputRef={input} />
          {!busy && error}
        </fieldset>
      )}
    </FormDialog>
  );
}
