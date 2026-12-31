import { useEffect, useRef } from 'react';
import { COLUMN_LIMITS, EDITOR_MIN_WIDTH, SPLITTER_WIDTH, type ColumnKey } from '../../../shared/layout';
import { DEFAULT_PREFS } from '../../../shared/types';
import { updatePrefs } from '../actions';
import { listSystemFonts } from '../editor/fonts';
import { useT } from '../i18n';
import { useStore } from '../store';
import { ArticleList } from './ArticleList';
import { EditorPane } from './EditorPane';
import { Sidebar } from './Sidebar';

/** 每一栏“想要的宽度”记在偏好的哪一项里、交给样式表时用哪个变量。 */
const COLUMNS = {
  sidebar: { pref: 'sidebarWidth', cssVar: '--sidebar-w' },
  list: { pref: 'listWidth', cssVar: '--list-w' },
} as const;

/** 按下之后指针挪动不超过这么多像素，算手抖而不是拖动（双击的两下之间难免有一点位移）。 */
const CLICK_SLOP = 3;

/**
 * 分隔线：拖它改左边那一栏的宽度，双击它让那一栏回到默认宽度。
 *
 * 拖的时候只改工作区上的 CSS 变量：指针走到哪，线就跟到哪（不经过 React，其余组件不用跟着重画）。窗口放得下多少由样式表决定
 * （app.css 的 .workspace），所以松手时量一下这一栏实际多宽，记进偏好：存下的就是看到的。
 */
function Splitter({ column }: { column: ColumnKey }): React.JSX.Element {
  const t = useT();
  const { pref, cssVar } = COLUMNS[column];
  const { min, max } = COLUMN_LIMITS[column];
  /** 最近一次按下：在哪里按的，那时这一栏实际多宽，之后离开过多远。 */
  const press = useRef({ x: 0, width: 0, moved: 0 });

  const shownWidth = (line: HTMLElement): number => line.previousElementSibling!.getBoundingClientRect().width;
  const show = (line: HTMLElement, width: number): void => line.parentElement!.style.setProperty(cssVar, `${width}px`);
  const keep = (line: HTMLElement, width: number): void => {
    show(line, width); // 偏好没有变的话，React 不会把它写回去
    updatePrefs({ [pref]: width });
  };

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      title={t.workspace.splitterTitle}
      data-testid={`splitter-${column}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // 这一下不去选文字，也不抢走正文里的光标
        e.currentTarget.setPointerCapture(e.pointerId); // 之后的移动、松手都归这条线，指针出了窗口、被对话框盖住也一样
        press.current = { x: e.clientX, width: shownWidth(e.currentTarget), moved: 0 };
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const dx = e.clientX - press.current.x;
        press.current.moved = Math.max(press.current.moved, Math.abs(dx));
        if (press.current.moved > 0) show(e.currentTarget, Math.min(max, Math.max(min, Math.round(press.current.width + dx))));
      }}
      onLostPointerCapture={(e) => {
        if (press.current.moved > 0) keep(e.currentTarget, Math.round(shownWidth(e.currentTarget)));
      }}
      onDoubleClick={(e) => {
        // 第二下按住之后拖开了：那是在拖，不是双击。
        if (press.current.moved <= CLICK_SLOP) keep(e.currentTarget, DEFAULT_PREFS[pref]);
      }}
    />
  );
}

export function Workspace(): React.JSX.Element {
  const sidebarWidth = useStore((s) => s.prefs.sidebarWidth);
  const listWidth = useStore((s) => s.prefs.listWidth);

  // 趁空闲把本机字体列表读好，第一次点开字体菜单时就不用等。
  useEffect(() => {
    const t = window.setTimeout(() => void listSystemFonts(), 1500);
    return () => window.clearTimeout(t);
  }, []);

  // 想要的宽度和各个最小宽度都交给样式表，由它来排（见 app.css 的 .workspace）。
  const style = {
    '--sidebar-w': `${sidebarWidth}px`,
    '--list-w': `${listWidth}px`,
    '--sidebar-min': `${COLUMN_LIMITS.sidebar.min}px`,
    '--list-min': `${COLUMN_LIMITS.list.min}px`,
    '--editor-min': `${EDITOR_MIN_WIDTH}px`,
    '--splitter-w': `${SPLITTER_WIDTH}px`,
  } as React.CSSProperties;

  return (
    <div className="workspace" style={style} data-testid="workspace">
      <Sidebar />
      <Splitter column="sidebar" />
      <ArticleList />
      <Splitter column="list" />
      <EditorPane />
    </div>
  );
}
