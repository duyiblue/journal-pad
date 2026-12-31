/** 几选一的一排小按钮。 */
export function Choice<K extends string>(props: {
  value: K;
  options: readonly { key: K; label: string; title?: string }[];
  onChange: (key: K) => void;
  testId: string;
}): React.JSX.Element {
  return (
    <div className="choice">
      {props.options.map(({ key, label, title }) => (
        <button
          key={key}
          type="button"
          className={key === props.value ? 'on' : ''}
          aria-pressed={key === props.value}
          title={title}
          onClick={() => props.onChange(key)}
          data-testid={`${props.testId}-${key}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
