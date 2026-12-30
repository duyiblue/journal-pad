import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronDown,
  ImagePlus,
  ImageUp,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  MessagesSquare,
  Minus,
  Paintbrush,
  PenLine,
  Plus,
  Quote,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Table2,
  Underline,
  Undo2,
  X,
} from 'lucide-react';
import { Fragment, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { citeLabel } from '../../../shared/cite';
import { CITE_SHOWS, type ChatOp, type ChatSide, type CiteStyle, type TableOp } from '../../../shared/types';
import { annotate, askChatShot, citeName, copyCitation, insertImage, pasteCitation, setCiteStyle } from '../actions';
import { NEW_CHAT, otherSide } from '../editor/chat';
import { brief } from '../editor/citation';
import { COLOR_NAMES, COLORS, type ColorMark, type ColorName } from '../editor/color';
import { controller, type Align, type EditorSnapshot } from '../editor/controller';
import {
  availableLocalFonts,
  BUNDLED_FONTS,
  choiceLabel,
  choiceMatches,
  familyToValue,
  fontLabel,
  listSystemFonts,
  namedSizes,
  NUMERIC_SIZES,
  parseSizeInput,
  sizeLabel,
} from '../editor/fonts';
import { inNativeField } from '../fieldHistory';
import { useT } from '../i18n';
import { citeTarget, openDialog, useStore } from '../store';
import { Popover } from './Popover';

/** 工具栏上的按钮不应该抢走编辑器的焦点和选区。 */
const keepFocus = (e: React.MouseEvent): void => e.preventDefault();

function TbButton(props: {
  title: string;
  active?: boolean;
  /** 按钮亮着时是哪一种亮法（格式刷：刷一次就放下，还是一直拿着）。 */
  mode?: string;
  disabled?: boolean;
  onClick: (e: React.MouseEvent) => void;
  children: React.ReactNode;
  testId?: string;
}): React.JSX.Element {
  return (
    <button
      className={`tb-btn ${props.active ? 'on' : ''}`}
      title={props.title}
      disabled={props.disabled}
      onMouseDown={keepFocus}
      onClick={props.onClick}
      data-testid={props.testId}
      data-mode={props.mode}
      aria-pressed={props.active}
    >
      {props.children}
    </button>
  );
}

function FontMenu({ value, disabled }: { value: EditorSnapshot['fontFamily']; disabled: boolean }): React.JSX.Element {
  const t = useT();
  const defaultFont = useStore((s) => s.prefs.defaultFontFamily);
  const [filter, setFilter] = useState('');
  const [system, setSystem] = useState<string[]>([]);
  const [showAll, setShowAll] = useState(false);
  const local = useMemo(() => availableLocalFonts(), []);
  const defaultName = fontLabel(defaultFont);
  const label =
    value === 'mixed'
      ? t.fonts.mixed
      : value === null
        ? t.fonts.defaultIs(defaultName === t.fonts.default ? t.fonts.system : defaultName)
        : fontLabel(value);
  const needle = filter.trim().toLowerCase();
  // 两组：自带的在前，本机的在后；筛选时只留对得上的，一项都不剩的那一组连标题一起不显示
  const groups = [
    { title: t.fonts.bundled, fonts: BUNDLED_FONTS },
    { title: t.fonts.local, fonts: local },
  ]
    .map((g) => ({ ...g, fonts: g.fonts.filter((f) => !needle || choiceMatches(f, needle)) }))
    .filter((g) => g.fonts.length > 0);
  const matchedSystem = needle || showAll ? system.filter((f) => f.toLowerCase().includes(needle)).slice(0, 400) : [];

  return (
    <Popover
      className="tb-font"
      onOpen={() => {
        setFilter('');
        setShowAll(false);
        // 在点击事件里调用，才被允许读取本机字体列表。
        void listSystemFonts().then(setSystem);
      }}
      button={({ toggle }) => (
        <button className="tb-select" disabled={disabled} onMouseDown={keepFocus} onClick={toggle} title={t.fonts.fontTitle} data-testid="tb-font">
          <span
            className={`tb-select-label ${value === null ? 'is-default' : ''}`}
            style={value && value !== 'mixed' ? { fontFamily: value } : undefined}
          >
            {label}
          </span>
          <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu font-menu" data-testid="font-menu">
          <input
            className="menu-filter"
            placeholder={t.fonts.filter}
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            spellCheck={false}
          />
          <div className="menu-scroll">
            {!needle && (
              <>
                <button
                  className={`menu-item ${value === null ? 'on' : ''}`}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    controller.setFontFamily(null);
                    close();
                  }}
                >
                  {t.fonts.default}
                </button>
                <div className="menu-sep" />
              </>
            )}
            {groups.map((group, i) => (
              <Fragment key={group.title}>
                {i > 0 && <div className="menu-sep" />}
                <div className="menu-group">{group.title}</div>
                {group.fonts.map((f) => (
                  <button
                    key={f.value}
                    className={`menu-item ${value === f.value ? 'on' : ''}`}
                    style={{ fontFamily: f.value }}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      controller.setFontFamily(f.value);
                      close();
                    }}
                  >
                    {choiceLabel(f)}
                  </button>
                ))}
              </Fragment>
            ))}
            {system.length > 0 && !needle && !showAll && (
              <>
                <div className="menu-sep" />
                <button className="menu-item muted" onMouseDown={keepFocus} onClick={() => setShowAll(true)}>
                  {t.fonts.allSystem(system.length)}
                </button>
              </>
            )}
            {matchedSystem.length > 0 && <div className="menu-sep" />}
            {matchedSystem.map((name) => (
              <button
                key={name}
                className="menu-item"
                onMouseDown={keepFocus}
                onClick={() => {
                  controller.setFontFamily(familyToValue(name));
                  close();
                }}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="menu-sep" />
          <button
            className="menu-item muted"
            onClick={() => {
              close();
              openDialog({ kind: 'defaults' });
            }}
          >
            {t.fonts.setDefaults}
          </button>
        </div>
      )}
    </Popover>
  );
}

