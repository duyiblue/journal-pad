import { useEffect, useRef } from 'react';
import {
  COLUMN_LIMITS,
  dragColumn,
  EDITOR_MIN_WIDTH,
  shownColumns,
  SPLITTER_WIDTH,
  type ColumnKey,
} from '../../../shared/layout';
import { DEFAULT_PREFS } from '../../../shared/types';
import { updatePrefs } from '../actions';
import { listSystemFonts } from '../editor/fonts';
import { useT } from '../i18n';
import { getState, useStore } from '../store';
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
 * 拖动过程中直接改工作区上的 CSS 变量：指针走到哪，线就跟到哪（不经过 React，其余组件不用跟着重画）；
 * 松手时才把结果写进偏好。能拖到多宽由 dragColumn 决定，页面怎么排由样式表决定，规则见 shared/layout.ts。
 */
function Splitter({ column }: { column: ColumnKey }): React.JSX.Element {
  const t = useT();
  const { pref, cssVar } = COLUMNS[column];
  /** 给正在进行的拖动收尾；没有在拖时是 null。 */
  const endDrag = useRef<(() => void) | null>(null);
  /** 最近一次按下是不是一次真正的拖动（挪动超出了手抖的范围）。 */
  const dragged = useRef(false);

  // 拖到一半这条线没了（例如文件被关掉）：照样收尾。
  useEffect(() => () => endDrag.current?.(), []);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    e.preventDefault(); // 这一下不去选文字，也不抢走正文里的光标
    endDrag.current?.(); // 上一次拖动万一没收到“松手”，先给它收尾

    const line = e.currentTarget;
    const workspace = line.parentElement;
    if (!workspace) return;
    const total = (): number => workspace.getBoundingClientRect().width;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const { sidebarWidth, listWidth } = getState().prefs;
    const wanted = { sidebar: sidebarWidth, list: listWidth };
    // 从屏幕上实际显示的宽度算起（窗口窄的时候它可能比想要的宽度小），线才不会在刚拖动时跳一下。
    const startWidth = shownColumns(wanted, total())[column];
    /** 拖到现在这一栏的宽度；null 表示指针还没动过。 */
    let width: number | null = null;
    dragged.current = false;

    const move = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      // “松手”那一下没收到（例如在别的窗口上松的手）：指针回来时按键已经不是按着的了。
      if ((ev.buttons & 1) === 0) return end();
      const dx = ev.clientX - startX;
      if (dx === 0 && width === null) return;
      if (Math.abs(dx) > CLICK_SLOP) dragged.current = true;
      width = dragColumn(column, wanted, total(), startWidth + dx)[column];
      workspace.style.setProperty(cssVar, `${width}px`);
    };
    const up = (ev: PointerEvent): void => {
      if (ev.pointerId === pointerId) end();
    };
    const end = (): void => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      endDrag.current = null;
      document.body.classList.remove('resizing');
      if (line.hasPointerCapture(pointerId)) line.releasePointerCapture(pointerId);
      // 没动过就什么都不改。动过：样式里已经是这个宽度了，偏好跟上，React 之后写回去的也是同一个值。
      if (width !== null && width !== wanted[column]) updatePrefs({ [pref]: width });
    };

    // 监听挂在 window 上：指针离开这条线、离开窗口，或者页面中途被对话框盖住，都还能收到移动和松手。
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    endDrag.current = end;
    document.body.classList.add('resizing');
    try {
      // 拖动期间指针归这条线：路过的列表行、按钮不会跟着出现悬停效果。
      line.setPointerCapture(pointerId);
    } catch {
      /* 抓不住也不要紧，上面的监听照样管用 */
    }
  };

  const onDoubleClick = (): void => {
    // 第二下按住之后拖开了：那是在拖，不是双击。
    if (dragged.current) return;
    updatePrefs({ [pref]: DEFAULT_PREFS[pref] });
  };

  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      title={t.workspace.splitterTitle}
      data-testid={`splitter-${column}`}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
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

  // 想要的宽度和各个最小宽度都交给样式表，由它按“窗口放得下”来排（见 app.css 的 .workspace）。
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
