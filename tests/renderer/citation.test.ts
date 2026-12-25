/**
 * 引用：在一篇文章里引用另一篇（或者其中一段话），点一下跳过去，再跳回来。
 *
 * 这里测的是规则和状态：复制的是什么、粘贴成什么、显示成什么字、跳到哪儿、“返回”回到哪儿，
 * 以及它和“切换文章”“只读”“撤销”“空白草稿”“同步给主进程”之间的关系。真实页面里的鼠标点击见 tests/e2e/citation.e2e.ts。
 */

import { afterEach, describe, expect, it } from 'vitest';
import type { CiteStyle, DocJson } from '../../src/shared/types';
import { bootRenderer, caretIn, rangeOf, select, sleep, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

type Citation = typeof import('../../src/renderer/src/editor/citation');
/** 和这一次的界面逻辑同一份的 citation 模块（bootRenderer 每次都重新加载界面那几层）。 */
const citationModule = (): Promise<Citation> => import('../../src/renderer/src/editor/citation');

interface CiteAttrs {
  target: string;
  quote: string | null;
  before: string;
  after: string;
  show: string;
  paren: boolean;
}

/** 一份正文里的引用，按先后顺序。 */
function citesIn(doc: DocJson): CiteAttrs[] {
  const out: CiteAttrs[] = [];
  const walk = (node: DocJson): void => {
    if (node.type === 'citation') out.push(node.attrs as unknown as CiteAttrs);
    for (const child of node.content ?? []) walk(child);
  };
  walk(doc);
  return out;
}

/** 新建一篇文章，写上标题和正文（每个字符串一段），固有时间定在 2026 年 12 月的某一天，等它同步完。返回 id。 */
async function write(r: Rig, title: string, day: number, ...paragraphs: string[]): Promise<string> {
  await r.actions.newArticle();
  const id = r.current();
  if (title) r.actions.changeTitle(title);
  paragraphs.forEach((text, i) => {
    if (i > 0) r.controller.editor.commands.splitBlock();
    typeText(r.controller, text);
  });
  await r.main.settle();
  await r.actions.patchArticle(id, { inherent: `2026-12-${String(day).padStart(2, '0')}T09:00:00` });
  return id;
}

/** 屏幕上这篇文章里的第 n 处引用：它在文档里的位置，以及它引的是什么。 */
async function citeOnScreen(r: Rig, n = 0): Promise<{ pos: number; after: number; source: ReturnType<Citation['sourceOf']> }> {
  const { sourceOf } = await citationModule();
  const found: { pos: number; after: number; source: ReturnType<Citation['sourceOf']> }[] = [];
  r.controller.editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'citation') found.push({ pos, after: pos + node.nodeSize, source: sourceOf(node) });
    return true;
  });
  const hit = found[n];
  if (!hit) throw new Error(`屏幕上没有第 ${n + 1} 处引用`);
  return hit;
}

/** 点屏幕上的第 n 处引用（相当于鼠标点了它一下）。 */
async function clickCite(r: Rig, n = 0): Promise<void> {
  const hit = await citeOnScreen(r, n);
  await r.actions.followCitation(hit.source, hit.after);
}

/** 屏幕上标着的那段话（没有标着是 null）。 */
async function marked(r: Rig): Promise<string | null> {
  const { markedPassage } = await citationModule();
  const state = r.controller.editor.state;
  const range = markedPassage(state);
  return range ? state.doc.textBetween(range.from, range.to, '\n') : null;
}

const toasts = (r: Rig): string[] => r.getState().toasts.map((t) => t.message);

/** 工具栏此刻看到的编辑器状态（它在每次变化之后的下一拍才更新）。 */
async function snap(r: Rig): Promise<ReturnType<Rig['controller']['getSnapshot']>> {
  await Promise.resolve();
  return r.controller.getSnapshot();
}

