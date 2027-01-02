import { CaseSensitive, ChevronDown, ChevronRight, ChevronUp, WholeWord, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { MAX_QUERY_LENGTH, type SearchOptions } from '../../../shared/search';
import { closeFind } from '../actions';
import { controller } from '../editor/controller';
import { useFittingPlaceholder } from '../fit';
import { useT } from '../i18n';
import { imeKey } from '../ime';
import { toast, useStore } from '../store';

/** 文内查找与替换。浮在编辑区右上角。 */
export function FindBar(): React.JSX.Element {
  const t = useT();
  const seed = useStore((s) => s.findSeed);
  const snap = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const [query, setQueryText] = useState(seed?.query ?? '');
  const [options, setOptions] = useState<SearchOptions>(seed?.options ?? {});
  const [showReplace, setShowReplace] = useState(false);
  const [replacement, setReplacement] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const appliedFor = useRef<string | null>(null);

  // 从外部带入查找内容（跨文章检索的结果、选中的文字）。query 为 null 时只是要回焦点，查找词不动。
  useEffect(() => {
    if (!seed) return;
    if (seed.query !== null) {
      setQueryText(seed.query);
      setOptions(seed.options);
      controller.find(seed.query, seed.options, seed.index);
      appliedFor.current = controller.articleId;
    }
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, [seed]);

  // 换了一篇文章：把当前的查找内容套用到新文章上。
  useEffect(() => {
    if (snap.articleId && appliedFor.current !== snap.articleId) {
      appliedFor.current = snap.articleId;
      if (query && snap.findQuery !== query) controller.find(query, options);
    }
  }, [snap.articleId]); // eslint-disable-line react-hooks/exhaustive-deps

  const apply = (q: string, o: SearchOptions): void => {
    controller.find(q, o); // 先找：万一出了错，框里还是上一次的词，和正文里标着的、“替换”要换的对得上
    setQueryText(q);
    setOptions(o);
  };

  const position = snap.findCount === 0 ? (query ? t.find.noResults : '') : `${snap.findActive + 1} / ${snap.findCount}`;
  // 编辑区窄的时候查找框会跟着变窄：提示文字放不下就换成短的。
  const findHint = useFittingPlaceholder(inputRef, t.find.placeholder, t.find.placeholderShort);

  return (
    <div
      className="findbar"
      data-testid="findbar"
      onKeyDown={(e) => {
        // 输入法选词时按 Esc 是取消选词，不是关查找条。
        if (e.key === 'Escape' && !imeKey(e)) {
          e.stopPropagation();
          closeFind();
        }
      }}
    >
      <button className="icon-btn subtle" title={showReplace ? t.find.hideReplace : t.find.showReplace} onClick={() => setShowReplace((v) => !v)} data-testid="find-toggle-replace">
        {showReplace ? <ChevronDown /> : <ChevronRight />}
      </button>
      <div className="find-rows">
        <div className="find-row">
          <input
            ref={inputRef}
            className="find-input"
            value={query}
            maxLength={MAX_QUERY_LENGTH}
            placeholder={findHint}
            spellCheck={false}
            data-testid="find-input"
            onChange={(e) => apply(e.target.value, options)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !imeKey(e)) {
                e.preventDefault();
                controller.findStep(e.shiftKey ? -1 : 1);
              }
            }}
          />
          <div className="find-tail">
            <span className={`find-count ${query && snap.findCount === 0 ? 'none' : ''}`} data-testid="find-count">
              {position}
            </span>
            <button
              className={`icon-btn toggle ${options.caseSensitive ? 'on' : ''}`}
              title={t.find.matchCase}
              onClick={() => apply(query, { ...options, caseSensitive: !options.caseSensitive })}
            >
              <CaseSensitive />
            </button>
            <button
              className={`icon-btn toggle ${options.wholeWord ? 'on' : ''}`}
              title={t.find.wholeWord}
              onClick={() => apply(query, { ...options, wholeWord: !options.wholeWord })}
            >
              <WholeWord />
            </button>
            <button className="icon-btn" title={t.common.shortcut(t.find.previous, '⇧Enter')} disabled={snap.findCount === 0} onClick={() => controller.findStep(-1)} data-testid="find-prev">
              <ChevronUp />
            </button>
            <button className="icon-btn" title={t.common.shortcut(t.find.next, 'Enter')} disabled={snap.findCount === 0} onClick={() => controller.findStep(1)} data-testid="find-next">
              <ChevronDown />
            </button>
            {/* 点 × 不拿走焦点：关掉之后光标去哪儿，要看它原来在不在查找条里 */}
            <button className="icon-btn" title={t.common.shortcut(t.common.close, 'Esc')} onMouseDown={(e) => e.preventDefault()} onClick={closeFind} data-testid="find-close">
              <X />
            </button>
          </div>
        </div>
        {showReplace && (
          <div className="find-row">
            <input
              className="find-input"
              value={replacement}
              placeholder={t.find.replaceWith}
              spellCheck={false}
              data-testid="replace-input"
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !imeKey(e)) {
                  e.preventDefault();
                  controller.replaceOne(replacement);
                }
              }}
            />
            <div className="find-tail">
              <button
                className="btn small"
                disabled={snap.findCount === 0 || !snap.editable}
                onClick={() => controller.replaceOne(replacement)}
                data-testid="replace-one"
              >
                {t.find.replace}
              </button>
              <button
                className="btn small"
                disabled={snap.findCount === 0 || !snap.editable}
                data-testid="replace-all"
                onClick={() => {
                  const n = controller.replaceEvery(replacement);
                  if (n > 0) toast(t.actions.replaced(n));
                }}
              >
                {t.find.replaceAll}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
