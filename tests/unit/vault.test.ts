import { describe, expect, it } from 'vitest';
import { decodePayload, encodePayload, packJson, unpackJson } from '../../src/main/storage/codec';
import { DAY_MS, HOUR_MS, thinVersions } from '../../src/main/storage/retention';
import { parseJournal, Vault } from '../../src/main/vault';
import { JournalPadError } from '../../src/shared/errors';
import { DEFAULT_ALIGN, docToText, EMPTY_DOC } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { doc } from './helpers';

const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

function codeOf(fn: () => unknown): string {
  try {
    fn();
  } catch (err) {
    if (err instanceof JournalPadError) return err.code;
    throw err;
  }
  return 'NO_ERROR';
}

/** 模拟“保存到磁盘再重新打开”。 */
function saveAndReload(v: Vault, now: number): Vault {
  const prepared = v.prepareSave(now, 'test');
  const payload = Buffer.concat(prepared.parts);
  prepared.commit();
  return Vault.fromPayload(payload);
}

function save(v: Vault, now: number): Buffer {
  const prepared = v.prepareSave(now, 'test');
  const payload = Buffer.concat(prepared.parts);
  prepared.commit();
  return payload;
}

function seeded(): { v: Vault; diary: string; essay: string; school: string; work: string } {
  const v = Vault.createEmpty(T0);
  const diary = v.addCategory('日记', T0).id;
  const essay = v.addCategory('随感', T0).id;
  const school = v.addTag('学校', T0).id;
  const work = v.addTag('工作', T0).id;
  return { v, diary, essay, school, work };
}

describe('Vault：类别与标签', () => {
  it('新文件没有任何类别和标签', () => {
    const v = Vault.createEmpty(T0);
    expect(v.categories).toEqual([]);
    expect(v.tags).toEqual([]);
    expect(v.articleCount).toBe(0);
    expect(v.isDirty).toBe(false);
  });

  it('每篇文章必须有且只有一个存在的类别', () => {
    const { v, diary } = seeded();
    expect(codeOf(() => v.createArticle({ categoryId: 'nope' }, T0))).toBe('INVALID');
    expect(codeOf(() => v.createArticle({ categoryId: undefined as unknown as string }, T0))).toBe('INVALID');
    const a = v.createArticle({ categoryId: diary }, T0);
    expect(a.categoryId).toBe(diary);
    expect(codeOf(() => v.setMeta(a.id, { categoryId: 'nope' }))).toBe('INVALID');
  });

  it('名称去重（不区分大小写、全半角）、不能为空', () => {
    const { v } = seeded();
    expect(codeOf(() => v.addCategory('日记', T0))).toBe('INVALID');
    expect(codeOf(() => v.addCategory('  ', T0))).toBe('INVALID');
    v.addTag('Travel', T0);
    expect(codeOf(() => v.addTag('travel', T0))).toBe('INVALID');
    expect(codeOf(() => v.addTag('ＴＲＡＶＥＬ', T0))).toBe('INVALID');
    // 类别和标签的名字空间是分开的
    expect(v.addTag('日记', T0).name).toBe('日记');
    expect(v.addCategory('  事件  ', T0).name).toBe('事件');
  });

  it('删除有文章的类别必须指定去向', () => {
    const { v, diary, essay } = seeded();
    const a = v.createArticle({ categoryId: diary }, T0);
    const b = v.createArticle({ categoryId: diary }, T0);
    v.trash([b.id], T0);
    expect(codeOf(() => v.deleteCategory(diary))).toBe('INVALID');
    expect(codeOf(() => v.deleteCategory(diary, diary))).toBe('INVALID');
    const moved = v.deleteCategory(diary, essay);
    expect(moved.map((m) => m.id).sort()).toEqual([a.id, b.id].sort());
    expect(v.getMeta(a.id).categoryId).toBe(essay);
    expect(v.getMeta(b.id).categoryId).toBe(essay);
    expect(v.categories.map((c) => c.id)).toEqual([essay]);
    // 空类别可以直接删
    const empty = v.addCategory('报告', T0).id;
    expect(v.deleteCategory(empty)).toEqual([]);
  });

  it('删除标签会把它从所有文章上摘掉', () => {
    const { v, diary, school, work } = seeded();
    const a = v.createArticle({ categoryId: diary, tagIds: [school, work] }, T0);
    const b = v.createArticle({ categoryId: diary, tagIds: [work] }, T0);
    const changed = v.deleteTag(work);
    expect(changed.length).toBe(2);
    expect(v.getMeta(a.id).tagIds).toEqual([school]);
    expect(v.getMeta(b.id).tagIds).toEqual([]);
    expect(codeOf(() => v.setMeta(a.id, { tagIds: [work] }))).toBe('INVALID');
  });

  it('重命名与排序', () => {
    const { v, diary, essay } = seeded();
    v.renameCategory(diary, '日志');
    expect(v.categories.find((c) => c.id === diary)?.name).toBe('日志');
    expect(codeOf(() => v.renameCategory(essay, '日志'))).toBe('INVALID');
    v.reorderCategories([essay, diary]);
    expect(v.categories.map((c) => c.id)).toEqual([essay, diary]);
    expect(codeOf(() => v.reorderCategories([essay]))).toBe('INVALID');
    expect(codeOf(() => v.reorderCategories([essay, essay]))).toBe('INVALID');
  });
});

