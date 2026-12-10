import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronDown,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  Paintbrush,
  Redo2,
  RemoveFormatting,
  Strikethrough,
  Underline,
  Undo2,
} from 'lucide-react';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { controller, type Align, type EditorSnapshot } from '../editor/controller';
import {
  availableCuratedFonts,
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
import { useT } from '../i18n';
import { openDialog, useStore } from '../store';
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
  const curated = useMemo(() => availableCuratedFonts(), []);
  const defaultName = fontLabel(defaultFont);
  const label =
    value === 'mixed'
      ? t.fonts.mixed
      : value === null
        ? t.fonts.defaultIs(defaultName === t.fonts.default ? t.fonts.system : defaultName)
        : fontLabel(value);
  const needle = filter.trim().toLowerCase();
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
            {curated
              .filter((f) => !needle || choiceMatches(f, needle))
              .map((f) => (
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
      <span className="tb-sep" />
      <TbButton title={m.bulletList} active={snap.bulletList} disabled={off} onClick={() => controller.toggle('bulletList')} testId="tb-bullet">
        <List size={16} />
      </TbButton>
      <TbButton title={m.orderedList} active={snap.orderedList} disabled={off} onClick={() => controller.toggle('orderedList')} testId="tb-ordered">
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
          disabled={off}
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
    </div>
  );
}