describe('复制为引用、粘贴引用', () => {
  it('引用整篇文章：换一篇粘贴，正文里多出一处引用；一步撤销；可以粘贴很多次；不计入字数；被引的文章一个字都没动', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller, getState } = r;
    const a = await write(r, '周末去了海边', 5, '浪很大，风也很大。');
    const b = await write(r, '读后感', 8, '想起那次旅行');
    await actions.saveFile();
    await main.settle();
    const aBefore = JSON.stringify({ meta: main.vault.getMeta(a), doc: main.vault.getDoc(a) });

    // 在甲上“复制为引用”（没有选区：引的是整篇）
    await actions.selectArticle(a);
    actions.copyCitation();
    expect(toasts(r).at(-1)).toBe('已复制引用：《周末去了海边》。把光标放到要引用的地方，用“粘贴引用”插入。');
    expect(controller.getSnapshot().heldCite).toEqual({ target: a, quote: null, before: '', after: '' });

    // 回到乙，粘贴
    await actions.selectArticle(b);
    caretIn(r, '想起那次旅行', 6);
    actions.pasteCitation();
    await main.settle();
    expect(r.screen()).toBe('想起那次旅行（2026年12月5日）');
    expect(citesIn(main.vault.getDoc(b))).toEqual([{ target: a, quote: null, before: '', after: '', show: 'date', paren: true }]);
    // 光标在引用后面，接着打的字跟在它后面
    typeText(controller, '。');
    await main.settle();
    expect(r.screen()).toBe('想起那次旅行（2026年12月5日）。');
    // 引用显示的字是别的文章的，不算这篇的字数；摘要里只留一个空当；也检索不到
    expect(main.vault.getMeta(b)).toMatchObject({ words: 7, chars: 7, excerpt: '想起那次旅行 。' });
    expect(controller.getSnapshot()).toMatchObject({ words: 7, chars: 7 });
    actions.setQuery('2026年12月5日');
    await main.settle();
    expect(getState().search?.hits).toEqual([]);
    actions.setQuery('');

    // 撤销：先是那个句号，再一下就是整处引用
    controller.undo();
    controller.undo();
    await main.settle();
    expect(r.screen()).toBe('想起那次旅行');
    expect(citesIn(main.vault.getDoc(b))).toEqual([]);
    controller.redo();
    await main.settle();
    expect(r.screen()).toBe('想起那次旅行（2026年12月5日）');

    // 复制一次，可以粘贴很多次；有选区时替换掉选区
    select(r, '想起');
    actions.pasteCitation();
    await main.settle();
    expect(r.screen()).toBe('（2026年12月5日）那次旅行（2026年12月5日）');
    expect(citesIn(main.vault.getDoc(b))).toHaveLength(2);

    // 被引的文章没有因此有任何改动
    expect(JSON.stringify({ meta: main.vault.getMeta(a), doc: main.vault.getDoc(a) })).toBe(aBefore);
    expect(getState().articles.get(a)?.dirty).toBe(false);
    expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);
  });

  it('选中一段话再复制：引的是这段话，连同它前后紧挨着的几个字；两头的空白不要；只选中了空白就还是引整篇', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller } = r;
    const a = await write(r, '海边', 5, '早上出门的时候天还没亮。', '  浪很大，风也很大。  ', '晚上回来就睡了。');
    const b = await write(r, '', 9, '那天');

    await actions.selectArticle(a);
    select(r, '浪很大');
    actions.copyCitation();
    expect(toasts(r).at(-1)).toBe('已复制引用：《海边》里选中的这段话。把光标放到要引用的地方，用“粘贴引用”插入。');
    expect(controller.getSnapshot().heldCite).toEqual({ target: a, quote: '浪很大', before: '早上出门的时候天还没亮。\n  ', after: '，风也很大。  \n晚上回来就睡了。' });

    // 选区两头带着空白、跨着段：空白不要，中间的换行留着
    const from = rangeOf(r, '  浪很大').from;
    const to = rangeOf(r, '晚上回来').to;
    controller.editor.commands.setTextSelection({ from, to });
    actions.copyCitation();
    expect(controller.getSnapshot().heldCite).toMatchObject({ quote: '浪很大，风也很大。  \n晚上回来', before: '早上出门的时候天还没亮。\n  ', after: '就睡了。' });

    await actions.selectArticle(b);
    caretIn(r, '那天', 2);
    actions.pasteCitation();
    await main.settle();
    expect(citesIn(main.vault.getDoc(b))).toEqual([
      { target: a, quote: '浪很大，风也很大。  \n晚上回来', before: '早上出门的时候天还没亮。\n  ', after: '就睡了。', show: 'date', paren: true },
    ]);

    // 只选中了空白：不算选中了一段话
    await actions.selectArticle(a);
    const blank = rangeOf(r, '  浪很大').from;
    controller.editor.commands.setTextSelection({ from: blank, to: blank + 2 });
    actions.copyCitation();
    expect(controller.getSnapshot().heldCite).toEqual({ target: a, quote: null, before: '', after: '' });

    // 焦点在标题框、搜索框里时，正文里的选区在屏幕上看不见：引的是整篇
    select(r, '风也很大');
    const doc = globalThis.document as unknown as { activeElement: unknown };
    doc.activeElement = new HTMLInputElement();
    try {
      actions.copyCitation();
    } finally {
      doc.activeElement = null;
    }
    expect(controller.getSnapshot().heldCite).toEqual({ target: a, quote: null, before: '', after: '' });
  });

  it('很长的一段话只记开头一千个字；前后文各记二十四个字', async () => {
    const r = (rig = await bootRenderer());
    const { actions, controller } = r;
    const long = '字'.repeat(1500);
    await write(r, '长文', 3, `${'前'.repeat(40)}${long}${'后'.repeat(40)}`);
    select(r, long);
    actions.copyCitation();
    const held = controller.getSnapshot().heldCite!;
    expect(held.quote).toBe('字'.repeat(1000));
    expect(held.before).toBe('前'.repeat(24));
    expect(held.after).toBe('字'.repeat(24));
  });

  it('标题和正文都还空着的文章没有可引的；写了标题就可以', async () => {
    const r = (rig = await bootRenderer());
    const { actions, controller } = r;
    await actions.newArticle();
    actions.copyCitation();
    expect(toasts(r).at(-1)).toBe('这篇文章还是空的，没有可以引用的内容。');
    expect(controller.getSnapshot().heldCite).toBeNull();

    actions.changeTitle('只有标题');
    actions.copyCitation();
    expect(controller.getSnapshot().heldCite).toMatchObject({ target: r.current(), quote: null });
  });

  it('还没复制过就粘贴：什么都不变，提示怎么用', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller } = r;
    const a = await write(r, '甲', 1, '正文');
    const calls = main.log.length;
    actions.pasteCitation();
    await main.settle();
    expect(toasts(r).at(-1)).toContain('还没有可以粘贴的引用');
    expect(r.getState().toasts.at(-1)?.level).toBe('info');
    expect(main.text(a)).toBe('正文');
    expect(main.log.length).toBe(calls);
    expect(controller.getSnapshot().canUndo).toBe(true); // 只有打字那一步
  });

  it('粘贴进一篇新建的文章，它就不再是空白草稿：离开之后还在', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions } = r;
    const a = await write(r, '甲', 1, '被引的话');
    actions.copyCitation();
    await actions.newArticle();
    const b = r.current();
    actions.pasteCitation();
    // 马上离开（同步还没来得及按节奏发出去）
    await actions.selectArticle(a);
    await main.settle();
    expect(main.vault.hasArticle(b)).toBe(true);
    expect(main.vault.isBlankDraft(b)).toBe(false);
    expect(r.getState().articles.has(b)).toBe(true);
    expect(citesIn(main.vault.getDoc(b))).toMatchObject([{ target: a, quote: null }]);
    // 存盘、重新读，都在
    expect(await actions.saveFile()).toBe(true);
    expect(main.vault.hasArticle(b)).toBe(true);
  });

  it('复制的引用可以带到别的文章里；文件里的内容整体换掉（放弃修改）之后作废', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller } = r;
    const a = await write(r, '甲', 1, '甲的正文');
    await actions.saveFile();
    typeText(controller, '（没保存的）');
    await main.settle();
    actions.copyCitation();
    expect(controller.getSnapshot().heldCite).not.toBeNull();

    main.confirmAnswers.push(0); // “放弃修改”
    await actions.revertFile();
    await main.settle();
    expect(r.current()).toBe(a);
    expect(controller.getSnapshot().heldCite).toBeNull();
    actions.pasteCitation();
    await main.settle();
    expect(main.text(a)).toBe('甲的正文');
    expect(toasts(r).at(-1)).toContain('还没有可以粘贴的引用');
  });
});