describe('Vault：文章与时间', () => {
  it('固有时间默认等于创建时间，可独立修改，且不影响创建/修改时间', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary }, T0);
    const local = new Date(T0);
    expect(a.inherent.slice(0, 4)).toBe(String(local.getFullYear()));
    expect(a.createdAt).toBe(T0);
    expect(a.editedAt).toBe(T0);

    const m = v.setMeta(a.id, { inherent: '2026-12-05T08:00:00' });
    expect(m.inherent).toBe('2026-12-05T08:00:00');
    expect(m.createdAt).toBe(T0);
    expect(m.editedAt).toBe(T0);
    expect(codeOf(() => v.setMeta(a.id, { inherent: '2026-02-30T00:00:00' }))).toBe('INVALID');
    expect(codeOf(() => v.setMeta(a.id, { inherent: 'yesterday' }))).toBe('INVALID');
  });

  it('修改正文或标题会刷新修改时间；修改类别/标签不会', () => {
    const { v, diary, essay, school } = seeded();
    const a = v.createArticle({ categoryId: diary }, T0);
    const m1 = v.updateArticle(a.id, { doc: doc('今天天气很好。') }, T0 + 1000);
    expect(m1.editedAt).toBe(T0 + 1000);
    expect(m1.words).toBe(7);
    expect(m1.excerpt).toBe('今天天气很好。');
    const m2 = v.updateArticle(a.id, { title: '晴天' }, T0 + 2000);
    expect(m2.editedAt).toBe(T0 + 2000);
    const m3 = v.setMeta(a.id, { categoryId: essay, tagIds: [school] });
    expect(m3.editedAt).toBe(T0 + 2000);
    // 内容没变的“更新”不算修改
    const m4 = v.updateArticle(a.id, { title: '晴天', doc: doc('今天天气很好。') }, T0 + 9000);
    expect(m4.editedAt).toBe(T0 + 2000);
  });

  it('回收站：移入、还原、永久删除', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: 'A' }, T0);
    save(v, T0);
    expect(v.trash([a.id], T0 + 5)[0]?.deletedAt).toBe(T0 + 5);
    expect(v.isDirty).toBe(true);
    expect(v.restore([a.id])[0]?.deletedAt).toBeNull();
    expect(v.isDirty).toBe(false);
    v.trash([a.id], T0 + 6);
    expect(v.purge([a.id])).toEqual([a.id]);
    expect(v.hasArticle(a.id)).toBe(false);
    expect(v.isDirty).toBe(true);
    const reloaded = saveAndReload(v, T0 + 10);
    expect(reloaded.articleCount).toBe(0);
  });

  it('界面上的“永久删除 / 清空回收站”只删此刻确实在回收站里的：名单里混进了已经还原的、从没删过的、不存在的，都不动', () => {
    const v = Vault.createEmpty(T0);
    const diary = v.addCategory('日记', T0).id;
    const gone = v.createArticle({ categoryId: diary, title: '不要了的' }, T0);
    const restored = v.createArticle({ categoryId: diary, title: '删错了又还原的' }, T0);
    const normal = v.createArticle({ categoryId: diary, title: '从没删过的' }, T0);
    save(v, T0);
    v.trash([gone.id, restored.id], T0 + 1);
    v.restore([restored.id]);
    expect(v.purgeTrashed([gone.id, restored.id, normal.id, '不存在的'])).toEqual([gone.id]);
    expect(v.hasArticle(gone.id)).toBe(false);
    expect(v.getMeta(restored.id).deletedAt).toBeNull();
    expect(v.hasArticle(normal.id)).toBe(true);
    expect(v.purgeTrashed([restored.id, normal.id])).toEqual([]);
  });
});

describe('Vault：未保存改动的跟踪', () => {
  it('改了再改回去，就不算有改动', () => {
    const { v, diary, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '标题', doc: doc('原文') }, T0);
    save(v, T0);
    expect(v.isDirty).toBe(false);

    v.updateArticle(a.id, { doc: doc('原文，加了一句') }, T0 + 1);
    expect(v.isDirty).toBe(true);
    expect(v.getMeta(a.id).dirty).toBe(true);
    v.updateArticle(a.id, { doc: doc('原文') }, T0 + 2);
    expect(v.isDirty).toBe(false);
    expect(v.getMeta(a.id).dirty).toBe(false);
    expect(v.getMeta(a.id).editedAt).toBe(T0);

    v.updateArticle(a.id, { title: '新标题' }, T0 + 3);
    v.setMeta(a.id, { tagIds: [school] });
    expect(v.isDirty).toBe(true);
    v.updateArticle(a.id, { title: '标题' }, T0 + 4);
    expect(v.isDirty).toBe(true);
    v.setMeta(a.id, { tagIds: [] });
    expect(v.isDirty).toBe(false);

    v.renameCategory(diary, '日志');
    expect(v.isDirty).toBe(true);
    v.renameCategory(diary, '日记');
    expect(v.isDirty).toBe(false);
  });

  it('新建但从未保存的文章，删掉之后不留痕迹', () => {
    const { v, diary } = seeded();
    save(v, T0);
    const a = v.createArticle({ categoryId: diary, title: '写了个标题' }, T0 + 1);
    expect(v.getMeta(a.id).isNew).toBe(true);
    expect(v.isDirty).toBe(true);
    v.purge([a.id]);
    expect(v.isDirty).toBe(false);
  });

  it('revert：丢弃全部未保存的改动', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '保留', doc: doc('已保存的内容') }, T0);
    save(v, T0);
    v.updateArticle(a.id, { doc: doc('乱改一通') }, T0 + 1);
    const b = v.createArticle({ categoryId: diary, title: '新的' }, T0 + 2);
    v.addTag('临时', T0 + 3);
    v.purge([a.id]);
    v.revert();
    expect(v.isDirty).toBe(false);
    expect(v.hasArticle(b.id)).toBe(false);
    expect(docToText(v.getDoc(a.id))).toBe('已保存的内容');
    expect(v.tags.map((t) => t.name)).toEqual(['学校', '工作']);
  });

  it('保存失败（没有 commit）时，状态原封不动', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, doc: doc('重要内容') }, T0);
    v.prepareSave(T0 + 1, 'test'); // 假装写盘失败：不调用 commit
    expect(v.isDirty).toBe(true);
    expect(v.saveCount).toBe(0);
    expect(v.getMeta(a.id).isNew).toBe(true);
    expect(v.getHistory(a.id).modified).toEqual([]);
    // 之后再保存仍然正确
    const reloaded = saveAndReload(v, T0 + 2);
    expect(docToText(reloaded.getDoc(a.id))).toBe('重要内容');
    expect(reloaded.saveCount).toBe(1);
  });

  it('保存期间发生的修改不会丢，保存后仍标记为未保存', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, doc: doc('第一版') }, T0);
    const b = v.createArticle({ categoryId: diary, doc: doc('乙') }, T0);
    const prepared = v.prepareSave(T0 + 10, 'test');
    // 写盘是异步的，这期间用户继续打字、新建、删除：
    v.updateArticle(a.id, { doc: doc('第一版，又加了一句') }, T0 + 11);
    const c = v.createArticle({ categoryId: diary, doc: doc('丙') }, T0 + 12);
    v.purge([b.id]);
    const onDisk = Vault.fromPayload(Buffer.concat(prepared.parts));
    prepared.commit();

    expect(docToText(onDisk.getDoc(a.id))).toBe('第一版');
    expect(onDisk.hasArticle(b.id)).toBe(true);
    expect(onDisk.hasArticle(c.id)).toBe(false);

    expect(v.isDirty).toBe(true);
    expect(v.getMeta(a.id).dirty).toBe(true);
    expect(v.getMeta(a.id).isNew).toBe(false);
    expect(v.getMeta(c.id).isNew).toBe(true);
    expect(docToText(v.getDoc(a.id))).toBe('第一版，又加了一句');

    const again = saveAndReload(v, T0 + 20);
    expect(docToText(again.getDoc(a.id))).toBe('第一版，又加了一句');
    expect(again.hasArticle(b.id)).toBe(false);
    expect(again.hasArticle(c.id)).toBe(true);
    expect(again.getHistory(a.id).versions.length).toBe(1);
  });
});

