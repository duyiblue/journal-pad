/**
 * Vault 的模型测试：随机执行各种修改操作（包括“保存进行到一半”时插进来的操作、保存失败、放弃修改），
 * 每一步都和一个朴素的参照模型对表：内存里的内容、各种“有改动”标记、写进文件的内容，
 * 以及“此刻崩溃，凭上次保存的文件 + 恢复日志能不能原样恢复”。
 *
 * 正文里也会随机放进图片：保存之后索引里必须有正文用到的每一张，崩溃恢复（文件 + 日志 + 日志旁边的图片）之后也是。
 * （图片的字节真的写进文件、搬来搬去，在 images-model.test.ts 里测。）
 * 批注、星也随机地写、改、去掉：它们要保存、要能恢复，但修改时间、历史版本只跟着标题和正文变。
 *
 * 重点是“空白草稿”规则：
 *   - 空白草稿（新建之后从来没有过内容、标题、批注，也没动过属性的文章）不算改动、不进恢复日志、不写进文件；
 *   - 其余任何改动都必须算改动、必须进恢复日志、保存后必须在文件里。
 *     写过字又清空了的文章不是空白草稿。
 *
 * 环境变量：VAULT_SEEDS（默认 150）、VAULT_START、VAULT_STEPS（默认 120）、VAULT_ONLY（只跑这一个种子，并打印操作序列）。
 */

import { expect, it } from 'vitest';
import type { ImageRecord } from '../../src/main/storage/codec';
import { assetId, parseJournal, Vault } from '../../src/main/vault';
import { docAssets } from '../../src/shared/assets';
import { DEFAULT_ALIGN, hasContent } from '../../src/shared/text';
import type { ArticleInput, ArticlePatch, DocJson, Note, Stars } from '../../src/shared/types';
import { doc, payloadOf, vaultOf } from './helpers';

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface MArticle {
  title: string;
  doc: string;
  /** 批注，写成 JSON。 */
  notes: string;
  /** 标题或正文最近一次改动的时间。 */
  editedAt: number;
  cat: string;
  tags: string[];
  stars: Stars;
  inherent: string;
  deletedAt: number | null;
}
interface MState {
  cats: [string, string][];
  tags: [string, string][];
  articles: Map<string, MArticle>;
}

const cloneState = (s: MState): MState => ({
  cats: s.cats.map((c) => [...c] as [string, string]),
  tags: s.tags.map((t) => [...t] as [string, string]),
  articles: new Map([...s.articles].map(([id, a]) => [id, { ...a, tags: [...a.tags] }])),
});

const sameArticle = (a: MArticle, b: MArticle): boolean =>
  a.title === b.title &&
  a.doc === b.doc &&
  a.notes === b.notes &&
  a.cat === b.cat &&
  a.stars === b.stars &&
  a.inherent === b.inherent &&
  a.deletedAt === b.deletedAt &&
  JSON.stringify([...a.tags].sort()) === JSON.stringify([...b.tags].sort());

/** 这篇文章引用了哪些别的文章（正文里至多一处引用，见 citeOnly）。 */
const citesOf = (id: string, a: MArticle): string => {
  const target = /"citation","attrs":\{"target":"([^"]+)"/.exec(a.doc)?.[1] ?? '';
  return target === id ? '' : target;
};

/** 正文里什么都没有：没有字，也没有引用、图片这样的对象（它们不计字数，但它们是内容）。 */
const isEmptyDoc = (json: string): boolean => !hasContent(JSON.parse(json) as DocJson);

/** 一张图片在 Vault 里的样子（字节不归它管）。 */
const fakeImage = (n: number): ImageRecord => ({ id: assetId(Buffer.from(`图片${n}`)), type: 'image/png', size: 100 * n, key: 'k'.repeat(43) });

/** 一段文字，下面一张图片（题注可以是空的）。 */
const withImage = (text: string, src: string, caption: string): DocJson => ({
  type: 'doc',
  content: [
    ...(text ? doc(text).content! : []),
    {
      type: 'figure',
      attrs: { align: 'center', width: null },
      content: [{ type: 'image', attrs: { src, width: 10, height: 10 } }, caption ? { type: 'caption', content: [{ type: 'text', text: caption }] } : { type: 'caption' }],
    },
  ],
});