describe('引用显示成什么', () => {
  /** 乙里有一处引用甲的引用，光标紧跟在它后面。 */
  async function cited(title = '周末去了海边'): Promise<{ r: Rig; a: string; b: string }> {
    const r = (rig = await bootRenderer());
    const { main, actions } = r;
    const a = await write(r, title, 5, '浪很大。');
    actions.copyCitation();
    const b = await write(r, '乙', 8, '见');
    actions.pasteCitation();
    await main.settle();
    return { r, a, b };
  }

  it('日期、标题、标题和日期，放不放进括号：六种样子；选了哪种，以后新插入的引用也用哪种', async () => {
    const { r, a, b } = await cited();
    const { main, actions, controller, getState } = r;
    const look = async (patch: Partial<CiteStyle>): Promise<string> => {
      actions.setCiteStyle(patch);
      await main.settle();
      return r.screen();
    };
    expect(r.screen()).toBe('见（2026年12月5日）');
    expect((await snap(r)).cite).toEqual({ count: 1, target: a, show: 'date', paren: true });

    expect(await look({ show: 'title' })).toBe('见（《周末去了海边》）');
    expect(await look({ show: 'both' })).toBe('见（《周末去了海边》，2026年12月5日）');
    expect(await look({ paren: false })).toBe('见《周末去了海边》（2026年12月5日）');
    expect(await look({ show: 'title' })).toBe('见《周末去了海边》');
    expect(await look({ show: 'date' })).toBe('见2026年12月5日');
    expect(citesIn(main.vault.getDoc(b))).toMatchObject([{ show: 'date', paren: false }]);
    expect((await snap(r)).cite).toEqual({ count: 1, target: a, show: 'date', paren: false });

    // 选的样子记成了偏好（主进程那边也记下了），新粘贴的引用照这个样子来
    expect(getState().prefs).toMatchObject({ citeShow: 'date', citeParen: false });
    expect(main.prefs).toMatchObject({ citeShow: 'date', citeParen: false });
    actions.setCiteStyle({ show: 'title' });
    typeText(controller, '又见');
    actions.pasteCitation();
    await main.settle();
    expect(r.screen()).toBe('见《周末去了海边》又见《周末去了海边》');

    // 每换一次样子是一步撤销
    controller.undo(); // 第二处引用
    controller.undo(); // “又见”
    controller.undo(); // 第一处引用：标题 → 日期
    await main.settle();
    expect(r.screen()).toBe('见2026年12月5日');
    expect(citesIn(main.vault.getDoc(b))).toMatchObject([{ show: 'date', paren: false }]);
  });

  it('本来就是这个样子：再选一次什么都不变，不占撤销的一步，也不算改动', async () => {
    const { r } = await cited();
    const { main, actions, controller } = r;
    await actions.saveFile();
    await main.settle();
    const calls = main.log.length;
    actions.setCiteStyle({ show: 'date' });
    actions.setCiteStyle({ paren: true });
    await main.settle();
    expect(main.log.length).toBe(calls); // 没有同步，也没有去改偏好
    expect(main.vault.isDirty).toBe(false);
    controller.undo(); // 撤销的是粘贴那一步，而不是一步“看不出变化”的操作
    await main.settle();
    expect(r.screen()).toBe('见');
  });

  it('选中好几处引用一起改；各处不一样时菜单上如实显示“不一样”；光标不挨着引用时只改以后的', async () => {
    const { r, b } = await cited();
    const { main, actions, controller, getState } = r;
    typeText(controller, '和');
    actions.pasteCitation();
    await main.settle();
    // 光标两边都挨着引用时，说的是前面那一处（刚粘贴进来的引用就在光标前面）
    expect((await snap(r)).cite).toMatchObject({ count: 1, show: 'date', paren: true });
    caretIn(r, '见', 1); // 紧挨着第一处引用的前面
    expect((await snap(r)).cite).toMatchObject({ count: 1 });
    actions.setCiteStyle({ show: 'title', paren: false });
    await main.settle();
    expect(r.screen()).toBe('见《周末去了海边》和（2026年12月5日）');

    controller.editor.commands.selectAll();
    expect((await snap(r)).cite).toMatchObject({ count: 2, show: 'mixed', paren: 'mixed' });
    actions.setCiteStyle({ show: 'both' });
    await main.settle();
    expect(r.screen()).toBe('见《周末去了海边》（2026年12月5日）和（《周末去了海边》，2026年12月5日）');
    expect((await snap(r)).cite).toMatchObject({ count: 2, show: 'both', paren: 'mixed' });
    actions.setCiteStyle({ paren: true });
    await main.settle();
    expect(citesIn(main.vault.getDoc(b)).map((c) => `${c.show}/${c.paren}`)).toEqual(['both/true', 'both/true']);

    // 光标放到不挨着引用的地方：选样子只改偏好，正文不动
    caretIn(r, '见', 0);
    expect((await snap(r)).cite).toBeNull();
    const calls = main.log.filter((line) => line.startsWith('> updateArticle')).length;
    actions.setCiteStyle({ show: 'date' });
    await main.settle();
    expect(main.log.filter((line) => line.startsWith('> updateArticle')).length).toBe(calls);
    expect(getState().prefs.citeShow).toBe('date');
    expect(citesIn(main.vault.getDoc(b)).map((c) => c.show)).toEqual(['both', 'both']);
  });

  it('被引的文章改了标题、改了日期，引用跟着变；没有标题的文章只写日期', async () => {
    const { r, a, b } = await cited();
    const { main, actions } = r;
    actions.setCiteStyle({ show: 'both' });
    await main.settle();
    expect(r.screen()).toBe('见（《周末去了海边》，2026年12月5日）');

    await actions.selectArticle(a);
    actions.changeTitle('在海边的两天');
    await actions.patchArticle(a, { inherent: '2025-01-31T08:00:00' });
    await actions.selectArticle(b);
    expect(r.screen()).toBe('见（《在海边的两天》，2025年1月31日）');
    // 引用里存的只是“引的是谁、显示成哪种”，所以乙本身没有因此改动
    expect(citesIn(main.vault.getDoc(b))).toMatchObject([{ target: a, show: 'both', paren: true }]);

    await actions.selectArticle(a);
    actions.changeTitle('');
    await actions.selectArticle(b);
    expect(r.screen()).toBe('见（2025年1月31日）');
    actions.setCiteStyle({ show: 'title', paren: false });
    expect(r.screen()).toBe('见2025年1月31日');
  });

  it('英文界面：日期、引号、括号都换成英文的写法', async () => {
    const { r } = await cited('A Weekend by the Sea');
    const { main, actions } = r;
    await actions.chooseLanguage('en');
    await main.settle();
    expect(r.screen()).toBe('见(Dec 5, 2026)');
    actions.setCiteStyle({ show: 'both' });
    expect(r.screen()).toBe('见(“A Weekend by the Sea”, Dec 5, 2026)');
    actions.setCiteStyle({ paren: false });
    expect(r.screen()).toBe('见“A Weekend by the Sea” (Dec 5, 2026)');
    actions.setCiteStyle({ show: 'title' });
    expect(r.screen()).toBe('见“A Weekend by the Sea”');
    actions.copyCitation();
    expect(toasts(r).at(-1)).toBe('Citation copied: “乙”. Put the cursor where you want to cite it and use Paste Citation.');
  });

  it('被引的文章进了回收站，引用照常；被永久删除之后显示“已不存在”，点了只说明一声，复制着的引用也作废', async () => {
    const { r, a, b } = await cited();
    const { main, actions, controller, getState } = r;
    // 复制着的还是甲
    expect(controller.getSnapshot().heldCite?.target).toBe(a);

    await actions.trashArticle(a);
    await main.settle();
    await actions.selectArticle(b);
    expect(r.screen()).toBe('见（2026年12月5日）');
    expect(controller.getSnapshot().heldCite?.target).toBe(a);

    main.confirmAnswers.push(0); // “永久删除”
    await actions.purgeArticle(a);
    await main.settle();
    expect(r.current()).toBe(b);
    expect(r.screen()).toBe('见（引用的文章已不存在）');
    actions.setCiteStyle({ paren: false });
    expect(r.screen()).toBe('见引用的文章已不存在');
    expect(controller.getSnapshot().heldCite).toBeNull();

    await clickCite(r);
    expect(r.current()).toBe(b);
    expect(toasts(r).at(-1)).toBe('这处引用指向的文章已经不存在了。');
    expect(getState().citeTrail).toEqual([]);
    actions.pasteCitation();
    expect(toasts(r).at(-1)).toContain('还没有可以粘贴的引用');
  });
});