describe('Vault：空白草稿（新建之后什么都没写、什么都没改）', () => {
  it('不算改动：不提示保存、不进恢复日志、不写进文件', () => {
    const { v, diary } = seeded();
    const kept = v.createArticle({ categoryId: diary, title: '已有的文章', doc: doc('正文') }, T0);
    save(v, T0);

    const a = v.createArticle({ categoryId: diary }, T0 + 1);
    expect(v.isBlankDraft(a.id)).toBe(true);
    expect(v.isDirty).toBe(false);
    expect(v.dirtyArticleCount).toBe(0);
    expect(v.getMeta(a.id)).toMatchObject({ isNew: true, dirty: false });
    expect(v.exportJournal(T0 + 2).articles).toEqual([]);

    // 这时保存（因为别的改动）：草稿留在内存里，文件里没有它
    v.updateArticle(kept.id, { doc: doc('正文改了') }, T0 + 3);
    const prepared = v.prepareSave(T0 + 4, 'test');
    expect(prepared.touched).toEqual([kept.id]);
    const payload = Buffer.concat(prepared.parts);
    prepared.commit();
    expect(Vault.fromPayload(payload).articleCount).toBe(1);
    expect(v.hasArticle(a.id)).toBe(true);
    expect(v.isBlankDraft(a.id)).toBe(true);
    expect(v.getMeta(a.id).isNew).toBe(true);
    expect(v.isDirty).toBe(false);
  });

  it('一写字就是普通的新文章；之后把字全删掉，它也仍然是一篇普通的（空的）文章', () => {
    const { v, diary } = seeded();
    save(v, T0);
    const a = v.createArticle({ categoryId: diary }, T0 + 1);

    v.updateArticle(a.id, { doc: doc('写了一句') }, T0 + 2);
    expect(v.isBlankDraft(a.id)).toBe(false);
    expect(v.isDirty).toBe(true);
    expect(v.getMeta(a.id).dirty).toBe(true);
    expect(v.exportJournal(T0 + 3).articles.map((x) => x.id)).toEqual([a.id]);
    expect(v.discardBlankDrafts([a.id])).toEqual([]);

    // 清空了：它的撤销历史里还留着那句话，不能当成草稿悄悄清掉；一篇空的新文章也是“未保存的修改”
    v.updateArticle(a.id, { doc: doc('') }, T0 + 4);
    expect(v.isBlankDraft(a.id)).toBe(false);
    expect(v.discardBlankDrafts([a.id])).toEqual([]);
    expect(v.isDirty).toBe(true);
    expect(v.exportJournal(T0 + 5).articles.map((x) => x.id)).toEqual([a.id]);

    // 只起过标题的也一样
    const b = v.createArticle({ categoryId: diary }, T0 + 5);
    v.updateArticle(b.id, { title: '起了个标题' }, T0 + 5);
    v.updateArticle(b.id, { title: '' }, T0 + 5);
    expect(v.isBlankDraft(b.id)).toBe(false);
    v.purge([b.id]);

    v.updateArticle(a.id, { title: '只有标题' }, T0 + 5);
    expect(v.isBlankDraft(a.id)).toBe(false);
    expect(v.isDirty).toBe(true);
    // 有内容的新文章照常保存；保存之后它就是一篇普通文章，清空也不会被当成草稿
    const reloaded = saveAndReload(v, T0 + 6);
    expect(reloaded.getMeta(a.id).title).toBe('只有标题');
    v.updateArticle(a.id, { title: '' }, T0 + 7);
    expect(v.isBlankDraft(a.id)).toBe(false);
    expect(v.discardBlankDrafts([a.id])).toEqual([]);
    expect(v.isDirty).toBe(true);
  });

  it('只放了一处引用的新文章不是空白草稿：引用不计字数，但它是内容', () => {
    const { v, diary } = seeded();
    const target = v.createArticle({ categoryId: diary, title: '被引的文章', doc: doc('正文') }, T0);
    save(v, T0);
    const citing: DocJson = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { textAlign: DEFAULT_ALIGN },
          content: [{ type: 'citation', attrs: { target: target.id, quote: '正文', before: '', after: '', show: 'both', paren: false } }],
        },
      ],
    };

    const a = v.createArticle({ categoryId: diary }, T0 + 1);
    expect(v.isBlankDraft(a.id)).toBe(true);
    v.updateArticle(a.id, { doc: citing }, T0 + 2);
    expect(v.getMeta(a.id)).toMatchObject({ words: 0, chars: 0, dirty: true });
    expect(v.isBlankDraft(a.id)).toBe(false);
    expect(v.discardBlankDrafts([a.id])).toEqual([]);
    expect(v.isDirty).toBe(true);
    expect(v.exportJournal(T0 + 3).articles.map((x) => x.id)).toEqual([a.id]);

    // 一建出来就带着引用的也一样
    const b = v.createArticle({ categoryId: diary, doc: citing }, T0 + 3);
    expect(v.isBlankDraft(b.id)).toBe(false);
    expect(v.discardBlankDrafts([b.id])).toEqual([]);

    // 存盘、读回来：引用原样都在（被引的那段话、显示方式）
    const reloaded = saveAndReload(v, T0 + 4);
    expect(reloaded.getDoc(a.id)).toEqual(citing);
    expect(reloaded.getDoc(b.id)).toEqual(citing);
  });

  it('只清得掉真正的空白草稿：改过日期、标签或类别的，进过回收站的，都要留着', () => {
    const { v, diary, essay, school } = seeded();
    save(v, T0);
    const blank = v.createArticle({ categoryId: diary }, T0 + 1);
    const dated = v.createArticle({ categoryId: diary }, T0 + 1);
    const tagged = v.createArticle({ categoryId: diary }, T0 + 1);
    const moved = v.createArticle({ categoryId: diary }, T0 + 1);
    const trashed = v.createArticle({ categoryId: diary }, T0 + 1);
    v.setMeta(dated.id, { inherent: '2026-12-01T08:00:00' }); // “这篇写的是 12 月 1 日”，字还没来得及写
    v.setMeta(tagged.id, { tagIds: [school] });
    v.setMeta(moved.id, { categoryId: essay });
    v.trash([trashed.id], T0 + 2);
    v.restore([trashed.id]);

    for (const a of [dated, tagged, moved, trashed]) {
      expect(v.isBlankDraft(a.id)).toBe(false);
      expect(v.getMeta(a.id).dirty).toBe(true);
    }
    expect(v.isDirty).toBe(true);
    const all = [blank, dated, tagged, moved, trashed].map((a) => a.id);
    expect(v.discardBlankDrafts([...all, 'no-such-id'])).toEqual([blank.id]);
    expect(v.articleCount).toBe(4);
    // 它们会被保存下来
    expect(saveAndReload(v, T0 + 3).articleCount).toBe(4);
  });

  it('带着标签筛选新建的草稿（一出生就有标签）仍然是空白草稿', () => {
    const { v, diary, school } = seeded();
    save(v, T0);
    const a = v.createArticle({ categoryId: diary, tagIds: [school] }, T0 + 1);
    expect(v.isBlankDraft(a.id)).toBe(true);
    expect(v.isDirty).toBe(false);
    expect(v.discardBlankDrafts([a.id])).toEqual([a.id]);
    expect(v.isDirty).toBe(false);
  });

  it('准备保存之后、落盘之前才写的字不会丢：草稿这时变成了有改动的新文章', () => {
    const { v, diary } = seeded();
    const kept = v.createArticle({ categoryId: diary, title: '已有的文章' }, T0);
    save(v, T0);
    const a = v.createArticle({ categoryId: diary }, T0 + 1);
    v.updateArticle(kept.id, { title: '改了标题' }, T0 + 2);

    const prepared = v.prepareSave(T0 + 3, 'test'); // 这一刻草稿还是空的，没有进文件
    v.updateArticle(a.id, { doc: doc('写盘期间敲的字') }, T0 + 4);
    prepared.commit();

    expect(v.isDirty).toBe(true);
    expect(v.getMeta(a.id)).toMatchObject({ isNew: true, dirty: true });
    expect(v.dirtyArticleIds()).toEqual([a.id]);
    expect(docToText(saveAndReload(v, T0 + 5).getDoc(a.id))).toBe('写盘期间敲的字');
  });

  it('revert 之后草稿不复存在；之后新建的文章不受影响', () => {
    const { v, diary } = seeded();
    save(v, T0);
    const a = v.createArticle({ categoryId: diary }, T0 + 1);
    v.revert();
    expect(v.hasArticle(a.id)).toBe(false);
    expect(v.discardBlankDrafts([a.id])).toEqual([]);
    const b = v.createArticle({ categoryId: diary }, T0 + 2);
    expect(v.isBlankDraft(b.id)).toBe(true);
  });
});

