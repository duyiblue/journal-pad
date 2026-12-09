import { Component, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { reportError } from './api';
import './styles/app.css';

window.addEventListener('error', (e) => reportError('window.error', e.error));
window.addEventListener('unhandledrejection', (e) => reportError('window.rejection', e.reason));

// 把文件拖进窗口时什么都不做（否则浏览器内核会试图直接打开它）。
for (const type of ['dragover', 'drop'] as const) {
  window.addEventListener(type, (e) => {
    if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
  });
}

/**
 * 界面出错时的兜底。文章内容保存在主进程里，界面重新加载后可以原样接着用，
 * 所以这里要做的只是告诉用户“东西没丢”，并提供重新加载的按钮。
 */
class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: Error, _info: ErrorInfo): void {
    reportError('react', error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="fatal">
        <h1>界面出了点问题</h1>
        <p>你的内容没有丢失：已同步的修改都保存在后台，并已写入崩溃恢复数据。</p>
        <p>点击下面的按钮重新加载界面，就能回到刚才的文件继续编辑。</p>
        {/* 主进程只放行“重新加载自己”这一种跳转（见 windows.ts 的 will-navigate）。 */}
        <button className="btn primary" onClick={() => window.location.reload()} data-testid="fatal-reload">
          重新加载界面
        </button>
      </div>
    );
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