describe('只读的文章', () => {
  it('回收站里的文章可以被引用、可以顺着它里面的引用跳走，但不能往里粘贴，也不能改它里面引用的样子', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller, getState } = r;
    const a = await write(r, '甲', 1, '甲的正文');
    actions.copyCitation();
    const b = await write(r, '乙', 2, '见');
    actions.pasteCitation();
    await main.settle();
    await actions.trashArticle(b);
    await main.settle();
    await actions.selectArticle(b);
    expect(controller.getSnapshot().editable).toBe(false);
    const stored = JSON.stringify(main.vault.getDoc(b));

    // 往里粘贴、改样子：都不动；选的样子照样记成偏好
    actions.pasteCitation();
    controller.editor.commands.selectAll();
    actions.setCiteStyle({ show: 'both', paren: false });
    await main.settle();
    expect(JSON.stringify(main.vault.getDoc(b))).toBe(stored);
    expect(JSON.stringify(controller.editor.getJSON())).toBe(stored);
    expect(getState().prefs).toMatchObject({ citeShow: 'both', citeParen: false });
    expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);

    // 它可以被引用
    actions.copyCitation();
    expect(controller.getSnapshot().heldCite).toMatchObject({ target: b });

    // 顺着它里面的引用跳走、再回来
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(getState().nav).toEqual({ kind: 'all' }); // 甲不在回收站里：列表换到看得见它的地方
    await actions.citeBack();
    expect(r.current()).toBe(b);
    expect(getState().nav).toEqual({ kind: 'trash' });
    expect(JSON.stringify(main.vault.getDoc(b))).toBe(stored);
  });
});