describe('Vault：保存、历史版本、修改记录', () => {
  it('保存涉及哪些文章（touched）：新建的、改过的、永久删除的；没动过的和空白草稿不在内', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲' }, T0);
    const b = v.createArticle({ categoryId: diary, title: '乙' }, T0);
    const c = v.createArticle({ categoryId: diary, title: '丙' }, T0);
    expect(v.prepareSave(T0, 'test').touched.sort()).toEqual([a.id, b.id, c.id].sort());
    save(v, T0);

    v.updateArticle(a.id, { title: '甲（改）' }, T0 + 1);
    v.purge([b.id]);
    const fresh = v.createArticle({ categoryId: diary, title: '丁' }, T0 + 2);
    v.createArticle({ categoryId: diary }, T0 + 3); // 空白草稿
    const prepared = v.prepareSave(T0 + 4, 'test');
    expect(prepared.touched.sort()).toEqual([a.id, b.id, fresh.id].sort());
    prepared.commit();
    expect(v.prepareSave(T0 + 5, 'test').touched).toEqual([]);
  });

  it('保存后重新打开，一切原样', () => {
    const { v, diary, essay, school, work } = seeded();
    const a = v.createArticle(
      { categoryId: diary, title: '第一篇', doc: doc('你好，世界。', 'Second paragraph.'), tagIds: [school, work] },
      T0,
    );
    const b = v.createArticle({ categoryId: essay, title: '', inherent: '2020-01-02T03:04:05' }, T0 + 1);
    v.trash([b.id], T0 + 2);
    const r = saveAndReload(v, T0 + 100);

    expect(r.fileId).toBe(v.fileId);
    expect(r.saveCount).toBe(1);
    expect(r.savedAt).toBe(T0 + 100);
    expect(r.isDirty).toBe(false);
    expect(r.categories).toEqual(v.categories);
    expect(r.tags).toEqual(v.tags);
    expect(r.listMetas()).toEqual(v.listMetas());
    expect(r.getDoc(a.id)).toEqual(doc('你好，世界。', 'Second paragraph.'));
    expect(r.getMeta(b.id).deletedAt).toBe(T0 + 2);
    expect(r.getMeta(b.id).inherent).toBe('2020-01-02T03:04:05');
  });

  it('每次保存：内容变了才记一次修改、留一个旧版本', () => {
    const { v, diary, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '日记', doc: doc('v1') }, T0);
    save(v, T0 + 10);
    expect(v.getHistory(a.id)).toEqual({ createdAt: T0, modified: [T0], versions: [], savedWords: 1 });

    // 只改标签 → 不算修改
    v.setMeta(a.id, { tagIds: [school] });
    save(v, T0 + 20);
    expect(v.getHistory(a.id).modified).toEqual([T0]);
    expect(v.getHistory(a.id).versions).toEqual([]);

    v.updateArticle(a.id, { doc: doc('v2') }, T0 + 30);
    save(v, T0 + 40);
    v.updateArticle(a.id, { title: '日记（改）' }, T0 + 50);
    save(v, T0 + 60);
    v.updateArticle(a.id, { doc: doc('v3') }, T0 + 70);
    v.updateArticle(a.id, { doc: doc('v4') }, T0 + 80);
    const r = saveAndReload(v, T0 + 90);

    for (const x of [v, r]) {
      const h = x.getHistory(a.id);
      expect(h.modified).toEqual([T0, T0 + 30, T0 + 50, T0 + 80]);
      expect(h.versions.map((ver) => ver.t)).toEqual([T0, T0 + 30, T0 + 50]);
      expect(h.versions.map((ver) => ver.title)).toEqual(['日记', '日记', '日记（改）']);
      expect(docToText(x.getVersionDoc(a.id, T0).doc)).toBe('v1');
      expect(docToText(x.getVersionDoc(a.id, T0 + 30).doc)).toBe('v2');
      expect(docToText(x.getVersionDoc(a.id, T0 + 50).doc)).toBe('v2');
      expect(docToText(x.getDoc(a.id))).toBe('v4');
      expect(x.getMeta(a.id).versionCount).toBe(3);
      expect(x.getMeta(a.id).modifiedCount).toBe(4);
    }
    expect(codeOf(() => r.getVersionDoc(a.id, 12345))).toBe('NOT_FOUND');
  });

  it('内容相同的版本在文件里只存一份', () => {
    const { v, diary } = seeded();
    const body = doc('很长的正文。'.repeat(500));
    const a = v.createArticle({ categoryId: diary, title: 't1', doc: body }, T0);
    const p1 = save(v, T0 + 1);
    v.updateArticle(a.id, { title: 't2' }, T0 + 2);
    v.updateArticle(a.id, { doc: doc('改一下') }, T0 + 3);
    v.updateArticle(a.id, { doc: body }, T0 + 4); // 正文改回原样，只有标题变了
    const p2 = save(v, T0 + 5);
    const { index } = decodePayload(p2);
    const entry = index.articles[0]!;
    expect(entry.versions.length).toBe(1);
    expect(entry.versions[0]!.blob).toEqual(entry.blob);
    expect(p2.length).toBeLessThan(p1.length + 200);
  });

  it('索引是独立可校验的：引用越界、类别缺失都会被拒绝', () => {
    const { v, diary } = seeded();
    v.createArticle({ categoryId: diary, doc: doc('x'.repeat(1000)) }, T0);
    const payload = save(v, T0);
    const { index } = decodePayload(payload);
    expect(index.articles.length).toBe(1);

    const head = payload.subarray(0, 16);
    const len = payload.readUInt32BE(8);
    const rest = payload.subarray(16 + len);
    const rebuild = (mutate: (idx: Record<string, unknown>) => void): Buffer => {
      const idx = JSON.parse(payload.toString('utf8', 16, 16 + len)) as Record<string, unknown>;
      mutate(idx);
      const body = Buffer.from(JSON.stringify(idx));
      const h = Buffer.from(head);
      h.writeUInt32BE(body.length, 8);
      return Buffer.concat([h, body, rest]);
    };
    expect(codeOf(() => Vault.fromPayload(rebuild(() => undefined)))).toBe('NO_ERROR');
    expect(
      codeOf(() =>
        Vault.fromPayload(
          rebuild((idx) => {
            (idx.articles as { blob: number[] }[])[0]!.blob = [0, 10_000_000, 1];
          }),
        ),
      ),
    ).toBe('CORRUPT');
    expect(
      codeOf(() =>
        Vault.fromPayload(
          rebuild((idx) => {
            idx.categories = [];
          }),
        ),
      ),
    ).toBe('CORRUPT');
    expect(codeOf(() => Vault.fromPayload(Buffer.from('garbage garbage garbage')))).toBe('CORRUPT');
    const newer = Buffer.from(payload);
    newer.writeUInt32BE(2, 4);
    expect(codeOf(() => Vault.fromPayload(newer))).toBe('TOO_NEW');
    // 不认识的内容编码
    expect(
      codeOf(() =>
        Vault.fromPayload(
          rebuild((idx) => {
            (idx.articles as { blob: number[] }[])[0]!.blob[2] = 7;
          }),
        ),
      ),
    ).toBe('CORRUPT');
  });

  it('某篇文章的内容块坏了：读它时明确报错，而不是悄悄变成一篇可以编辑的空文章', () => {
    const { v, diary } = seeded();
    const good = v.createArticle({ categoryId: diary, title: '完好', doc: doc('这一篇没问题') }, T0);
    const bad = v.createArticle({ categoryId: diary, title: '损坏', doc: doc('要找的词'.repeat(200)) }, T0);
    const payload = save(v, T0);
    const { index } = decodePayload(payload);
    const ref = index.articles.find((x) => x.id === bad.id)!.blob;
    expect(ref[2]).toBe(1); // 压缩存放
    const areaStart = 16 + payload.readUInt32BE(8); // 内容块区紧跟在索引后面
    const damaged = Buffer.from(payload);
    damaged.fill(0xff, areaStart + ref[0], areaStart + ref[0] + 8);

    const broken = Vault.fromPayload(damaged); // 索引没问题，文件照常打开
    expect(broken.articleCount).toBe(2);
    expect(docToText(broken.getDoc(good.id))).toBe('这一篇没问题');
    expect(codeOf(() => broken.getDoc(bad.id))).toBe('CORRUPT');
    // 元数据还在，可以改类别、移到回收站
    expect(broken.getMeta(bad.id).title).toBe('损坏');
    expect(broken.trash([bad.id], T0 + 1).length).toBe(1);
  });

  it('内存里万一出现悬空引用，保存时自动修好，而不是拒绝保存', () => {
    const { v, diary, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('正文'), tagIds: [school] }, T0);
    const b = v.createArticle({ categoryId: diary, title: '乙', doc: doc('另一篇') }, T0);
    save(v, T0 + 1);
    v.trash([b.id], T0 + 2);
    // 绕过所有校验，直接把类别表和标签表弄坏（模拟一个还没被发现的程序错误）。
    const inner = (v as unknown as { w: { categories: unknown[]; tags: unknown[] } }).w;
    inner.categories = [];
    inner.tags = [];
    expect(v.repairCount).toBe(0);

    const reopened = saveAndReload(v, T0 + 3);
    expect(v.repairCount).toBe(1);
    expect(reopened.categories.map((c) => c.name)).toEqual(['恢复的文章']);
    const rescue = reopened.categories[0]!.id;
    // 回收站里的文章同样被接住
    for (const id of [a.id, b.id]) expect(reopened.getMeta(id).categoryId).toBe(rescue);
    expect(reopened.getMeta(a.id).tagIds).toEqual([]);
    expect(docToText(reopened.getDoc(a.id))).toBe('正文');
    expect(docToText(reopened.getDoc(b.id))).toBe('另一篇');
    // 内存状态与写出去的文件一致，不再算“有未保存的改动”
    expect(v.isDirty).toBe(false);
    expect(v.getMeta(a.id).categoryId).toBe(rescue);
    // 状态正常时保存不会触发修复
    v.updateArticle(a.id, { doc: doc('再改一次') }, T0 + 4);
    save(v, T0 + 5);
    expect(v.repairCount).toBe(1);
  });

  it('上万篇文章的规模：保存、重开都在合理时间内', () => {
    const { v, diary, essay, school, work } = seeded();
    const body = '今天是个好日子，心想的事儿都能成。Today was a good day. '.repeat(12);
    const N = 10_000;
    for (let i = 0; i < N; i++) {
      v.createArticle(
        {
          categoryId: i % 3 ? diary : essay,
          title: `第 ${i} 篇`,
          doc: doc(`${i} ${body}`, '第二段。'),
          tagIds: i % 2 ? [school] : [work],
        },
        T0 + i,
      );
    }
    const t1 = performance.now();
    const prepared = v.prepareSave(T0 + N, 'test');
    const payload = Buffer.concat(prepared.parts);
    prepared.commit();
    const t2 = performance.now();
    const r = Vault.fromPayload(payload);
    const t3 = performance.now();
    expect(r.articleCount).toBe(N);
    expect(r.listMetas().length).toBe(N);
    // 只改一篇再保存：未改动的文章不需要重新压缩，应当很快。
    const first = r.listMetas()[0]!;
    r.updateArticle(first.id, { doc: doc('改了一篇') }, T0 + N + 1);
    const t4 = performance.now();
    const p2 = r.prepareSave(T0 + N + 2, 'test');
    p2.commit();
    const t5 = performance.now();
    console.log(
      `10000 篇：首次保存 ${(t2 - t1).toFixed(0)}ms，重开 ${(t3 - t2).toFixed(0)}ms，` +
        `增量保存 ${(t5 - t4).toFixed(0)}ms，payload ${(payload.length / 1e6).toFixed(1)}MB`,
    );
    expect(t5 - t4).toBeLessThan(2000);
    expect(t3 - t2).toBeLessThan(3000);
  });
});

