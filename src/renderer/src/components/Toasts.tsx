import { X } from 'lucide-react';
import { useT } from '../i18n';
import { dismissToast, useStore } from '../store';

export function Toasts(): React.JSX.Element | null {
  const t = useT();
  const toasts = useStore((s) => s.toasts);
  if (toasts.length === 0) return null;
  return (
    <div className="toasts" role="status">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast-${toast.level}`}>
          <span>{toast.message}</span>
          <button className="icon-btn subtle" onClick={() => dismissToast(toast.id)} title={t.common.close}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