/** 只有一处引用、一个字都没有的正文。 */
const citeOnly = (target: string): DocJson => ({
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      attrs: { textAlign: DEFAULT_ALIGN },
      content: [{ type: 'citation', attrs: { target, quote: null, before: '', after: '', show: 'date', paren: true } }],
    },
  ],
});

function run(seed: number, steps: number): string[] {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const problems: string[] = [];
  const trace: string[] = [];
  const problem = (m: string): void => {
    problems.push(`${m}（第 ${trace.length} 步：${trace.at(-1)}）`);
  };

  let now = Date.UTC(2026, 11, 8, 12, 0, 0);
  const tick = (): number => (now += 1000);
  const vault = Vault.createEmpty(now);
  let saved: MState = { cats: [], tags: [], articles: new Map() };
  let working: MState = { cats: [], tags: [], articles: new Map() };
  /** 这次打开期间新建、从来没有过内容和标题、属性没被动过、还没进过文件的文章。 */
  const drafts = new Set<string>();
  let lastPayload: Buffer;
  let n = 0;
  /** 放进来一张图片（放进来不算改动，正文用上了才算）。以前放过的也再放一次：用过它的文章要是永久删除了，它就跟着被忘掉了。 */
  const addPicture = (): string => {
    const image = fakeImage(1 + Math.floor(rnd() * 4));
    vault.addImage(image);
    return image.id;
  };
  /** 这些正文用到的图片，在 v 里都取得到。 */
  const imagesThere = (v: Vault, docs: Iterable<string>, what: string): void => {
    for (const json of docs) {
      for (const id of docAssets(JSON.parse(json) as DocJson)) {
        if (!v.hasImage(id)) problem(`${what}：少了图片 ${id}`);
      }
    }
  };

  /** 标题和正文跟文件里的一样，就是没有修改过，时间也是文件里的：别的（类别、批注……）改没改都不算。 */
  const settleTimes = (): void => {
    for (const [id, a] of working.articles) {
      const s = saved.articles.get(id);
      if (s && s.title === a.title && s.doc === a.doc) a.editedAt = s.editedAt;
    }
  };

  const isBlank = (id: string): boolean => {
    const a = working.articles.get(id);
    return !!a && drafts.has(id) && a.title === '' && isEmptyDoc(a.doc) && a.notes === '[]' && a.deletedAt === null;
  };
  const modelDirty = (): boolean => {
    if (JSON.stringify(saved.cats) !== JSON.stringify(working.cats)) return true;
    if (JSON.stringify(saved.tags) !== JSON.stringify(working.tags)) return true;
    for (const [id, a] of working.articles) {
      if (isBlank(id)) continue;
      const s = saved.articles.get(id);
      if (!s || !sameArticle(a, s)) return true;
    }
    for (const id of saved.articles.keys()) if (!working.articles.has(id)) return true;
    return false;
  };
  const readVault = (v: Vault, skipBlank: boolean): MState => {
    const articles = new Map<string, MArticle>();
    for (const a of v.states()) {
      if (skipBlank && v.isBlankDraft(a.id)) continue;
      articles.set(a.id, {
        title: a.title,
        doc: a.content.json,
        notes: JSON.stringify(a.notes),
        editedAt: a.editedAt,
        cat: a.categoryId,
        tags: [...a.tagIds],
        stars: a.stars,
        inherent: a.inherent,
        deletedAt: a.deletedAt,
      });
    }
    return { cats: v.categories.map((c) => [c.id, c.name]), tags: v.tags.map((t) => [t.id, t.name]), articles };
  };
  const diff = (expected: MState, actual: MState, what: string): void => {
    if (JSON.stringify(expected.cats) !== JSON.stringify(actual.cats)) problem(`${what}：类别表不一样`);
    if (JSON.stringify(expected.tags) !== JSON.stringify(actual.tags)) problem(`${what}：标签表不一样`);
    for (const [id, e] of expected.articles) {
      const a = actual.articles.get(id);
      if (!a) problem(`${what}：少了文章 ${id}（“${e.title}” / ${e.doc.slice(0, 60)}）`);
      else if (!sameArticle(a, e)) problem(`${what}：文章 ${id} 不一样：应为 ${JSON.stringify(e)}，实际 ${JSON.stringify(a)}`);
    }
    for (const id of actual.articles.keys()) if (!expected.articles.has(id)) problem(`${what}：多了文章 ${id}`);
  };
  const withoutBlank = (s: MState): MState => {
    const out = cloneState(s);
    for (const id of [...out.articles.keys()]) if (isBlank(id)) out.articles.delete(id);
    return out;
  };

  const check = (): void => {
    diff(working, readVault(vault, false), '内存里的内容');
    const dirty = modelDirty();
    if (vault.isDirty !== dirty) problem(`isDirty 是 ${vault.isDirty}，应为 ${dirty}`);
    let dirtyCount = 0;
    for (const [id, a] of working.articles) {
      const s = saved.articles.get(id);
      const blank = isBlank(id);
      if (vault.isBlankDraft(id) !== blank) problem(`文章 ${id}：isBlankDraft 是 ${vault.isBlankDraft(id)}，应为 ${blank}`);
      const meta = vault.getMeta(id);
      const expectDirty = !blank && (!s || !sameArticle(a, s));
      if (meta.dirty !== expectDirty) problem(`文章 ${id}：dirty 是 ${meta.dirty}，应为 ${expectDirty}`);
      if (meta.isNew !== !s) problem(`文章 ${id}：isNew 是 ${meta.isNew}，应为 ${!s}`);
      if (meta.editedAt !== a.editedAt) problem(`文章 ${id}：修改时间是 ${meta.editedAt}，应为 ${a.editedAt}`);
      if (meta.noteCount !== (JSON.parse(a.notes) as Note[]).length) problem(`文章 ${id}：有 ${meta.noteCount} 条批注，应为 ${a.notes}`);
      if (meta.cites.join() !== citesOf(id, a)) problem(`文章 ${id}：引用了 [${meta.cites.join()}]，应为 [${citesOf(id, a)}]`);
      if (expectDirty) dirtyCount++;
    }
    for (const id of saved.articles.keys()) if (!working.articles.has(id)) dirtyCount++;
    if (vault.dirtyArticleCount !== dirtyCount) problem(`dirtyArticleCount 是 ${vault.dirtyArticleCount}，应为 ${dirtyCount}`);

    // 恢复日志：此刻崩溃，凭“上次保存的文件 + 日志”恢复出来的应该正好是现在的内容（空白草稿除外）。
    const journal = parseJournal(JSON.parse(JSON.stringify(vault.exportJournal(now))));
    const fresh = vaultOf(lastPayload);
    if (fresh.journalIsNoop(journal) !== !dirty) problem(`journalIsNoop 是 ${fresh.journalIsNoop(journal)}，但 isDirty 应为 ${dirty}`);
    // 日志旁边的图片文件（FileSession 照着 journal.assets 放的）
    const r = fresh.applyJournal(journal, now, new Set((journal.assets ?? []).map((a) => a.id)));
    if (r.skipped) problem(`恢复时跳过了 ${r.skipped} 篇`);
    diff(withoutBlank(working), readVault(fresh, false), '崩溃恢复');
    for (const [id, a] of withoutBlank(working).articles) {
      if (fresh.hasArticle(id) && fresh.getMeta(id).editedAt !== a.editedAt) problem(`崩溃恢复：文章 ${id} 的修改时间是 ${fresh.getMeta(id).editedAt}，应为 ${a.editedAt}`);
      if (fresh.hasArticle(id) && fresh.getMeta(id).cites.join() !== citesOf(id, a)) problem(`崩溃恢复：文章 ${id} 引用了 [${fresh.getMeta(id).cites.join()}]，应为 [${citesOf(id, a)}]`);
    }
    imagesThere(fresh, [...withoutBlank(working).articles.values()].map((a) => a.doc), '崩溃恢复');
    if (fresh.isDirty !== dirty) problem(`恢复之后 isDirty 是 ${fresh.isDirty}，应为 ${dirty}`);
  };

  const save = (interleave: number, fail: boolean): void => {
    const atPrepare = cloneState(working);
    const blankAtPrepare = new Set([...working.articles.keys()].filter(isBlank));
    const prepared = vault.prepareSave(tick(), 'test');
    const expectFile = cloneState(atPrepare);
    for (const id of blankAtPrepare) expectFile.articles.delete(id);
    // 写盘期间（异步）用户继续操作
    for (let i = 0; i < interleave; i++) step(false);
    if (fail) {
      trace.push('  保存失败（没有 commit）');
      return;
    }
    const bytes = payloadOf(prepared); // 内容是 prepareSave 那一刻拍下的：之后的操作不能混进来
    const historyOf = (id: string): string => JSON.stringify(vault.hasArticle(id) ? vault.getHistory(id).modified : null);
    const historyBefore = new Map([...expectFile.articles.keys()].map((id) => [id, historyOf(id)]));
    prepared.commit();
    trace.push('  commit');
    lastPayload = bytes;
    const before = saved;
    saved = expectFile;
    settleTimes();
    for (const [id, a] of expectFile.articles) {
      // 只写了批注（或者只改了类别、标签、星、日期）的文章，修改记录一条都不多
      const s = before.articles.get(id);
      const rewritten = !s || s.title !== a.title || s.doc !== a.doc;
      if (vault.hasArticle(id) && !rewritten && historyOf(id) !== historyBefore.get(id)) problem(`文章 ${id}：正文没变，修改记录却变了`);
    }
    for (const id of expectFile.articles.keys()) drafts.delete(id);
    diff(expectFile, readVault(vaultOf(bytes), false), '写进文件的内容');
    imagesThere(vaultOf(bytes), [...expectFile.articles.values()].map((a) => a.doc), '写进文件的内容');
    // touched：相对上一版有出入、并且（保存前或保存后）在文件里的文章。
    const expectTouched = new Set<string>();
    for (const [id, a] of expectFile.articles) {
      const s = before.articles.get(id);
      if (!s || !sameArticle(a, s)) expectTouched.add(id);
    }
    for (const id of before.articles.keys()) if (!expectFile.articles.has(id)) expectTouched.add(id);
    const got = [...prepared.touched].sort();
    if (JSON.stringify(got) !== JSON.stringify([...expectTouched].sort())) {
      problem(`touched 是 [${got.join(',')}]，应为 [${[...expectTouched].sort().join(',')}]`);
    }
  };

  const texts = ['', '', '甲', '乙丙', '  ', 'hello world'];
  const liveIds = (): string[] => [...working.articles.keys()];

  function step(allowSave: boolean): void {
    const r = rnd();
    const ids = liveIds();
    const id = ids.length ? pick(ids) : null;
    try {
      if (r < 0.14) {
        if (!working.cats.length) return;
        const cat = pick(working.cats)[0];
        const tags = working.tags.filter(() => rnd() < 0.2).map((t) => t[0]);
        const withText = rnd() < 0.2;
        const meta = vault.createArticle({ categoryId: cat, tagIds: tags, ...(withText ? { doc: doc(`初稿${n++}`), title: rnd() < 0.5 ? '题' : '' } : {}) }, tick());
        trace.push(`create ${meta.id}${withText ? '（带内容）' : ''}`);
        working.articles.set(meta.id, {
          title: withText ? meta.title : '',
          doc: JSON.stringify(withText ? vault.getDoc(meta.id) : doc()),
          notes: '[]',
          editedAt: meta.editedAt,
          cat,
          tags,
          stars: 0,
          inherent: meta.inherent,
          deletedAt: null,
        });
        if (!withText) drafts.add(meta.id);
      } else if (r < 0.4) {
        if (!id) return;
        const a = working.articles.get(id)!;
        const input: ArticleInput = {};
        if (rnd() < 0.35) {
          // 写一条批注、改一条、删一条，或者改回上次保存的样子
          const notes = JSON.parse(a.notes) as Note[];
          const k = rnd();
          if (k < 0.55 || !notes.length) {
            const quote = rnd() < 0.3 ? null : pick(['甲', '乙丙', '一段话']);
            const passage = quote === null ? null : { quote, before: '', after: '', at: rnd() < 0.2 ? null : 3 };
            notes.push({ id: `n${n++}`, text: pick(['想法', '第二行\n也有', 'again']), createdAt: now, editedAt: now, passage });
          } else if (k < 0.75) notes.splice(Math.floor(rnd() * notes.length), 1);
          else pick(notes).text += '，又想了想';
          input.notes = rnd() < 0.15 ? (JSON.parse(saved.articles.get(id)?.notes ?? '[]') as Note[]) : notes;
        }
        if (rnd() < 0.6) {
          const s = saved.articles.get(id);
          const text = pick(texts);
          input.doc = s && rnd() < 0.25 ? (JSON.parse(s.doc) as DocJson) : doc(text.trim() ? `${text}${rnd() < 0.5 ? n++ : ''}` : text);
          if (rnd() < 0.3) input.doc = doc(); // 清空
          else if (rnd() < 0.12) input.doc = citeOnly(pick(ids)); // 只放一处引用：字数是 0，但不是空白
          else if (rnd() < 0.25) input.doc = withImage(rnd() < 0.5 ? '' : text, addPicture(), rnd() < 0.5 ? '' : '题注'); // 放一张图片（可能只有它）
        }
        if (rnd() < 0.4) input.title = rnd() < 0.3 ? '' : `标题${rnd() < 0.5 ? n++ : ''}`;
        trace.push(`update ${id} ${JSON.stringify(input).slice(0, 80)}`);
        const rewrites = (input.doc !== undefined && JSON.stringify(input.doc) !== a.doc) || (input.title !== undefined && input.title !== a.title);
        vault.updateArticle(id, input, tick());
        if (input.doc) a.doc = JSON.stringify(input.doc);
        if (input.title !== undefined) a.title = input.title;
        if (input.notes) a.notes = JSON.stringify(input.notes);
        if (rewrites) a.editedAt = now;
        settleTimes();
        // 主进程见过它的内容、标题或批注了：从此是普通文章，再清空也不算空白草稿。
        if (a.title !== '' || !isEmptyDoc(a.doc) || a.notes !== '[]') drafts.delete(id);
      } else if (r < 0.5) {
        if (!id) return;
        const a = working.articles.get(id)!;
        const patch: ArticlePatch = {};
        const k = rnd();
        if (k < 0.25 && working.cats.length) patch.categoryId = pick(working.cats)[0];
        else if (k < 0.5) patch.stars = pick([0, 0, 1, 2, 3]);
        else if (k < 0.75) patch.tagIds = working.tags.filter(() => rnd() < 0.4).map((t) => t[0]);
        else patch.inherent = rnd() < 0.3 ? a.inherent : `2026-11-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}T08:00:00`;
        trace.push(`setMeta ${id} ${JSON.stringify(patch)}`);
        const before = JSON.stringify([a.cat, a.tags, a.stars, a.inherent]);
        vault.setMeta(id, patch);
        if (patch.categoryId !== undefined) a.cat = patch.categoryId;
        if (patch.tagIds !== undefined) a.tags = patch.tagIds;
        if (patch.stars !== undefined) a.stars = patch.stars;
        if (patch.inherent !== undefined) a.inherent = patch.inherent;
        // 标签只是换了顺序也算“动过”（vault.setMeta 的判断）
        if (before !== JSON.stringify([a.cat, a.tags, a.stars, a.inherent])) drafts.delete(id);
      } else if (r < 0.56) {
        if (!id) return;
        const a = working.articles.get(id)!;
        if (a.deletedAt !== null) return;
        trace.push(`trash ${id}`);
        const t = tick();
        vault.trash([id], t);
        a.deletedAt = t;
        drafts.delete(id);
      } else if (r < 0.6) {
        if (!id) return;
        const a = working.articles.get(id)!;
        if (a.deletedAt === null) return;
        trace.push(`restore ${id}`);
        vault.restore([id]);
        a.deletedAt = null;
      } else if (r < 0.64) {
        if (!id) return;
        trace.push(`purge ${id}`);
        vault.purge([id]);
        working.articles.delete(id);
        drafts.delete(id);
      } else if (r < 0.72) {
        if (!id) return;
        const targets = ids.filter(() => rnd() < 0.5);
        trace.push(`discardBlankDrafts [${targets.join(',')}]`);
        const expectRemoved = targets.filter(isBlank);
        const removed = vault.discardBlankDrafts(targets);
        if (JSON.stringify([...removed].sort()) !== JSON.stringify([...expectRemoved].sort())) {
          problem(`discardBlankDrafts 清掉了 [${removed.join(',')}]，应为 [${expectRemoved.join(',')}]`);
        }
        for (const x of removed) {
          working.articles.delete(x);
          drafts.delete(x);
        }
      } else if (r < 0.77) {
        const name = `类别${n++}`;
        trace.push(`addCategory ${name}`);
        const c = vault.addCategory(name, tick());
        working.cats.push([c.id, c.name]);
      } else if (r < 0.8) {
        if (working.cats.length < 2) return;
        const victim = pick(working.cats)[0];
        const target = pick(working.cats.filter((c) => c[0] !== victim))[0];
        trace.push(`deleteCategory ${victim} -> ${target}`);
        vault.deleteCategory(victim, target);
        working.cats = working.cats.filter((c) => c[0] !== victim);
        for (const a of working.articles.values()) if (a.cat === victim) a.cat = target;
      } else if (r < 0.82) {
        if (!working.cats.length) return;
        const c = pick(working.cats);
        const name = rnd() < 0.3 ? (saved.cats.find((x) => x[0] === c[0])?.[1] ?? c[1]) : `类别改${n++}`;
        if (working.cats.some((x) => x[0] !== c[0] && x[1] === name)) return;
        trace.push(`renameCategory ${c[0]} ${name}`);
        vault.renameCategory(c[0], name);
        c[1] = name;
      } else if (r < 0.86) {
        const name = `标签${n++}`;
        trace.push(`addTag ${name}`);
        const t = vault.addTag(name, tick());
        working.tags.push([t.id, t.name]);
      } else if (r < 0.89) {
        if (!working.tags.length) return;
        const victim = pick(working.tags)[0];
        trace.push(`deleteTag ${victim}`);
        vault.deleteTag(victim);
        working.tags = working.tags.filter((t) => t[0] !== victim);
        for (const a of working.articles.values()) a.tags = a.tags.filter((t) => t !== victim);
      } else if (r < 0.9) {
        if (working.tags.length < 2) return;
        const order = [...working.tags].sort(() => rnd() - 0.5);
        trace.push('reorderTags');
        vault.reorderTags(order.map((t) => t[0]));
        working.tags = order;
      } else if (r < 0.93) {
        trace.push('revert');
        vault.revert();
        working = cloneState(saved);
        drafts.clear();
      } else if (allowSave) {
        const interleave = rnd() < 0.5 ? 0 : 1 + Math.floor(rnd() * 3);
        const fail = rnd() < 0.15;
        trace.push(`save（写盘期间插入 ${interleave} 步${fail ? '，最后失败' : ''}）`);
        save(interleave, fail);
      }
    } catch (err) {
      problem(`操作抛出了异常：${String((err as Error)?.message)}`);
    }
  }

  // 初始：一个类别，保存一次
  working.cats.push(((c) => [c.id, c.name] as [string, string])(vault.addCategory('日记', tick())));
  {
    const prepared = vault.prepareSave(tick(), 'test');
    lastPayload = payloadOf(prepared);
    prepared.commit();
    saved = cloneState(working);
  }
  check();
  for (let i = 0; i < steps && problems.length === 0; i++) {
    step(true);
    check();
  }
  if (problems.length && process.env.VAULT_ONLY) console.log(trace.join('\n'));
  return problems.map((p) => `[种子 ${seed}] ${p}`);
}

const SEEDS = Number(process.env.VAULT_SEEDS ?? 150);
const START = Number(process.env.VAULT_START ?? 1);
const STEPS = Number(process.env.VAULT_STEPS ?? 120);
const ONLY = process.env.VAULT_ONLY ? Number(process.env.VAULT_ONLY) : null;

it(`Vault 模型测试：${ONLY ? `种子 ${ONLY}` : `种子 ${START}–${START + SEEDS - 1}`}，每个 ${STEPS} 步`, () => {
  const failures: string[] = [];
  for (let seed = ONLY ?? START; seed < (ONLY ? ONLY + 1 : START + SEEDS) && failures.length < 12; seed++) {
    failures.push(...run(seed, STEPS).slice(0, 3));
  }
  expect(failures).toEqual([]);
}, 3_600_000);