describe('历史版本的保留策略', () => {
  const now = new Date(2026, 11, 8, 12, 30, 0).getTime();
  const v = (t: number): { t: number } => ({ t });

  it('24 小时内全部保留', () => {
    const list = [v(now - 23 * HOUR_MS), v(now - 3000), v(now - 2000), v(now - 1000)];
    expect(thinVersions(list, now)).toBe(list);
  });

  it('1~30 天：每个整点小时只留最后一个', () => {
    const base = new Date(2026, 11, 5, 9, 0, 0).getTime();
    const list = [v(base + 60_000), v(base + 120_000), v(base + 50 * 60_000), v(base + 61 * 60_000), v(now - 1000)];
    expect(thinVersions(list, now).map((x) => x.t)).toEqual([base + 50 * 60_000, base + 61 * 60_000, now - 1000]);
  });

  it('30 天以前：每天只留最后一个', () => {
    const d1 = new Date(2026, 8, 1, 8, 0, 0).getTime();
    const d2 = new Date(2026, 8, 2, 8, 0, 0).getTime();
    const list = [v(d1), v(d1 + HOUR_MS), v(d1 + 5 * HOUR_MS), v(d2), v(d2 + 2 * HOUR_MS)];
    expect(thinVersions(list, now).map((x) => x.t)).toEqual([d1 + 5 * HOUR_MS, d2 + 2 * HOUR_MS]);
  });

  it('稀疏是幂等的，而且不会动最新的版本', () => {
    const list: { t: number }[] = [];
    for (let i = 0; i < 2000; i++) list.push(v(now - (2000 - i) * 37 * 60_000));
    const once = thinVersions(list, now);
    expect(once.length).toBeLessThan(list.length);
    expect(thinVersions(once, now)).toBe(once);
    expect(once[once.length - 1]).toBe(list[list.length - 1]);
    for (let i = 1; i < once.length; i++) expect(once[i]!.t).toBeGreaterThan(once[i - 1]!.t);
    // 一天之内的一个都不能少
    const recent = list.filter((x) => now - x.t <= DAY_MS);
    expect(once.filter((x) => now - x.t <= DAY_MS)).toEqual(recent);
  });

  it('保存时自动稀疏，但修改时间记录是完整的', () => {
    const { v: vault, diary } = seeded();
    const start = now - 90 * DAY_MS;
    const a = vault.createArticle({ categoryId: diary, doc: doc('第 0 版') }, start);
    save(vault, start);
    // 90 天前的同一天里保存了 20 次
    for (let i = 1; i <= 20; i++) {
      vault.updateArticle(a.id, { doc: doc(`第 ${i} 版`) }, start + i * 60_000);
      save(vault, start + i * 60_000);
    }
    expect(vault.getHistory(a.id).versions.length).toBe(20);
    // 今天再改一次并保存
    vault.updateArticle(a.id, { doc: doc('今天的版本') }, now);
    const r = saveAndReload(vault, now);
    const h = r.getHistory(a.id);
    expect(h.modified.length).toBe(22);
    // 90 天前那一天只留最后一个（第 20 版），它正是今天这次修改之前的内容
    expect(h.versions.length).toBe(1);
    expect(docToText(r.getVersionDoc(a.id, h.versions[0]!.t).doc)).toBe('第 20 版');
  });
});

