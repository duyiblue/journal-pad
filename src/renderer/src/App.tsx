import { useEffect } from 'react';
import { t as tr } from '../../shared/i18n';
import { bootApp, newArticle, openFind, runCommand, saveFile, saveFileAs, searchFocus, selectAll } from './actions';
import { reportError } from './api';
import { DialogHost } from './components/Dialogs';
import { LanguagePicker } from './components/LanguagePicker';
import { Toasts } from './components/Toasts';
import { Welcome } from './components/Welcome';
import { Workspace } from './components/Workspace';
import { controller } from './editor/controller';
import { fieldUndo, installFieldHistory } from './fieldHistory';
import { useT } from './i18n';
import { imeKey } from './ime';
import { getState, toast, useStore } from './store';

let booted = false;

function isNativeField(el: Element | null): boolean {
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
}

/** 这个按键归我们了：既不要默认行为，也不要再传给编辑器（它自己也绑了一些组合键，例如 ⇧⌘S 是删除线）。 */
function claim(e: KeyboardEvent): void {
  e.preventDefault();
  e.stopPropagation();
}

/**
 * 全局快捷键（捕获阶段）。菜单里也挂着同样的快捷键，但按键会先到页面这里；
 * 这里处理并阻止默认行为之后，菜单就不会再触发一次。
 *
 * 在 macOS 上，除了 ⌘ 组合键，也认 Ctrl+S / Ctrl+Z / Ctrl+Y（从 Windows 带来的习惯）。
 * 但 Ctrl+N、Ctrl+F 不认：在 macOS 的文本框里它们是“下一行”“前进一格”，不能抢走。
 */
function onKeyDown(e: KeyboardEvent): void {
  if (imeKey(e) || e.altKey) return;
  if (!e.metaKey && !e.ctrlKey) return;
  const s = getState();
  const mac = s.platform === 'darwin';
  const key = e.key.toLowerCase();
  /** 这个平台上的“主”修饰键：macOS 是 ⌘，其他系统是 Ctrl。 */
  const main = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const ctrlOnMac = mac && e.ctrlKey && !e.metaKey;

  // 普通输入框（标题、搜索框、对话框里的输入框……）里的撤销 / 重做：
  // 一律由我们自己记的那一小段历史来做，不交给浏览器内核那条“全页面共用”的撤销栈（见 fieldHistory.ts）。
  const undo = (main || ctrlOnMac) && key === 'z' && !e.shiftKey;
  const redo = ((main || ctrlOnMac) && key === 'z' && e.shiftKey) || ((mac ? ctrlOnMac : main) && key === 'y');
  if ((undo || redo) && isNativeField(document.activeElement)) {
    claim(e);
    fieldUndo(document.activeElement, redo ? 'redo' : 'undo');
    return;
  }
  // 全选也一样，在哪儿都由我们分派：输入框、对话框里选的是那里的，别处选的是正文
  if (main && key === 'a' && !e.shiftKey) {
    claim(e);
    selectAll();
    return;
  }
  if (s.phase !== 'workspace' || s.chooseLanguage || s.dialog || s.recovery || s.busy !== null) return;

  if ((main || ctrlOnMac) && key === 's') {
    claim(e);
    void (e.shiftKey ? saveFileAs() : saveFile());
  } else if (main && key === 'f') {
    claim(e);
    if (e.shiftKey) for (const fn of [...searchFocus.listeners]) fn();
    else openFind();
  } else if (main && key === 'n' && !e.shiftKey) {
    claim(e);
    void newArticle();
  } else if (main && key === 'k') {
    // ⇧⌘K 复制为引用，⌘K 粘贴引用
    claim(e);
    void runCommand(e.shiftKey ? 'copyCitation' : 'pasteCitation');
  } else if (main && key === '[' && !e.shiftKey) {
    claim(e);
    void runCommand('citeBack');
  }
}

/**
 * Esc：收起“纯文本 / 带格式”，放下格式刷。登记在冒泡阶段的最外层——别处要用 Esc 的（浮层、查找条、搜索框）都在它前面把这个键接走了
 *（它们用的是 stopPropagation），轮到这里的，是“没有别的东西要用”的 Esc。对话框的 Esc 和它登记在同一层，所以有对话框时这里不动。
 * 不能拿 defaultPrevented 当“已经有人用了”：焦点在正文里时，编辑器对每一次 Esc 都会阻止默认行为。
 */
function onEscape(e: KeyboardEvent): void {
  if (e.key !== 'Escape' || imeKey(e)) return;
  const s = getState();
  if (s.dialog || s.recovery || s.busy !== null) return;
  if (controller.keepPaste() || controller.stopPainter()) e.preventDefault();
}

export function App(): React.JSX.Element {
  const t = useT();
  const phase = useStore((s) => s.phase);
  const platform = useStore((s) => s.platform);
  const choosing = useStore((s) => s.chooseLanguage);
  // 有对话框开着（包括“等待决定是否恢复”）时，后面的页面整个不可操作：点不到、Tab 不到、键盘输入也进不去。
  // “正在放弃未保存的修改…”这样的忙碌状态也一样。
  const blocked = useStore((s) => s.dialog !== null || s.recovery !== null || s.busy !== null);
  const busy = useStore((s) => s.busy);

  useEffect(() => {
    if (booted) return;
    booted = true;
    bootApp().catch((err: unknown) => {
      reportError('boot', err);
      toast(tr().actions.bootFailed, 'error');
    });
  }, []);

  useEffect(() => {
    installFieldHistory();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keydown', onEscape);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keydown', onEscape);
    };
  }, []);

  // 这台电脑上第一次打开：先选界面语言。选之前别的都不显示（这期间要打开的文件、要显示的对话框都记着，选完再出来）。
  if (choosing) {
    return (
      <div className={`app platform-${platform}`}>
        <LanguagePicker />
        <Toasts />
      </div>
    );
  }

  return (
    <div className={`app platform-${platform}`}>
      <div className="app-main" inert={blocked}>
        {phase === 'welcome' && <Welcome />}
        {phase === 'workspace' && <Workspace />}
      </div>
      <DialogHost />
      {busy !== null && (
        <div className="busy-veil" role="status" aria-live="polite" data-testid="busy">
          <div className="busy-card">{t.busy[busy]}</div>
        </div>
      )}
      <Toasts />
    </div>
  );
}
