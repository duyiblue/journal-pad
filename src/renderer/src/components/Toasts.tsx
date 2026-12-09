import { X } from 'lucide-react';
import { dismissToast, useStore } from '../store';

export function Toasts(): React.JSX.Element | null {
  const toasts = useStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.level}`}>
          <span>{t.message}</span>
          <button className="icon-btn subtle" onClick={() => dismissToast(t.id)} title="关闭">
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