describe('Vault：崩溃恢复日志', () => {
  it('把未保存的改动导出，再套用到重新打开的文件上', () => {
    const { v, diary, essay, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('甲的正文') }, T0);
    const b = v.createArticle({ categoryId: diary, title: '乙', doc: doc('乙的正文') }, T0);
    const c = v.createArticle({ categoryId: diary, title: '丙', doc: doc('丙的正文') }, T0);
    const payload = save(v, T0 + 1);

    // 一堆未保存的改动……
    v.updateArticle(a.id, { doc: doc('甲的正文', '崩溃前刚写的一段') }, T0 + 10);
    v.setMeta(b.id, { categoryId: essay, tagIds: [school], inherent: '2025-01-01T00:00:00' });
    v.purge([c.id]);
    const d = v.createArticle({ categoryId: essay, title: '丁（新）', doc: doc('从没保存过') }, T0 + 11);
    const travel = v.addTag('旅游', T0 + 12);
    v.setMeta(d.id, { tagIds: [travel.id] });
    v.renameCategory(diary, '日志');

    // ……写进日志（经过 JSON 序列化，如同落盘），然后“崩溃”。
    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(T0 + 20))));
    expect(journal.articles.find((x) => x.id === b.id)?.doc).toBeUndefined(); // 正文没变的不重复存
    expect(journal.articles.find((x) => x.id === a.id)?.doc).toBeTypeOf('string');

    const r = Vault.fromPayload(payload);
    expect(r.isDirty).toBe(false);
    const info = r.describeJournal(journal);
    expect(info).toEqual({ writtenAt: T0 + 20, articleCount: 4, otherChanges: true, baseMatches: true, baseSavedAt: T0 + 1 });
    expect(r.journalIsNoop(journal)).toBe(false);
    expect(r.applyJournal(journal, T0 + 30)).toEqual({ applied: 4, skipped: 0 });

    expect(r.isDirty).toBe(true);
    expect(r.listMetas().sort((x, y) => x.id.localeCompare(y.id))).toEqual(
      v.listMetas().sort((x, y) => x.id.localeCompare(y.id)),
    );
    expect(docToText(r.getDoc(a.id))).toBe('甲的正文\n崩溃前刚写的一段');
    expect(docToText(r.getDoc(d.id))).toBe('从没保存过');
    expect(r.hasArticle(c.id)).toBe(false);
    expect(r.categories).toEqual(v.categories);
    expect(r.tags).toEqual(v.tags);

    // 恢复之后如果不保存就关掉，磁盘上仍是崩溃前最后一次保存的样子
    const untouched = Vault.fromPayload(payload);
    expect(docToText(untouched.getDoc(a.id))).toBe('甲的正文');
    // 恢复之后保存，一切落盘
    const final = saveAndReload(r, T0 + 40);
    expect(docToText(final.getDoc(a.id))).toBe('甲的正文\n崩溃前刚写的一段');
    expect(final.getHistory(a.id).versions.length).toBe(1);
  });

  it('日志里的改动如果已经在文件里了，就不必再提示', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('原文') }, T0);
    save(v, T0 + 1);
    v.updateArticle(a.id, { doc: doc('新内容') }, T0 + 2);
    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(T0 + 3))));
    const payloadAfter = save(v, T0 + 4); // 保存成功，但假设日志还没来得及删就断电了
    const r = Vault.fromPayload(payloadAfter);
    expect(r.describeJournal(journal).baseMatches).toBe(false);
    expect(r.journalIsNoop(journal)).toBe(true);
  });

  it('基于另一版文件的日志也能套用，引用缺失时有兜底', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('原文') }, T0);
    const oldPayload = save(v, T0 + 1);
    const extra = v.addCategory('事件', T0 + 2);
    const tag = v.addTag('旅游', T0 + 2);
    save(v, T0 + 3);
    // 日志基于“有‘事件’类别”的那一版，而且没有改类别表
    v.setMeta(a.id, { categoryId: extra.id, tagIds: [tag.id] });
    v.updateArticle(a.id, { doc: doc('后来的内容') }, T0 + 4);
    const journal = parseJournal(JSON.parse(JSON.stringify(v.exportJournal(T0 + 5))));
    // 却被套到更旧的一版文件上
    const old = Vault.fromPayload(oldPayload);
    expect(old.describeJournal(journal).baseMatches).toBe(false);
    old.applyJournal(journal, T0 + 6);
    const meta = old.getMeta(a.id);
    expect(old.categories.find((c) => c.id === meta.categoryId)?.name).toBe('恢复的文章');
    expect(meta.tagIds).toEqual([]);
    expect(docToText(old.getDoc(a.id))).toBe('后来的内容');
    // 状态自洽，可以正常保存
    expect(saveAndReload(old, T0 + 7).articleCount).toBe(1);
  });

  it('日志基于另一版文件时：只加不减，日志没提到的文章不受影响', () => {
    const { v, diary, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('甲的原文') }, T0);
    const u = v.createArticle({ categoryId: diary, title: '乙', doc: doc('乙的原文') }, T0);
    const base = save(v, T0 + 1);

    // 这台电脑上：在旧版基础上新建了标签“旅游”和类别“事件”，改了甲，然后崩溃。
    const crashed = Vault.fromPayload(base);
    const travelOld = crashed.addTag('旅游', T0 + 2).id;
    const eventOld = crashed.addCategory('事件', T0 + 2).id;
    crashed.setMeta(a.id, { tagIds: [travelOld, school], categoryId: eventOld });
    crashed.updateArticle(a.id, { doc: doc('甲：崩溃前没保存的内容') }, T0 + 3);
    crashed.renameTag(school, '校园');
    const journal = parseJournal(JSON.parse(JSON.stringify(crashed.exportJournal(T0 + 4))));

    // 与此同时，文件被换成了另一版：那一版里也建了“旅游”（标识不同），还新建了“读书”并贴在乙上。
    const travelNew = v.addTag('旅游', T0 + 5).id;
    const reading = v.addTag('读书', T0 + 5).id;
    v.setMeta(u.id, { tagIds: [reading, travelNew] });
    v.updateArticle(u.id, { doc: doc('乙：另一版里的新内容，篇幅变长了不少') }, T0 + 6);
    const other = Vault.fromPayload(save(v, T0 + 7));
    expect(other.describeJournal(journal).baseMatches).toBe(false);

    other.applyJournal(journal, T0 + 8);
    const names = (list: readonly { name: string }[]): string[] => list.map((x) => x.name).sort();
    // 表是并集；同名的“旅游”合成一个；日志里的改名生效
    expect(names(other.tags)).toEqual(['工作', '旅游', '校园', '读书'].sort());
    expect(names(other.categories)).toEqual(['事件', '日记', '随感'].sort());
    // 乙没被日志提到：标签、正文、字数原封不动
    const uMeta = other.getMeta(u.id);
    expect(uMeta.tagIds.sort()).toEqual([reading, travelNew].sort());
    expect(docToText(other.getDoc(u.id))).toBe('乙：另一版里的新内容，篇幅变长了不少');
    expect(uMeta.dirty).toBe(false);
    // 甲按日志恢复；它引用的“旧旅游”改指向文件里现有的那个
    const aMeta = other.getMeta(a.id);
    expect(docToText(other.getDoc(a.id))).toBe('甲：崩溃前没保存的内容');
    expect(aMeta.tagIds.sort()).toEqual([travelNew, school].sort());
    expect(other.categories.find((c) => c.id === aMeta.categoryId)?.name).toBe('事件');
    expect(saveAndReload(other, T0 + 9).articleCount).toBe(2);
  });

  it('日志说“正文没变”而文件里的正文已是另一版：字数和摘要跟着文件走', () => {
    const { v, diary, school } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('短') }, T0);
    const base = save(v, T0 + 1);
    const crashed = Vault.fromPayload(base);
    crashed.setMeta(a.id, { tagIds: [school] }); // 只改了标签，正文没动
    const journal = parseJournal(JSON.parse(JSON.stringify(crashed.exportJournal(T0 + 2))));
    expect(journal.articles[0]!.doc).toBeUndefined();

    v.updateArticle(a.id, { doc: doc('文件里的正文后来变长了很多很多') }, T0 + 3);
    const other = Vault.fromPayload(save(v, T0 + 4));
    other.applyJournal(journal, T0 + 5);
    const meta = other.getMeta(a.id);
    expect(meta.tagIds).toEqual([school]);
    expect(meta.words).toBe(15);
    expect(meta.excerpt).toBe('文件里的正文后来变长了很多很多');
  });

  it('保存之后残留的旧日志：出自同一次打开、且不比那次保存新，就算“已被盖过”', () => {
    const { v, diary } = seeded();
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('第一句') }, T0);
    const first = save(v, T0 + 1);

    const session = Vault.fromPayload(first);
    session.updateArticle(a.id, { doc: doc('第一句', '第二句') }, T0 + 2);
    const lagging = parseJournal(JSON.parse(JSON.stringify(session.exportJournal(T0 + 3)))); // 日志只跟到这里
    session.updateArticle(a.id, { doc: doc('第一句', '第二句', '第三句') }, T0 + 4);
    const prepared = session.prepareSave(T0 + 5, 'test');
    session.updateArticle(a.id, { doc: doc('第一句', '第二句', '第三句', '保存期间又写的') }, T0 + 6);
    const during = parseJournal(JSON.parse(JSON.stringify(session.exportJournal(T0 + 7))));
    prepared.commit();

    const reopened = Vault.fromPayload(Buffer.concat(prepared.parts));
    expect(reopened.journalIsNoop(lagging)).toBe(false); // 内容确实比文件旧
    expect(reopened.isJournalSuperseded(lagging)).toBe(true); // ……但不该再提示
    expect(reopened.isJournalSuperseded(during)).toBe(false); // 保存期间的新内容不在文件里，必须提示

    // 另一台电脑（另一次打开）在同一版基础上的日志，不能被当成“已盖过”
    const elsewhere = Vault.fromPayload(first);
    elsewhere.updateArticle(a.id, { doc: doc('别处写的') }, T0 + 2);
    const foreign = parseJournal(JSON.parse(JSON.stringify(elsewhere.exportJournal(T0 + 3))));
    expect(reopened.isJournalSuperseded(foreign)).toBe(false);
    // 改密码（原样重写已保存的那一版）不会改变这个判断
    const rekeyed = Vault.fromPayload(Buffer.concat(reopened.serializeSaved('test').parts));
    expect(rekeyed.isJournalSuperseded(lagging)).toBe(true);
    expect(rekeyed.isJournalSuperseded(during)).toBe(false);
  });

  it('不属于这个文件的日志、格式不对的日志都会被拒绝', () => {
    const { v } = seeded();
    const other = Vault.createEmpty(T0);
    expect(codeOf(() => v.applyJournal(other.exportJournal(T0), T0))).toBe('INVALID');
    expect(codeOf(() => parseJournal({ v: 1 }))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal(null))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal({ ...v.exportJournal(T0), articles: [{ id: 'x' }] }))).toBe('CORRUPT');
    // 类别表 / 标签表里不能有重复的标识
    const twice = [...v.categories, v.categories[0]!];
    expect(codeOf(() => parseJournal({ ...v.exportJournal(T0), categories: twice }))).toBe('CORRUPT');
    expect(codeOf(() => parseJournal({ ...v.exportJournal(T0), seq: undefined }))).toBe('CORRUPT'); // 两项必须成对
    expect(codeOf(() => parseJournal({ ...v.exportJournal(T0), path: '' }))).toBe('CORRUPT');
    // 附加信息原样往返
    const full = parseJournal(JSON.parse(JSON.stringify({ ...v.exportJournal(T0), path: '/some/where/日记.jp' })));
    expect(full.session).toBe(v.sessionId);
    expect(full.seq).toBe(v.mutationCount);
    expect(full.path).toBe('/some/where/日记.jp');
  });
});

