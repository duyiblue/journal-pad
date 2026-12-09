import { useCallback, useEffect, useRef } from 'react';
import { updatePrefs } from '../actions';
import { listSystemFonts } from '../editor/fonts';
import { useStore } from '../store';
import { ArticleList } from './ArticleList';
import { EditorPane } from './EditorPane';
import { Sidebar } from './Sidebar';

/** 可拖动的分隔条。拖动过程中直接改 CSS 变量，松手后再写入偏好。 */
function Splitter(props: { cssVar: string; min: number; max: number; value: number; onCommit: (v: number) => void; offset: () => number }): React.JSX.Element {
  const dragging = useRef(false);
  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      dragging.current = true;
      const root = document.documentElement;
      const base = props.offset();
      let latest = props.value;
      const move = (ev: PointerEvent): void => {
        latest = Math.round(Math.min(props.max, Math.max(props.min, ev.clientX - base)));
        root.style.setProperty(props.cssVar, `${latest}px`);
      };
      const up = (): void => {
        dragging.current = false;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        document.body.classList.remove('resizing');
        props.onCommit(latest);
      };
      document.body.classList.add('resizing');
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
    },
    [props],
  );
  return <div className="splitter" onPointerDown={onPointerDown} role="separator" />;
}

export function Workspace(): React.JSX.Element {
  const sidebarWidth = useStore((s) => s.prefs.sidebarWidth);
  const listWidth = useStore((s) => s.prefs.listWidth);

  // 趁空闲把本机字体列表读好，第一次点开字体菜单时就不用等。
  useEffect(() => {
    const t = window.setTimeout(() => void listSystemFonts(), 1500);
    return () => window.clearTimeout(t);
  }, []);

  const style = {
    '--sidebar-w': `${sidebarWidth}px`,
    '--list-w': `${listWidth}px`,
  } as React.CSSProperties;

  // 拖动时写在 documentElement 上的变量优先级更高，提交后清掉，回到由偏好决定。
  const commit = (key: 'sidebarWidth' | 'listWidth', cssVar: string) => (v: number) => {
    document.documentElement.style.removeProperty(cssVar);
    updatePrefs({ [key]: v });
  };

  return (
    <div className="workspace" style={style} data-testid="workspace">
      <Sidebar />
      <Splitter cssVar="--sidebar-w" min={150} max={420} value={sidebarWidth} offset={() => 0} onCommit={commit('sidebarWidth', '--sidebar-w')} />
      <ArticleList />
      <Splitter
        cssVar="--list-w"
        min={200}
        max={600}
        value={listWidth}
        offset={() => sidebarWidth}
        onCommit={commit('listWidth', '--list-w')}
      />
      <EditorPane />
    </div>
  );
}