describe('点一处引用：跳到原文，再跳回来', () => {
  /** 甲有三段，乙里引了甲的“浪很大，风也很大”（光标紧跟在引用后面）。 */
  async function linked(): Promise<{ r: Rig; a: string; b: string }> {
    const r = (rig = await bootRenderer());
    const { main, actions } = r;
    const a = await write(r, '海边', 5, '早上出门的时候天还没亮。', '浪很大，风也很大。', '晚上回来就睡了。');
    select(r, '浪很大，风也很大');
    actions.copyCitation();
    const b = await write(r, '读后感', 8, '想起那天');
    actions.pasteCitation();
    typeText(r.controller, '的事。');
    await main.settle();
    await actions.saveFile();
    await main.settle();
    return { r, a, b };
  }

  it('跳到被引的文章，被引的那段话标出来、光标在它开头；“返回”回到刚才那篇、光标在那处引用后面', async () => {
    const { r, a, b } = await linked();
    const { main, actions, controller, getState } = r;
    const { after } = await citeOnScreen(r);
    const calls = main.log.filter((line) => line.startsWith('> updateArticle')).length;

    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(controller.articleId).toBe(a);
    expect(await marked(r)).toBe('浪很大，风也很大');
    expect(controller.editor.state.selection.empty).toBe(true);
    expect(controller.editor.state.selection.from).toBe(rangeOf(r, '浪很大').from);
    expect(getState().citeTrail).toEqual([{ articleId: b, pos: after }]);

    // 挪光标、选文字：还标着；一动正文就不标了
    caretIn(r, '晚上回来', 2);
    expect(await marked(r)).toBe('浪很大，风也很大');
    typeText(controller, '很晚');
    expect(await marked(r)).toBeNull();
    controller.undo();
    await main.settle();

    await actions.citeBack();
    expect(r.current()).toBe(b);
    expect(controller.editor.state.selection.from).toBe(after);
    expect(getState().citeTrail).toEqual([]);
    typeText(controller, '！');
    await main.settle();
    expect(r.screen()).toBe('想起那天（2026年12月5日）！的事。');

    // 跳转本身不改任何一篇文章：这一路上同步过去的只有打的那几个字
    const updates = main.log.filter((line) => line.startsWith('> updateArticle')).slice(calls);
    expect(updates.every((line) => line.includes('很晚') || line.includes('晚上回来就睡了') || line.includes('！'))).toBe(true);
    expect(main.text(a)).toBe('早上出门的时候天还没亮。\n浪很大，风也很大。\n晚上回来就睡了。');
    expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);
  });

  it('离开被引的文章再回来，不该还标着上一次的那段话', async () => {
    const { r, a, b } = await linked();
    const { actions } = r;
    await clickCite(r);
    expect(await marked(r)).toBe('浪很大，风也很大');
    await actions.selectArticle(b);
    expect(await marked(r)).toBeNull();
    await actions.selectArticle(a);
    expect(await marked(r)).toBeNull();
  });

  it('只是跳过去看一眼，两篇文章都不算有改动', async () => {
    const { r, a, b } = await linked();
    const { main, actions, getState } = r;
    expect(main.vault.isDirty).toBe(false);
    const calls = main.log.filter((line) => line.startsWith('> updateArticle')).length;
    await clickCite(r);
    await actions.citeBack();
    await main.settle();
    expect(main.log.filter((line) => line.startsWith('> updateArticle')).length).toBe(calls);
    expect(main.vault.isDirty).toBe(false);
    expect(getState().info?.dirty).toBe(false);
    expect([a, b].map((id) => getState().articles.get(id)?.dirty)).toEqual([false, false]);
  });

  it('原文里有好几处一样的话：跳到当初引的那一处', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions } = r;
    await write(r, '重复', 5, '第一天：下雨了。', '第二天：下雨了。', '第三天：下雨了。');
    const second = rangeOf(r, '第二天：').to;
    r.controller.editor.commands.setTextSelection({ from: second, to: second + 3 });
    actions.copyCitation();
    expect(r.controller.getSnapshot().heldCite).toMatchObject({ quote: '下雨了', before: '第一天：下雨了。\n第二天：', after: '。\n第三天：下雨了。' });
    await write(r, '乙', 8, '见');
    actions.pasteCitation();
    await main.settle();

    await clickCite(r);
    expect(await marked(r)).toBe('下雨了');
    expect(r.controller.editor.state.selection.from).toBe(second);
  });

  it('原文后来改过：前后文变了也找得到；那段话本身没了，就只到这篇文章，并如实说一声', async () => {
    const { r, a, b } = await linked();
    const { main, actions, controller } = r;
    // 在被引的那段话前面加一段、后面改几个字：那段话还在
    await actions.selectArticle(a);
    caretIn(r, '早上出门', 0);
    typeText(controller, '（补记）');
    select(r, '晚上回来就睡了');
    typeText(controller, '夜里很安静');
    await main.settle();
    await actions.selectArticle(b);
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(await marked(r)).toBe('浪很大，风也很大');

    // 把那段话改掉
    select(r, '风也很大');
    typeText(controller, '没有风');
    await main.settle();
    await actions.citeBack();
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(await marked(r)).toBeNull();
    expect(toasts(r).at(-1)).toBe('这就是被引用的文章，但它后来改动过，当初引用的那段话已经找不到了。');
    expect(r.getState().citeTrail).toHaveLength(1); // 人已经到了这篇文章，照样回得去
  });

  it('引的是整篇文章：到了就是，不标什么，也不挪那篇文章里的光标', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller } = r;
    const a = await write(r, '甲', 1, '第一段', '第二段');
    actions.copyCitation();
    const at = controller.editor.state.selection.from; // 甲里的光标：在文末
    const b = await write(r, '乙', 2, '见');
    actions.pasteCitation();
    await main.settle();
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(await marked(r)).toBeNull();
    expect(controller.editor.state.selection.from).toBe(at);
    expect(toasts(r).filter((m) => m.includes('找不到'))).toEqual([]);
    await actions.citeBack();
    expect(r.current()).toBe(b);
  });

  it('一路跳了好几次：每按一次“返回”往回走一步；自己走回去了，那一步就不用再留着；“不用返回了”清掉来路', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, getState } = r;
    const a = await write(r, '甲', 1, '甲的正文');
    actions.copyCitation();
    const b = await write(r, '乙', 2, '乙引甲：');
    actions.pasteCitation();
    await main.settle();
    actions.copyCitation(); // 现在复制的是乙
    const c = await write(r, '丙', 3, '丙引乙：');
    actions.pasteCitation();
    await main.settle();
    const trail = (): string[] => getState().citeTrail.map((leap) => leap.articleId);

    await clickCite(r); // 丙 → 乙
    await clickCite(r); // 乙 → 甲
    expect(r.current()).toBe(a);
    expect(trail()).toEqual([c, b]);
    await actions.citeBack();
    expect(r.current()).toBe(b);
    expect(trail()).toEqual([c]);
    await actions.citeBack();
    expect(r.current()).toBe(c);
    expect(trail()).toEqual([]);
    await actions.citeBack(); // 没有可返回的了：什么都不发生
    expect(r.current()).toBe(c);

    // 跳过去之后自己在列表里点了回来：这一步不用再留着
    await clickCite(r); // 丙 → 乙
    expect(trail()).toEqual([c]);
    await actions.selectArticle(a); // 去别处看看：来路还在
    expect(trail()).toEqual([c]);
    await actions.selectArticle(c);
    expect(trail()).toEqual([]);

    // 连按两次“返回”：往回走两步
    await clickCite(r);
    await clickCite(r);
    expect(trail()).toEqual([c, b]);
    const first = actions.citeBack();
    const second = actions.citeBack();
    await Promise.all([first, second]);
    expect(r.current()).toBe(c);
    expect(trail()).toEqual([]);

    await clickCite(r);
    actions.dismissCiteTrail();
    expect(trail()).toEqual([]);
    expect(r.current()).toBe(b);
  });

  it('引用自己这篇文章里的一段话：在同一篇里跳过去、跳回来', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller, getState } = r;
    const a = await write(r, '长文', 1, '开头说过的一句话。', '中间。', '结尾：见');
    select(r, '开头说过的一句话');
    actions.copyCitation();
    caretIn(r, '结尾：见', 4);
    actions.pasteCitation();
    await main.settle();
    const { after } = await citeOnScreen(r);

    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(await marked(r)).toBe('开头说过的一句话');
    expect(getState().citeTrail).toEqual([{ articleId: a, pos: after }]);
    await actions.citeBack();
    expect(r.current()).toBe(a);
    expect(await marked(r)).toBeNull();
    expect(controller.editor.state.selection.from).toBe(after);
    expect(getState().citeTrail).toEqual([]);
  });

  it('被引的文章不在列表现在显示的范围里：列表换到看得见它的地方；本来就看得见的话，筛选条件不动', async () => {
    let work = '';
    const r = (rig = await bootRenderer((main) => {
      work = main.vault.addCategory('工作', Date.now()).id;
    }));
    const { main, actions, getState } = r;
    const diary = getState().categories[0]!.id;
    const a = await write(r, '甲', 1, '甲的正文');
    actions.copyCitation();
    const b = await write(r, '乙', 2, '见');
    actions.pasteCitation();
    await main.settle();
    await actions.patchArticle(b, { categoryId: work });
    await main.settle();
    expect(getState().articles.get(b)?.categoryId).toBe(work);

    // 正看着“工作”这个类别：甲在“日记”里
    actions.setNav({ kind: 'category', id: work });
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(getState().nav).toEqual({ kind: 'all' });

    // 甲、乙都看得见：类别、时间这些筛选不动
    await actions.citeBack();
    actions.setNav({ kind: 'all' });
    actions.setTimeSel({ kind: 'year', year: '2026' });
    await clickCite(r);
    expect(getState().timeSel).toEqual({ kind: 'year', year: '2026' });
    await actions.citeBack();

    // 正在检索，结果里没有甲
    actions.setQuery('见');
    await main.settle();
    expect(getState().search?.hits.map((h) => h.id)).toEqual([b]);
    await clickCite(r);
    expect(r.current()).toBe(a);
    expect(getState()).toMatchObject({ query: '', search: null, timeSel: null });
    expect(getState().nav).toEqual({ kind: 'all' });
    expect(diary).toBe(getState().articles.get(a)?.categoryId);
  });

  it('出发的那篇文章被永久删除了：回不去的那一步随之拿掉', async () => {
    const { r, a, b } = await linked();
    const { main, actions, getState } = r;
    await clickCite(r);
    expect(getState().citeTrail).toHaveLength(1);
    await actions.trashArticle(b);
    await main.settle();
    expect(getState().citeTrail).toHaveLength(1); // 在回收站里：还回得去
    main.confirmAnswers.push(0);
    await actions.purgeArticle(b);
    await main.settle();
    expect(getState().citeTrail).toEqual([]);
    await actions.citeBack();
    expect(r.current()).toBe(a);
  });

  it('内容还在路上时，屏幕完整地停在原来那篇：这时打的字算它的；到了之后才标出那段话、记下来路', async () => {
    const { r, a, b } = await linked();
    const { main, actions, controller, getState } = r;
    const hit = await citeOnScreen(r);
    const gate = main.gateReply('getArticle');
    const going = actions.followCitation(hit.source, hit.after);
    await gate.arrived;
    expect(r.current()).toBe(b);
    expect(controller.articleId).toBe(b);
    expect(getState().citeTrail).toEqual([]);
    typeText(controller, '（路上打的）');
    gate.release();
    await going;
    await main.settle();

    expect(r.current()).toBe(a);
    expect(await marked(r)).toBe('浪很大，风也很大');
    expect(getState().citeTrail).toEqual([{ articleId: b, pos: hit.after }]);
    expect(main.text(b)).toContain('（路上打的）');
    expect(main.text(a)).toBe('早上出门的时候天还没亮。\n浪很大，风也很大。\n晚上回来就睡了。');
  });

  it('跳到一半用户自己点了别的文章：这次跳转不算数——不记来路，也不在别的文章里标什么', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, getState } = r;
    const a = await write(r, '甲', 1, '同样的一句话。');
    select(r, '同样的一句话');
    actions.copyCitation();
    const c = await write(r, '丙', 2, '同样的一句话。'); // 丙里碰巧有一样的话
    const b = await write(r, '乙', 3, '见');
    actions.pasteCitation();
    await main.settle();
    const hit = await citeOnScreen(r);

    const gate = main.gateReply('getArticle');
    const going = actions.followCitation(hit.source, hit.after);
    await gate.arrived;
    const elsewhere = actions.selectArticle(c);
    gate.release();
    await Promise.all([going, elsewhere]);
    await main.settle();

    expect(r.current()).toBe(c);
    expect(await marked(r)).toBeNull();
    expect(getState().citeTrail).toEqual([]);
    expect(main.text(a)).toBe('同样的一句话。');
    expect(getState().articles.has(b)).toBe(true);
  });

  it('有对话框开着、正在等“是否恢复”的时候，点引用和“返回”都不动', async () => {
    const { r, b } = await linked();
    const { actions, getState } = r;
    await clickCite(r);
    await actions.citeBack();
    expect(r.current()).toBe(b);

    r.store.openDialog({ kind: 'help' });
    await clickCite(r);
    expect(r.current()).toBe(b);
    expect(getState().citeTrail).toEqual([]);
    r.store.closeDialog();

    await clickCite(r);
    r.store.openDialog({ kind: 'help' });
    await actions.citeBack();
    expect(r.current()).not.toBe(b);
    expect(getState().citeTrail).toHaveLength(1);
  });

  it('刚新建的文章里粘贴了引用、马上点它：这篇新文章不会被当成空白草稿清掉，还回得来', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, getState } = r;
    const a = await write(r, '甲', 1, '甲的正文');
    actions.copyCitation();
    await actions.newArticle();
    const b = r.current();
    actions.pasteCitation();
    await clickCite(r); // 同步还没来得及按节奏发出去
    await main.settle();
    expect(r.current()).toBe(a);
    expect(main.vault.hasArticle(b)).toBe(true);
    expect(getState().articles.has(b)).toBe(true);
    await actions.citeBack();
    expect(r.current()).toBe(b);
    expect(r.screen()).toBe('（2026年12月1日）');
  });

  it('菜单命令：复制为引用、粘贴引用、返回引用处', async () => {
    const { r, a, b } = await linked();
    const { main, actions, controller } = r;
    await clickCite(r);
    expect(r.current()).toBe(a);
    await actions.runCommand('citeBack');
    expect(r.current()).toBe(b);

    select(r, '想起');
    await actions.runCommand('copyCitation');
    expect(controller.getSnapshot().heldCite).toMatchObject({ target: b, quote: '想起' });
    caretIn(r, '的事。', 3);
    await actions.runCommand('pasteCitation');
    await main.settle();
    expect(r.screen()).toBe('想起那天（2026年12月5日）的事。（2026年12月8日）');

    // 焦点在标题框里：“粘贴引用”不往正文里插东西
    const doc = globalThis.document as unknown as { activeElement: unknown };
    doc.activeElement = new HTMLInputElement();
    try {
      await actions.runCommand('pasteCitation');
    } finally {
      doc.activeElement = null;
    }
    await sleep(5);
    expect(r.screen()).toBe('想起那天（2026年12月5日）的事。（2026年12月8日）');
  });
});