describe('Vault：早先版本存下的段落对齐方式', () => {
  /**
   * 一个文件，里面唯一一篇文章的正文（连同它的历史版本）是给定的 JSON 字符串：
   * 就像早先版本存的那样，不经过现在的写入。
   */
  function legacyFile(json: string): { v: Vault; id: string } {
    const v = Vault.createEmpty(T0);
    const diary = v.addCategory('日记', T0).id;
    const a = v.createArticle({ categoryId: diary, title: '旧文章', doc: doc('占位') }, T0);
    const prepared = v.prepareSave(T0 + 1, 'test');
    const { index } = decodePayload(Buffer.concat(prepared.parts));
    const packed = packJson(json);
    const blob: [number, number, number] = [0, packed.buf.length, packed.codec];
    index.articles = index.articles.map((e) => ({ ...e, blob, versions: e.versions.map((ver) => ({ ...ver, blob })) }));
    return { v: Vault.fromPayload(Buffer.concat(encodePayload(index, [packed.buf]))), id: a.id };
  }

  /** 早先版本的编辑器写出来的正文：没设过对齐方式的段落是 "textAlign":null。align 换成现在的默认对齐，就是现在的写法。 */
  const sample = (align: string | null): DocJson => ({
    type: 'doc',
    content: [
      { type: 'paragraph', attrs: { textAlign: align }, content: [{ type: 'text', text: '旧的正文' }] },
      { type: 'paragraph', attrs: { textAlign: align } },
      { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: '居中的一段' }] },
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [{ type: 'paragraph', attrs: { textAlign: align }, content: [{ type: 'text', text: '一项' }] }] }],
      },
    ],
  });
  const legacy = JSON.stringify(sample(null));
  const explicit = sample(DEFAULT_ALIGN);

  it('读出来的正文里每一段都写明对齐方式；界面原样送回来不算有改动，改了再改回去也不算', () => {
    const { v, id } = legacyFile(legacy);
    expect(JSON.stringify(v.getDoc(id))).toBe(JSON.stringify(explicit)); // 和编辑器给出的一模一样，连字段顺序

    v.updateArticle(id, { doc: explicit }, T0 + 10);
    expect(v.isDirty).toBe(false);
    expect(v.getMeta(id).editedAt).toBe(T0);

    v.updateArticle(id, { doc: doc('改过了') }, T0 + 20);
    expect(v.isDirty).toBe(true);
    v.updateArticle(id, { doc: explicit }, T0 + 30);
    expect(v.isDirty).toBe(false);
  });

  it('新建后没动过的文章（不带 attrs 的空段落）：读出来是默认对齐状态', () => {
    const { v, id } = legacyFile('{"type":"doc","content":[{"type":"paragraph"}]}');
    expect(JSON.stringify(v.getDoc(id))).toBe(JSON.stringify(EMPTY_DOC));
  });

  it('正文文字里正好有一模一样的字样：文字原样不动', () => {
    const text = '他写的是 "textAlign":null，后面还有 {"type":"paragraph"} 和 \\"textAlign":null';
    const { v, id } = legacyFile(
      JSON.stringify({ type: 'doc', content: [{ type: 'paragraph', attrs: { textAlign: null }, content: [{ type: 'text', text }] }] }),
    );
    expect(v.getDoc(id)).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text }] }],
    });
  });

  it('文件里那一份不动；真的改了并保存，这篇文章才写成新的样子。留在文件里的旧历史版本，读出来也是补好的', () => {
    const { v, id } = legacyFile(legacy);
    v.updateArticle(id, { doc: { ...explicit, content: [...explicit.content!, ...doc('新加的一段').content!] } }, T0 + DAY_MS);
    expect(v.isDirty).toBe(true);
    const payload = save(v, T0 + DAY_MS + 1);
    const { index, blobArea } = decodePayload(payload);
    const stored = (ref: [number, number, number]): string => unpackJson(blobArea.subarray(ref[0], ref[0] + ref[1]), ref[2]);
    const entry = index.articles.find((e) => e.id === id)!;
    expect(stored(entry.blob)).toContain('新加的一段');
    expect(stored(entry.blob)).not.toContain('"textAlign":null');
    // 早先存下的那一版成了历史版本，没人动过：文件里还是原来的字节，读出来是补好的
    expect(entry.versions.map((ver) => stored(ver.blob))).toContain(legacy);
    const reloaded = Vault.fromPayload(payload);
    const versions = reloaded.getHistory(id).versions.map((ver) => JSON.stringify(reloaded.getVersionDoc(id, ver.t).doc));
    expect(versions).toContain(JSON.stringify(explicit));
    expect(versions.join()).not.toContain('"textAlign":null');
  });

  it('恢复日志里早先版本留下的正文：取出来也是每一段都写明对齐方式', () => {
    const { v, id } = legacyFile(legacy);
    const base = save(v, T0 + 1);
    v.updateArticle(id, { doc: doc('崩溃前改的') }, T0 + 10);
    const raw = JSON.parse(JSON.stringify(v.exportJournal(T0 + 20))) as { articles: { id: string; doc?: string }[] };
    raw.articles.find((x) => x.id === id)!.doc = legacy.replace('旧的正文', '崩溃前改的'); // 早先版本写的日志
    const r = Vault.fromPayload(base);
    r.applyJournal(parseJournal(raw), T0 + 30);
    expect(r.getDoc(id)).toEqual(JSON.parse(JSON.stringify(explicit).replace('旧的正文', '崩溃前改的')));
  });
});
