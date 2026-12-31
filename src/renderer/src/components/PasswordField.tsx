import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../i18n';

/** 输入密码的框：右端的眼睛切换看不看得见，大写锁定开着时说一声。 */
export function PasswordField(props: {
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
          {visible ? <EyeOff /> : <Eye />}
        </button>
      </div>
      {caps && <div className="pw-caps">{t.password.capsLock}</div>}
    </div>
  );
}
