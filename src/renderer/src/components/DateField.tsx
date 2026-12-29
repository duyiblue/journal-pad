import { useLayoutEffect, useRef } from 'react';
import { addDatePicker } from '../datePicker';

/** 日期（或者日期和时间）的输入框，点右端的图标弹出日历（见 datePicker.ts）。没有填全的时候，onChange 收到的是空的。 */
export function DateField(props: {
  type: 'date' | 'datetime-local';
  value: string;
  onChange: (value: string) => void;
  /** 不能空着：日历上没有“清除”。 */
  required?: boolean;
  id?: string;
  testId: string;
}): React.JSX.Element {
  const { type, value, onChange, required, id, testId } = props;
  const ref = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => addDatePicker(ref.current!), []);
  return (
    <div className="date-field">
      <input
        ref={ref}
        className="text-input"
        id={id}
        type={type}
        value={value}
        max={type === 'date' ? '9999-12-31' : '9999-12-31T23:59'}
        required={required}
        data-testid={testId}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}
