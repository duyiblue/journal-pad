/**
 * 文内查找（与替换）。
 *
 * 匹配规则与跨文章检索完全相同（shared/search.ts），按文本块逐块匹配，
 * 所以“搜索结果里的第 N 处”就是这里的第 N 处。
 */

import type { Node as PMNode } from '@tiptap/pm/model';
import { closeHistory } from '@tiptap/pm/history';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view';
import { compileQuery, findAll, type SearchOptions } from '../../../shared/search';
import { LEAF_PLACEHOLDER } from '../../../shared/text';

export interface FindMatch {
  from: number;
  to: number;
}

export interface FindState {
  query: string;
  options: SearchOptions;
  matches: FindMatch[];
  /** 当前高亮的那一处在 matches 里的下标；没有则为 -1。 */
  active: number;
  deco: DecorationSet;
}

type FindMeta =
  | { type: 'set'; query: string; options: SearchOptions; active?: number }
  | { type: 'active'; active: number }
  /** 刚替换了一处；resumeAt 是换上去的文字的末尾，下一处从这里往后找。 */
  | { type: 'replaced'; resumeAt: number };

export const findKey = new PluginKey<FindState>('jpFind');

const EMPTY: FindState = { query: '', options: {}, matches: [], active: -1, deco: DecorationSet.empty };

/** 在整篇文档里找出所有匹配。 */
export function computeMatches(doc: PMNode, query: string, options: SearchOptions): FindMatch[] {
  const re = compileQuery(query, options);
  const out: FindMatch[] = [];
  if (!re) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // 把文本块拼成一个字符串，同时记下每个字符对应的文档位置。
    let text = '';
    const positions: number[] = [];
    node.forEach((child, offset) => {
      const start = pos + 1 + offset;
      if (child.isText) {
        const t = child.text ?? '';
        for (let i = 0; i < t.length; i++) positions.push(start + i);
        text += t;
      } else {
        positions.push(start);
        text += child.type.name === 'hardBreak' ? '\n' : LEAF_PLACEHOLDER;
      }
    });
    for (const [s, e] of findAll(text, re)) {
      out.push({ from: positions[s]!, to: positions[e - 1]! + 1 });
    }
    return false;
  });
  return out;
}

function buildDeco(doc: PMNode, matches: FindMatch[], active: number): DecorationSet {
  if (matches.length === 0) return DecorationSet.empty;
  return DecorationSet.create(
    doc,
    matches.map((m, i) => Decoration.inline(m.from, m.to, { class: i === active ? 'jp-find jp-find-active' : 'jp-find' })),
  );
}

function withMatches(doc: PMNode, query: string, options: SearchOptions, wantActive: number, anchor: number): FindState {
  const matches = computeMatches(doc, query, options);
  let active = -1;
  if (matches.length > 0) {
    if (wantActive >= 0 && wantActive < matches.length) active = wantActive;
    else {
      // 默认选中光标之后的第一处。
      active = matches.findIndex((m) => m.to > anchor);
      if (active === -1) active = 0;
    }
  }
  return { query, options, matches, active, deco: buildDeco(doc, matches, active) };
}

export function findPlugin(): Plugin<FindState> {
  return new Plugin<FindState>({
    key: findKey,
    state: {
      init: () => EMPTY,
      apply(tr: Transaction, prev: FindState, _old: EditorState, next: EditorState): FindState {
        const meta = tr.getMeta(findKey) as FindMeta | undefined;
        if (meta?.type === 'set') {
          if (!meta.query) return EMPTY;
          return withMatches(next.doc, meta.query, meta.options, meta.active ?? -1, next.selection.from);
        }
        if (meta?.type === 'active') {
          if (prev.matches.length === 0) return prev;
          const active = ((meta.active % prev.matches.length) + prev.matches.length) % prev.matches.length;
          return { ...prev, active, deco: buildDeco(next.doc, prev.matches, active) };
        }
        if (!prev.query) return prev;
        if (meta?.type === 'replaced') {
          // 接着从“刚换上去的文字之后”找：换上去的文字里即使又含有查找词（cat → cats），也不会原地打转。
          const matches = computeMatches(next.doc, prev.query, prev.options);
          let active = matches.findIndex((m) => m.from >= meta.resumeAt);
          if (active === -1) active = matches.length > 0 ? 0 : -1; // 后面没有了：回到第一处
          return { ...prev, matches, active, deco: buildDeco(next.doc, matches, active) };
        }
        if (tr.docChanged) {
          // 文档变了：重新匹配，尽量让“当前处”留在原来的位置附近。
          const prevActive = prev.matches[prev.active];
          const anchor = prevActive ? tr.mapping.map(prevActive.from, -1) : next.selection.from;
          const matches = computeMatches(next.doc, prev.query, prev.options);
          let active = matches.findIndex((m) => m.from >= anchor);
          if (active === -1) active = matches.length > 0 ? matches.length - 1 : -1;
          return { ...prev, matches, active, deco: buildDeco(next.doc, matches, active) };
        }
        return prev;
      },
    },
    props: {
      decorations(state) {
        return findKey.getState(state)?.deco ?? null;
      },
    },
  });
}