describe('一段话在正文里的位置', () => {
  it('取一段话、再把它找回来：跨段、带硬换行、夹着别的引用都对得上', async () => {
    const r = (rig = await bootRenderer());
    const { main, actions, controller } = r;
    const { flatten, locate, passageAt } = await import('../../src/renderer/src/editor/passage');
    const a = await write(r, '甲', 1, '被引的');
    actions.copyCitation();
    await write(r, '乙', 2, '第一段文字');
    controller.editor.commands.setHardBreak();
    typeText(controller, '换行之后');
    actions.pasteCitation();
    typeText(controller, '引用之后');
    controller.editor.commands.splitBlock();
    typeText(controller, '第二段😀文字');
    await main.settle();

    const doc = controller.editor.state.doc;
    const { text, at } = flatten(doc);
    const obj = String.fromCharCode(0xfffc);
    expect(text).toBe(`第一段文字\n换行之后${obj}引用之后\n第二段😀文字`);
    expect(at).toHaveLength(text.length);
    // 和主进程拼出来的纯文字是同一个字符串
    expect(main.text(r.current())).toBe(text);

    const from = rangeOf(r, '段文字').from;
    const to = doc.content.size - 3; // 到“第二段😀”为止
    const passage = passageAt(doc, from, to)!;
    expect(passage.quote).toBe(`段文字\n换行之后${obj}引用之后\n第二段😀`);
    expect(passage.before).toBe('第一');
    expect(passage.after).toBe('文字');
    const found = locate(doc, passage)!;
    expect(found.from).toBe(from);
    expect(doc.textBetween(found.from, found.to, '\n', obj)).toBe(`段文字${obj}换行之后${obj}引用之后\n第二段😀`);
    expect(citesIn(main.vault.getDoc(r.current()))).toMatchObject([{ target: a }]);

    // 只有别的引用、空白：不算一段话
    const cite = (await citeOnScreen(r)).pos;
    expect(passageAt(doc, cite, cite + 1)).toBeNull();
    expect(locate(doc, { quote: '没有这句话', before: '', after: '' })).toBeNull();
    expect(locate(doc, { quote: null, before: '', after: '' })).toBeNull();
  });
});