function SizeMenu({ value, disabled }: { value: EditorSnapshot['fontSize']; disabled: boolean }): React.JSX.Element {
  const t = useT();
  const named = namedSizes();
  const defaultSize = useStore((s) => s.prefs.defaultFontSize);
  const [custom, setCustom] = useState('');
  const label = value === 'mixed' ? '—' : sizeLabel(value ?? defaultSize);

  const apply = (pt: number | null, close: () => void): void => {
    controller.setFontSize(pt);
    close();
  };

  return (
    <Popover
      className="tb-size"
      onOpen={() => setCustom('')}
      button={({ toggle }) => (
        <button className="tb-select" disabled={disabled} onMouseDown={keepFocus} onClick={toggle} title={t.fonts.sizeTitle} data-testid="tb-size">
          <span className={`tb-select-label ${value === null ? 'is-default' : ''}`}>{label}</span>
          <ChevronDown size={13} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu size-menu" data-testid="size-menu">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const pt = parseSizeInput(custom);
              if (pt !== null) apply(pt, close);
            }}
          >
            <input
              className="menu-filter"
              placeholder={t.fonts.customSize}
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              data-testid="size-custom"
              inputMode="decimal"
            />
          </form>
          <div className="menu-scroll">
            <button className={`menu-item ${value === null ? 'on' : ''}`} onMouseDown={keepFocus} onClick={() => apply(null, close)}>
              {t.fonts.defaultSize(sizeLabel(defaultSize))}
            </button>
            <div className="menu-sep" />
            <div className={`size-grid ${named.length === 0 ? 'single' : ''}`}>
              {named.length > 0 && (
                <div>
                  {named.map((s) => (
                    <button
                      key={s.label}
                      className={`menu-item ${value === s.pt ? 'on' : ''}`}
                      onMouseDown={keepFocus}
                      onClick={() => apply(s.pt, close)}
                      data-size={s.pt}
                    >
                      {s.label}
                      <span className="menu-hint">{s.pt}</span>
                    </button>
                  ))}
                </div>
              )}
              <div>
                {NUMERIC_SIZES.map((pt) => (
                  <button
                    key={pt}
                    className={`menu-item ${value === pt ? 'on' : ''}`}
                    onMouseDown={keepFocus}
                    onClick={() => apply(pt, close)}
                    data-size={pt}
                  >
                    {pt}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </Popover>
  );
}

/** 一个这种颜色、衬着这种底色的 A。null 是默认的。 */
function ColorSample({ textColor, highlight }: Record<ColorMark, ColorName | null>): React.JSX.Element {
  const look = (mark: ColorMark, className: string, name: ColorName | null) =>
    name ? { className, style: { '--c': COLORS[name][mark] } as React.CSSProperties } : {};
  return (
    <span {...look('highlight', 'jp-highlight', highlight)}>
      <span {...look('textColor', 'jp-color', textColor)}>A</span>
    </span>
  );
}

/**
 * 字的颜色和底色：点开是两排颜色，点一个就用上、菜单收起。按钮上的 A 是选中的文字（没有选中，就是接下来输入的文字）现在的样子；
 * 各处不一样的那一项照默认的画。
 */
function ColorMenu({ snap }: { snap: EditorSnapshot }): React.JSX.Element {
  const t = useT();
  const plain = { textColor: null, highlight: null };
  const shown = (mark: ColorMark): ColorName | null => (snap[mark] === 'mixed' ? null : snap[mark]);
  return (
    <Popover
      className="tb-color"
      button={({ toggle }) => (
        <button className="tb-btn" title={t.colors.title} disabled={!snap.editable} onMouseDown={keepFocus} onClick={toggle} data-testid="tb-color">
          <ColorSample textColor={shown('textColor')} highlight={shown('highlight')} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu color-menu" data-testid="color-menu">
          {(['textColor', 'highlight'] as const).map((mark) => (
            <Fragment key={mark}>
              <div className="menu-group">{t.colors[mark]}</div>
              <div className="color-row">
                {[null, ...COLOR_NAMES].map((name) => {
                  const label = name ? t.colors.names[name] : t.colors.default[mark];
                  return (
                    <button
                      key={name}
                      className={`color-cell ${snap[mark] === name ? 'on' : ''}`}
                      title={label}
                      aria-label={label}
                      aria-pressed={snap[mark] === name}
                      onMouseDown={keepFocus}
                      onClick={() => {
                        controller.setColor(mark, name);
                        close();
                      }}
                      data-testid={`${mark}-${name ?? 'default'}`}
                    >
                      <ColorSample {...plain} {...{ [mark]: name }} />
                    </button>
                  );
                })}
              </div>
            </Fragment>
          ))}
        </div>
      )}
    </Popover>
  );
}

/**
 * 引用菜单：复制为引用、粘贴引用，以及引用显示成什么样。
 * 光标挨着一处引用（或者选中了几处）时，选的样子马上用在它们身上；不然选的是以后新插入的引用用什么样子。
 */
function CiteMenu({ snap, mac }: { snap: EditorSnapshot; mac: boolean }): React.JSX.Element {
  const t = useT();
  const m = t.cite;
  const prefShow = useStore((s) => s.prefs.citeShow);
  const prefParen = useStore((s) => s.prefs.citeParen);
  // 引用显示的是别的文章的标题、日期：它们变了，菜单里的示例也要跟着变。
  useStore((s) => s.articles);
  /** 打开菜单的那一刻，焦点是不是在标题框、搜索框这样的输入框里：那时正文里的选区看不见，“复制为引用”引的是整篇（和 copyCitation 一样）。 */
  const [outside, setOutside] = useState(false);

  // 只读的文章里引用改不了：这时选的同样是“以后新插入的引用”的样子。
  const touched = snap.editable ? snap.cite : null;
  const show = touched ? touched.show : prefShow;
  const paren = touched ? touched.paren : prefParen;
  const held = snap.heldCite;
  const heldName = held ? citeName(held.target) : '';
  // 示例里写的是哪篇文章：光标挨着的那处引用引的那篇；没有就用复制着的那篇；再没有就拿屏幕上这一篇打个样。
  const sample =
    (touched && citeTarget(touched.target)) || (held && citeTarget(held.target)) || (snap.articleId !== null ? citeTarget(snap.articleId) : null);
  const example = (style: CiteStyle): string => (sample ? citeLabel(style, sample) : '');

  return (
    <Popover
      className="tb-cite"
      onOpen={() => setOutside(inNativeField())}
      button={({ toggle }) => (
        <button
          className={`tb-btn ${snap.cite ? 'on' : ''}`}
          title={t.toolbar.cite}
          disabled={snap.articleId === null}
          onMouseDown={keepFocus}
          onClick={toggle}
          data-testid="tb-cite"
          aria-pressed={snap.cite !== null}
        >
          <Quote size={16} />
        </button>
      )}
    >
      {(close) => (
        <div className="menu cite-menu" data-testid="cite-menu">
          <button
            className="menu-item"
            onMouseDown={keepFocus}
            onClick={() => {
              copyCitation();
              close();
            }}
            data-testid="cite-copy"
          >
            {snap.selChars > 0 && !outside ? m.copySelection : m.copyEntry}
            <span className="menu-hint">{mac ? '⇧⌘K' : 'Ctrl+Shift+K'}</span>
          </button>
          <button
            className="menu-item"
            disabled={!snap.editable || held === null}
            onMouseDown={keepFocus}
            onClick={() => {
              pasteCitation();
              close();
            }}
            data-testid="cite-paste"
          >
            {m.paste}
            <span className="menu-hint">{mac ? '⌘K' : 'Ctrl+K'}</span>
          </button>
          {held && (
            <div className="menu-note cite-held" data-testid="cite-held">
              {held.quote === null ? m.heldEntry(heldName) : m.heldPassage(heldName, brief(held.quote, 24))}
            </div>
          )}
          <div className="menu-sep" />
          <div className="menu-note cite-style-title" data-testid="cite-style-title">
            {m.styleTitle(touched?.count ?? 0)}
          </div>
          {CITE_SHOWS.map((value) => (
            <button
              key={value}
              className={`menu-item ${show === value ? 'on' : ''}`}
              role="menuitemradio"
              aria-checked={show === value}
              onMouseDown={keepFocus}
              onClick={() => setCiteStyle({ show: value })}
              data-testid={`cite-show-${value}`}
            >
              {m.show[value]}
              <span className="menu-hint cite-example">{example({ show: value, paren: paren !== false })}</span>
            </button>
          ))}
          <button
            className={`menu-item check-item ${paren === true ? 'on' : ''}`}
            role="menuitemcheckbox"
            aria-checked={paren === 'mixed' ? 'mixed' : paren}
            onMouseDown={keepFocus}
            onClick={() => setCiteStyle({ paren: paren !== true })}
            data-testid="cite-paren"
          >
            <span className="check-box">{paren === true ? <Check size={13} /> : paren === 'mixed' ? <Minus size={13} /> : null}</span>
            {m.parenOption}
          </button>
          <div className="menu-sep" />
          <button
            className="menu-item"
            onMouseDown={keepFocus}
            onClick={() => {
              close();
              openDialog({ kind: 'ranking' });
            }}
            data-testid="cite-ranking"
          >
            {t.menu.ranking}
          </button>
        </div>
      )}
    </Popover>
  );
}

/** 表格菜单上的操作，null 是分隔线。 */
const TABLE_OPS: (TableOp | null)[] = ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', null, 'deleteRow', 'deleteColumn', null, 'merge', 'split', 'headerRow', null, 'deleteTable'];
/** 插入表格时的格子图有多大。 */
const GRID_ROWS = 8;
const GRID_COLS = 8;

/**
 * 表格按钮。光标在表格里时，菜单里是表格的操作（增删行列、合并拆分、标题行、删除表格）；
 * 不在表格里时，是一张小格子图：鼠标移到哪一格，就是几行几列，点一下插入。
 */
function TableMenu({ snap }: { snap: EditorSnapshot }): React.JSX.Element {
  const t = useT();
  const f = t.figure;
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const table = snap.editable ? snap.table : null;
  const usable = (op: TableOp): boolean =>
    !table || (op === 'merge' ? table.merge : op === 'split' ? table.split : op === 'deleteRow' ? table.deleteRow : op === 'deleteColumn' ? table.deleteColumn : true);

  return (
    <Popover
      className="tb-table"
      onOpen={() => setSize([0, 0])}
      button={({ toggle }) => (
        <button
          className={`tb-btn ${table ? 'on' : ''}`}
          title={t.toolbar.table}
          disabled={!snap.editable}
          onMouseDown={keepFocus}
          onClick={toggle}
          data-testid="tb-table"
          aria-pressed={table !== null}
        >
          <Table2 size={16} />
        </button>
      )}
    >
      {(close) =>
        table ? (
          <div className="menu table-menu" data-testid="table-menu">
            {TABLE_OPS.map((op, i) =>
              op === null ? (
                <div key={i} className="menu-sep" />
              ) : (
                <button
                  key={op}
                  className={`menu-item ${op === 'headerRow' ? `check-item ${table.header ? 'on' : ''}` : ''}`}
                  disabled={!usable(op)}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    controller.tableCommand(op);
                    close();
                  }}
                  data-testid={`table-${op}`}
                >
                  {op === 'headerRow' && <span className="check-box">{table.header ? <Check size={13} /> : null}</span>}
                  {f.tableOps[op]}
                </button>
              ),
            )}
          </div>
        ) : (
          <div className="menu table-grid" data-testid="table-grid">
            <div className="grid" onMouseLeave={() => setSize([0, 0])}>
              {Array.from({ length: GRID_ROWS * GRID_COLS }, (_, i) => {
                const r = Math.floor(i / GRID_COLS) + 1;
                const c = (i % GRID_COLS) + 1;
                return (
                  <button
                    key={i}
                    className={`grid-cell ${r <= size[0] && c <= size[1] ? 'on' : ''}`}
                    aria-label={f.tableSize(r, c)}
                    onMouseEnter={() => setSize([r, c])}
                    onFocus={() => setSize([r, c])}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      controller.insertTable(r, c);
                      close();
                    }}
                    data-testid={`grid-${r}-${c}`}
                  />
                );
              })}
            </div>
            <div className="menu-note" data-testid="grid-size">
              {size[0] ? f.tableSize(size[0], size[1]) : f.tableHint}
            </div>
          </div>
        )
      }
    </Popover>
  );
}