export function getFindState(state: EditorState): FindState {
  return findKey.getState(state) ?? EMPTY;
}

/**
 * 去掉一份编辑状态里的查找高亮（文档、光标、撤销历史都不变）。
 * 文章被切走、状态暂存起来之前调用：高亮属于“查找条”，不属于某一篇文章。
 */
export function stripFind(state: EditorState): EditorState {
  if (!getFindState(state).query) return state;
  const meta: FindMeta = { type: 'set', query: '', options: {} };
  return state.apply(state.tr.setMeta(findKey, meta).setMeta('addToHistory', false));
}

function scrollToMatch(view: EditorView, match: FindMatch | undefined): void {
  if (!match) return;
  try {
    const dom = view.domAtPos(match.from).node;
    const el = dom.nodeType === Node.ELEMENT_NODE ? (dom as Element) : dom.parentElement;
    el?.scrollIntoView({ block: 'center', inline: 'nearest' });
  } catch {
    /* 位置暂时无法定位时忽略 */
  }
}

/** 设置（或清除）查找内容。activeIndex 用于“跳到第 N 处”。 */
export function setFind(view: EditorView, query: string, options: SearchOptions, activeIndex?: number): FindState {
  const meta: FindMeta = { type: 'set', query, options, active: activeIndex };
  view.dispatch(view.state.tr.setMeta(findKey, meta).setMeta('addToHistory', false));
  const st = getFindState(view.state);
  scrollToMatch(view, st.matches[st.active]);
  return st;
}

export function clearFind(view: EditorView): void {
  if (!getFindState(view.state).query) return;
  view.dispatch(view.state.tr.setMeta(findKey, { type: 'set', query: '', options: {} } satisfies FindMeta));
}

/** 跳到下一处（dir = 1）或上一处（dir = -1）。 */
export function stepFind(view: EditorView, dir: 1 | -1): FindState {
  const st = getFindState(view.state);
  if (st.matches.length === 0) return st;
  const meta: FindMeta = { type: 'active', active: st.active + dir };
  view.dispatch(view.state.tr.setMeta(findKey, meta));
  const next = getFindState(view.state);
  scrollToMatch(view, next.matches[next.active]);
  return next;
}

/** 把光标选区放到当前匹配处（关闭查找条时用，方便接着编辑）。 */
export function selectActiveMatch(view: EditorView): void {
  const st = getFindState(view.state);
  const m = st.matches[st.active];
  if (!m) return;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, m.from, m.to)));
}

/** 替换当前这一处，然后跳到下一处。返回是否替换了。 */
export function replaceActive(view: EditorView, replacement: string): boolean {
  const st = getFindState(view.state);
  const m = st.matches[st.active];
  if (!m || !view.editable) return false;
  const tr = view.state.tr;
  if (replacement) tr.insertText(replacement, m.from, m.to);
  else tr.delete(m.from, m.to);
  const meta: FindMeta = { type: 'replaced', resumeAt: m.from + replacement.length };
  view.dispatch(closeHistory(tr.setMeta(findKey, meta))); // 每次替换都是独立的一步撤销
  const next = getFindState(view.state);
  scrollToMatch(view, next.matches[next.active]);
  return true;
}

/** 全部替换（一步完成，可以一次撤销）。返回替换的处数。 */
export function replaceAll(view: EditorView, replacement: string): number {
  const st = getFindState(view.state);
  if (st.matches.length === 0 || !view.editable) return 0;
  const tr = view.state.tr;
  for (let i = st.matches.length - 1; i >= 0; i--) {
    const m = st.matches[i]!;
    if (replacement) tr.insertText(replacement, m.from, m.to);
    else tr.delete(m.from, m.to);
  }
  view.dispatch(closeHistory(tr));
  view.dispatch(closeHistory(view.state.tr)); // 之后的输入另起一步
  return st.matches.length;
}