/** 聊天记录菜单上的操作，null 是分隔线。 */
const CHAT_OPS: (ChatOp | null)[] = ['themAbove', 'meAbove', 'themBelow', 'meBelow', null, 'switchSide', 'editTime', 'deleteMessage', null, 'deleteChat'];

/**
 * 聊天记录按钮。光标在聊天记录里时，菜单里是消息的操作（插入、换人说、标日期和时间、删除）；
 * 不在里面时，是一小段预览：先排好有几条消息、各是谁说的，再插入；或者从聊天截图里认出来。
 */
function ChatMenu({ snap }: { snap: EditorSnapshot }): React.JSX.Element {
  const t = useT();
  const c = t.chat;
  const mac = useStore((s) => s.platform === 'darwin');
  const [sides, setSides] = useState(NEW_CHAT);
  const rows = useRef<HTMLDivElement>(null);
  const chat = snap.editable ? snap.chat : null;
  const usable = (op: ChatOp): boolean =>
    !chat || (op === 'deleteMessage' ? chat.deletable : ['themAbove', 'meAbove', 'switchSide', 'editTime'].includes(op) ? chat.message : true);
  const add = (side: ChatSide): void => {
    flushSync(() => setSides([...sides, side]));
    if (rows.current) rows.current.scrollTop = rows.current.scrollHeight; // 排了很多条时，滚到刚加的这条
  };

  return (
    <Popover
      className="tb-chat"
      onOpen={() => setSides(NEW_CHAT)}
      button={({ toggle }) => (
        <button
          className={`tb-btn ${chat ? 'on' : ''}`}
          title={t.toolbar.chat}
          disabled={!snap.editable}
          onMouseDown={keepFocus}
          onClick={toggle}
          data-testid="tb-chat"
          aria-pressed={chat !== null}
        >
          <MessagesSquare size={16} />
        </button>
      )}
    >
      {(close) =>
        chat ? (
          <div className="menu chat-menu" data-testid="chat-menu">
            {CHAT_OPS.map((op, i) =>
              op === null ? (
                <div key={i} className="menu-sep" />
              ) : (
                <button
                  key={op}
                  className="menu-item"
                  disabled={!usable(op)}
                  onMouseDown={keepFocus}
                  onClick={() => {
                    controller.chatCommand(op);
                    close();
                  }}
                  data-testid={`chat-${op}`}
                >
                  {c.ops[op]}
                  {op === 'switchSide' && <span className="menu-hint">Tab</span>}
                </button>
              ),
            )}
          </div>
        ) : (
          <div className="menu chat-picker" data-testid="chat-picker" onMouseDown={keepFocus}>
            <div className="chat-rows" ref={rows}>
              {sides.map((side, i) => (
                <div key={i} className="chat-row" data-side={side} data-testid={`chat-row-${i}`}>
                  <button className="chat-bubble" onClick={() => setSides(sides.with(i, otherSide(side)))}>
                    {c[side]}
                  </button>
                  <button
                    className="icon-btn subtle"
                    title={c.remove}
                    disabled={sides.length === 1}
                    onClick={() => setSides(sides.filter((_, j) => j !== i))}
                    data-testid={`chat-remove-${i}`}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
            </div>
            <div className="chat-add">
              {(['them', 'me'] as const).map((side) => (
                <button key={side} className="btn small" onClick={() => add(side)} data-testid={`chat-add-${side}`}>
                  <Plus size={13} />
                  {c[side]}
                </button>
              ))}
            </div>
            <p className="menu-note">{c.pickHint}</p>
            <button
              className="btn primary small"
              onClick={() => {
                controller.insertChat(sides);
                close();
              }}
              data-testid="chat-insert"
            >
              {c.insert(sides.length)}
            </button>
            {/* 认图上的字用的是 macOS 自带的，别的系统上没有 */}
            {mac && (
              <button
                className="btn small"
                onClick={() => {
                  close();
                  askChatShot();
                }}
                data-testid="chat-from-shot"
              >
                <ImageUp size={13} />
                {c.fromShot}
              </button>
            )}
          </div>
        )
      }
    </Popover>
  );
}

const ALIGNS: { value: Align; title: 'alignLeft' | 'alignCenter' | 'alignRight' | 'justify'; icon: React.ReactNode }[] = [
  { value: 'left', title: 'alignLeft', icon: <AlignLeft size={16} /> },
  { value: 'center', title: 'alignCenter', icon: <AlignCenter size={16} /> },
  { value: 'right', title: 'alignRight', icon: <AlignRight size={16} /> },
  { value: 'justify', title: 'justify', icon: <AlignJustify size={16} /> },
];

export function Toolbar(): React.JSX.Element {
  const t = useT();
  const m = t.menu;
  const tip = t.common.shortcut;
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const mac = useStore((s) => s.platform === 'darwin');
  const mod = mac ? '⌘' : 'Ctrl+';
  const off = !snap.editable;
  const inList = snap.bulletList || snap.orderedList;
  // 列表放不进物体。对齐按钮管的是物体时（表格的格子里不是，见 figure.ts 的 alignedFigure），“两端对齐”没有意义。
  const inFigure = snap.figure !== null;
  const onFigure = inFigure && snap.table === null;

  return (
    <div className="toolbar" data-testid="toolbar">
      <TbButton title={tip(m.undo, `${mod}Z`)} disabled={off || !snap.canUndo} onClick={() => controller.undo()} testId="tb-undo">
        <Undo2 size={16} />
      </TbButton>
      <TbButton title={tip(m.redo, mac ? '⇧⌘Z' : 'Ctrl+Y')} disabled={off || !snap.canRedo} onClick={() => controller.redo()} testId="tb-redo">
        <Redo2 size={16} />
      </TbButton>
      <TbButton
        title={t.toolbar.painter}
        active={snap.painter !== null}
        mode={snap.painter ?? undefined}
        // 刷子拿在手里时按钮一直点得动（哪怕屏幕上换成了一篇只读的文章）：总得能把它放下。
        disabled={off && snap.painter === null}
        onClick={(e) => {
          // 单击：拿起（刷一次就放下）；已经拿着就放下。双击（连点的第二下）：一直拿着，直到按 Esc 或再点一次。
          if (e.detail >= 2) controller.startPainter('sticky');
          else if (controller.getSnapshot().painter !== null) controller.stopPainter();
          else controller.startPainter('once');
        }}
        testId="tb-painter"
      >
        <Paintbrush size={16} />
      </TbButton>
      <span className="tb-sep" />
      <FontMenu value={snap.fontFamily} disabled={off} />
      <SizeMenu value={snap.fontSize} disabled={off} />
      <span className="tb-sep" />
      <TbButton title={tip(m.bold, `${mod}B`)} active={snap.bold} disabled={off} onClick={() => controller.toggle('bold')} testId="tb-bold">
        <Bold size={16} />
      </TbButton>
      <TbButton title={tip(m.italic, `${mod}I`)} active={snap.italic} disabled={off} onClick={() => controller.toggle('italic')} testId="tb-italic">
        <Italic size={16} />
      </TbButton>
      <TbButton title={tip(m.underline, `${mod}U`)} active={snap.underline} disabled={off} onClick={() => controller.toggle('underline')} testId="tb-underline">
        <Underline size={16} />
      </TbButton>
      <TbButton title={m.strike} active={snap.strike} disabled={off} onClick={() => controller.toggle('strike')} testId="tb-strike">
        <Strikethrough size={16} />
      </TbButton>
      <ColorMenu snap={snap} />
      <span className="tb-sep" />
      <TbButton title={m.bulletList} active={snap.bulletList} disabled={off || inFigure} onClick={() => controller.toggle('bulletList')} testId="tb-bullet">
        <List size={16} />
      </TbButton>
      <TbButton title={m.orderedList} active={snap.orderedList} disabled={off || inFigure} onClick={() => controller.toggle('orderedList')} testId="tb-ordered">
        <ListOrdered size={16} />
      </TbButton>
      <TbButton title={tip(t.toolbar.outdent, '⇧Tab')} disabled={off || !inList} onClick={() => controller.indent(-1)} testId="tb-outdent">
        <IndentDecrease size={16} />
      </TbButton>
      <TbButton title={tip(t.toolbar.indent, 'Tab')} disabled={off || !inList} onClick={() => controller.indent(1)} testId="tb-indent">
        <IndentIncrease size={16} />
      </TbButton>
      <span className="tb-sep" />
      {ALIGNS.map((a) => (
        <TbButton
          key={a.value}
          title={t.toolbar[a.title]}
          active={snap.align === a.value}
          disabled={off || (onFigure && a.value === 'justify')}
          onClick={() => controller.setAlign(a.value)}
          testId={`tb-align-${a.value}`}
        >
          {a.icon}
        </TbButton>
      ))}
      <span className="tb-sep" />
      <TbButton title={m.clearFormat} disabled={off} onClick={() => controller.clearFormat()} testId="tb-clear">
        <RemoveFormatting size={16} />
      </TbButton>
      <span className="tb-sep" />
      <TbButton title={t.toolbar.image} disabled={off} onClick={() => void insertImage()} testId="tb-image">
        <ImagePlus size={16} />
      </TbButton>
      <TableMenu snap={snap} />
      <ChatMenu snap={snap} />
      <CiteMenu snap={snap} mac={mac} />
      <TbButton title={tip(t.toolbar.annotate, mac ? '⌥⌘M' : 'Ctrl+Alt+M')} disabled={off} onClick={annotate} testId="tb-annotate">
        <PenLine size={16} />
      </TbButton>
    </div>
  );
}
