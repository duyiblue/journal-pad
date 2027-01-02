/**
 * 切换文章的各种时序。核心约定：向主进程要内容的那段时间里，屏幕上完整地停在原来那一篇；
 * 内容到了，列表高亮、标题框、编辑器一次换过去——任何时候 store.currentId === controller.articleId。
 */

import { afterEach, describe, expect, it } from 'vitest';
import { JournalPadError } from '../../src/shared/errors';
import { bootRenderer, paraDoc, sleep, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 新建一篇文章并写上标题、正文，等它同步完。返回 id。 */
async function write(r: Rig, title: string, body: string): Promise<string> {
  await r.actions.newArticle();
  const id = r.current();
  if (title) r.actions.changeTitle(title);
  if (body) typeText(r.controller, body);
  await r.main.settle();
  return id;
}

describe('切换文章', () => {
  it('内容还在路上时，屏幕完整地停在原来那篇：这时改的标题、打的字都算它的', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const b = await write(rig, '乙', '乙的正文');
    const a = await write(rig, '甲', '甲的正文');

    const gate = main.gateReply('getArticle');
    const switching = actions.selectArticle(b);
    await gate.arrived;
    expect(getState().currentId).toBe(a);
    expect(controller.articleId).toBe(a);
    expect(getState().titleDraft).toBe('甲');
    actions.changeTitle('甲（切换途中改的）');
    typeText(controller, '，这句也算甲的');
    gate.release();
    await switching;
    await main.settle();

    expect(rig.current()).toBe(b);
    expect(controller.articleId).toBe(b);
    expect(getState().titleDraft).toBe('乙');
    expect(rig.screen()).toBe('乙的正文');
    expect(main.vault.getMeta(a).title).toBe('甲（切换途中改的）');
    expect(main.text(a)).toBe('甲的正文，这句也算甲的');
    expect(main.vault.getMeta(b).title).toBe('乙');
    expect(main.text(b)).toBe('乙的正文');
  });

  it('甲 → 乙 → 甲 快速来回：屏幕上那篇原地不动，中途敲的字不丢，撤销历史还在', async () => {
    rig = await bootRenderer();
    const { main, actions, controller } = rig;
    const b = await write(rig, '乙', '乙');
    const a = await write(rig, '甲', '甲');

    const gate = main.gateReply('getArticle'); // 主进程卡了一下
    const toB = actions.selectArticle(b);
    await gate.arrived;
    const backToA = actions.selectArticle(a);
    typeText(controller, 'X');
    gate.release();
    await Promise.all([toB, backToA]);
    await main.settle();

    expect(rig.current()).toBe(a);
    expect(rig.screen()).toBe('甲X');
    expect(main.text(a)).toBe('甲X');
    expect(controller.getSnapshot().canUndo).toBe(true);

    typeText(controller, 'Y');
    await main.settle();
    expect(main.text(a)).toBe('甲XY'); // 以前这里会变成“甲Y”：X 被一份过期的回复冲掉
    expect(main.text(b)).toBe('乙');
  });

  it('连点几篇：最后停在最后点的那一篇，屏幕、标题、主进程三方一致', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const ids: string[] = [];
    for (let i = 1; i <= 5; i++) ids.push(await write(rig, `第${i}篇`, `正文${i}`));

    const order = [0, 3, 1, 4, 2, 0, 4, 1];
    await Promise.all(order.map((i) => actions.selectArticle(ids[i]!)));
    await main.settle();

    const last = ids[order.at(-1)!]!;
    expect(rig.current()).toBe(last);
    expect(controller.articleId).toBe(last);
    expect(getState().titleDraft).toBe('第2篇');
    expect(rig.screen()).toBe('正文2');
    for (const [i, id] of ids.entries()) {
      expect(main.text(id)).toBe(`正文${i + 1}`);
      expect(main.vault.getMeta(id).title).toBe(`第${i + 1}篇`);
    }
  });

  it('打不开的文章（内容读不出来）：报错，屏幕上还是原来那篇，什么都没动', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const bad = await write(rig, '坏掉的', '……');
    const a = await write(rig, '甲', '甲的正文');
    const real = main.handlers.getArticle!;
    main.handlers.getArticle = (id: string) => {
      if (id === bad) throw new JournalPadError('CORRUPT', '这篇文章的内容读不出来');
      return real(id);
    };

    await actions.selectArticle(bad);
    expect(rig.current()).toBe(a);
    expect(controller.articleId).toBe(a);
    expect(rig.screen()).toBe('甲的正文');
    expect(controller.getSnapshot().editable).toBe(true);
    expect(controller.getSnapshot().canUndo).toBe(true);
    expect(getState().toasts.map((t) => t.message).join()).toContain('打开文章失败');
  });
});

describe('每篇文章各自的撤销历史', () => {
  it('改了一篇还没保存，又翻看了一百多篇别的：回来还能撤销；记着的编辑状态还是不超过 120 篇', async () => {
    const ids: string[] = [];
    rig = await bootRenderer((main, categoryId) => {
      for (let i = 0; i < 125; i++) ids.push(main.vault.createArticle({ categoryId, title: `第${i}篇`, doc: paraDoc(`正文${i}`) }, 1 + i).id);
    });
    const { actions, controller } = rig;
    const stashed = (): number => (controller as unknown as { stash: Map<string, unknown> }).stash.size;
    await actions.selectArticle(ids[0]!);
    typeText(controller, '增加');
    await controller.flush();
    for (const id of ids.slice(1)) await actions.selectArticle(id); // 只是看
    expect(stashed()).toBe(120);

    await actions.selectArticle(ids[0]!);
    expect(rig.screen()).toBe('增加正文0');
    expect(controller.getSnapshot().canUndo).toBe(true); // 以前：看到第 120 篇，它的撤销历史就被挤掉了
    controller.undo();
    expect(rig.screen()).toBe('正文0');

    // 改过的也超过了 120 篇：从最久没打开的扔起
    for (const id of ids.slice(1, 123)) {
      await actions.selectArticle(id);
      typeText(controller, '改');
    }
    await actions.selectArticle(ids[124]!);
    expect(stashed()).toBe(120);
    await actions.selectArticle(ids[1]!);
    expect(controller.getSnapshot().canUndo).toBe(false);
    await actions.selectArticle(ids[122]!);
    expect(controller.getSnapshot().canUndo).toBe(true);
  });
});

describe('空白草稿', () => {
  it('离开一篇什么都没写的新文章：它被悄悄清掉', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const a = await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current();
    expect(getState().info?.dirty).toBe(true); // 因为甲

    await actions.selectArticle(a);
    await main.settle();
    expect(main.vault.hasArticle(draft)).toBe(false);
    expect(getState().articles.has(draft)).toBe(false);
    expect(main.vault.articleCount).toBe(1);
  });

  it('切换的瞬间敲进草稿里的字，不会随草稿一起被清掉', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const draft = rig.current(); // 空白草稿，正在屏幕上

    const gate = main.gateReply('getArticle');
    const next = actions.newArticle(); // 再按一次“新建”：新文章的内容还在路上
    await gate.arrived;
    expect(controller.articleId).toBe(draft);
    typeText(controller, '切换的瞬间打下的字');
    gate.release();
    await next;
    await main.settle();

    expect(main.vault.hasArticle(draft)).toBe(true);
    expect(main.text(draft)).toBe('切换的瞬间打下的字');
    expect(getState().articles.get(draft)).toMatchObject({ chars: 9, dirty: true });
    expect(rig.current()).not.toBe(draft);
  });

  it('写过字又清空了的新文章不是空白草稿：离开时留着，回来按撤销能把那一段找回来', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const other = await write(rig, '别的文章', '参考资料');
    await actions.newArticle();
    const draft = rig.current();
    typeText(controller, '花了十分钟写下的一大段。');
    await main.settle(); // 主进程见过这一段了
    controller.closeUndoGroup(); // （真实情况下，隔了半秒以上的操作本来就各算一步撤销）

    controller.editor.commands.selectAll();
    controller.editor.commands.deleteSelection(); // 全选删除（想重写，或者手滑）
    await main.settle();
    expect(rig.screen()).toBe('');

    await actions.selectArticle(other); // 去别的文章看一眼
    await main.settle();
    expect(main.vault.hasArticle(draft)).toBe(true);
    expect(getState().articles.has(draft)).toBe(true);

    await actions.selectArticle(draft);
    controller.undo();
    await main.settle();
    expect(rig.screen()).toBe('花了十分钟写下的一大段。');
    expect(main.text(draft)).toBe('花了十分钟写下的一大段。');
  });

  it('新文章里刚粘贴了一大段、马上又全删了，随即去看别的文章：它留着，回来按撤销，那一段还在。只敲过回车、空格的照样清掉', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const other = await write(rig, '别的文章', '参考资料');
    await actions.newArticle();
    const draft = rig.current();
    typeText(controller, '刚粘贴进来的一大段。');
    controller.closeUndoGroup(); // （粘贴本来就独立成一步撤销）
    controller.editor.commands.selectAll();
    controller.editor.commands.deleteSelection();

    await actions.selectArticle(other); // 一刻没停：以前主进程只收到一篇空的，把它当成没人碰过的空白文章清掉了，连同撤销历史
    await main.settle();
    expect(getState().articles.has(draft)).toBe(true);
    expect(main.vault.isBlankDraft(draft)).toBe(false);

    await actions.selectArticle(draft);
    controller.undo();
    await main.settle();
    expect(rig.screen()).toBe('刚粘贴进来的一大段。');
    expect(main.text(draft)).toBe('刚粘贴进来的一大段。');

    await actions.newArticle();
    const blank = rig.current();
    controller.editor.commands.splitBlock();
    typeText(controller, '  ');
    await actions.selectArticle(other);
    await main.settle();
    expect(getState().articles.has(blank)).toBe(false);
  });

  it('只改了日期（或标签、类别）、字还没写的新文章，离开时要留着', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const other = await write(rig, '别的文章', '内容');
    await actions.newArticle();
    const placeholder = rig.current();
    await actions.patchArticle(placeholder, { inherent: '2026-12-01T08:00:00' }); // “这篇写的是 12 月 1 日”

    await actions.selectArticle(other); // 先去别处查点东西
    await main.settle();
    expect(main.vault.hasArticle(placeholder)).toBe(true);
    expect(getState().articles.get(placeholder)).toMatchObject({ inherent: '2026-12-01T08:00:00', dirty: true });
  });

  it('新建的文章还没来得及显示就被别的操作取代：它不会留在列表里', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const y = await write(rig, '乙', '乙的内容');
    const x = await write(rig, '甲', '甲的内容');

    const gate = main.gateReply('getArticle');
    const creating = actions.newArticle(); // 新文章已经建好，正要显示
    await gate.arrived;
    const away = actions.selectArticle(y); // 用户却点了别的文章
    gate.release();
    await Promise.all([creating, away]);
    await main.settle();

    expect(rig.current()).toBe(y);
    expect([...getState().articles.keys()].sort()).toEqual([x, y].sort());
    expect(main.vault.articleCount).toBe(2);
  });

  it('离开草稿后马上又点它（它正好在被清掉）：不报错，列表里也不再有它', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const x = await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current();

    const gate = main.gateReply('discardBlankDraft');
    const leaving = actions.selectArticle(x);
    await gate.arrived; // 主进程已经把草稿清掉了，界面还不知道
    const back = actions.selectArticle(draft);
    gate.release();
    await Promise.all([leaving, back]);
    await main.settle();

    expect(rig.current()).toBe(x);
    expect(getState().articles.has(draft)).toBe(false);
    expect(getState().toasts).toEqual([]);
    expect(main.reported).toEqual([]);
  });

  it('离开草稿的同一瞬间又点回它：它留着，并且正常显示', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, store } = rig;
    const x = await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current();

    let back: Promise<void> | undefined;
    const stop = store.useStore.subscribe((s) => {
      // 屏幕刚换到“甲”的那一刻，用户已经又点了草稿
      if (s.currentId === x && !back) back = actions.selectArticle(draft);
    });
    await actions.selectArticle(x);
    stop();
    await back;
    await main.settle();

    expect(rig.current()).toBe(draft);
    expect(controller.articleId).toBe(draft);
    expect(controller.getSnapshot().editable).toBe(true);
    expect(main.vault.hasArticle(draft)).toBe(true);
    typeText(controller, '接着写');
    await main.settle();
    expect(main.text(draft)).toBe('接着写');
  });
});

describe('删除', () => {
  it('移到回收站的那一刻，屏幕上的这篇立刻变成只读；随后换到相邻的一篇', async () => {
    rig = await bootRenderer();
    const { main, actions, controller } = rig;
    const b = await write(rig, '乙', '乙的内容');
    const a = await write(rig, '甲', '甲的内容');
    actions.visibleIds.current = [a, b]; // 列表里的顺序（真实界面里由列表组件维护）

    const gate = main.gateReply('getArticle');
    const trashing = actions.trashArticle(a);
    await gate.arrived; // 已经进了回收站，相邻那篇的内容还在路上
    expect(controller.articleId).toBe(a);
    expect(controller.getSnapshot().editable).toBe(false);
    gate.release();
    await trashing;
    await main.settle();

    expect(rig.current()).toBe(b);
    expect(main.vault.getMeta(a).deletedAt).not.toBeNull();
    expect(main.text(a)).toBe('甲的内容');
  });

  it('删除一篇什么都没写的新文章：直接清掉，不进回收站', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current();
    await actions.trashArticle(draft);
    await main.settle();
    expect(main.vault.hasArticle(draft)).toBe(false);
    expect(getState().articles.has(draft)).toBe(false);
    expect(getState().currentId).toBeNull();
  });

  it('永久删除一篇回收站里的文章：别的文章的撤销历史不受影响', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const a = await write(rig, '甲', '甲的内容');
    const t = await write(rig, '要删掉的', '……');
    await actions.trashArticle(t);
    await actions.selectArticle(a);
    expect(controller.getSnapshot().canUndo).toBe(true);

    await actions.openFromList(t); // 到回收站里看它
    expect(controller.getSnapshot().editable).toBe(false);
    main.confirmAnswers.push(0); // 永久删除
    await actions.purgeArticle(t);
    expect(getState().currentId).toBeNull();
    expect(getState().articles.has(t)).toBe(false);

    await actions.selectArticle(a);
    expect(controller.getSnapshot().canUndo).toBe(true);
    controller.undo();
    await main.settle();
    expect(main.text(a)).toBe('');
  });
});

describe('删除的那一瞬间', () => {
  it('按下删除之后这篇文章立刻冻结：紧接着敲的字、改的标题不会落进一篇正在消失的文章里', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current(); // 空白草稿：删除它 = 直接清掉

    const gate = main.gateReply('discardBlankDraft');
    const deleting = actions.trashArticle(draft);
    expect(controller.getSnapshot().editable).toBe(false); // 当场就不能改了
    void actions.trashArticle(draft); // 手快又按了一次：不会发第二次请求
    await gate.arrived;
    actions.changeTitle('删除途中起的标题');
    expect(getState().titleDraft).toBe('');
    gate.release();
    await deleting;
    await main.settle();

    expect(main.vault.hasArticle(draft)).toBe(false);
    expect(getState().articles.has(draft)).toBe(false);
    expect(main.log.filter((l) => l.startsWith('>') && l.includes(`discardBlankDraft(${draft}`)).length).toBe(1);
    expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);
  });

  it('删除之前刚敲下、还没同步的字不会丢：它不再是空白草稿，进的是回收站', async () => {
    rig = await bootRenderer();
    const { main, actions, controller } = rig;
    await write(rig, '甲', '内容');
    await actions.newArticle();
    const draft = rig.current();
    typeText(controller, '刚敲下就点了删除');
    await actions.trashArticle(draft); // 这时字还在 350 毫秒的同步间隔里
    await main.settle();

    expect(main.vault.hasArticle(draft)).toBe(true);
    expect(main.vault.getMeta(draft).deletedAt).not.toBeNull();
    expect(main.text(draft)).toBe('刚敲下就点了删除');
  });

  it('没删成（主进程报错）：这篇文章恢复可以编辑', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const a = await write(rig, '甲', '内容');
    main.handlers.trashArticles = () => {
      throw new JournalPadError('INTERNAL', '程序内部错误');
    };
    await actions.trashArticle(a);
    expect(getState().toasts.map((t) => t.message).join()).toContain('删除失败');
    expect(rig.current()).toBe(a);
    expect(controller.getSnapshot().editable).toBe(true);
    typeText(controller, '，还能接着写');
    await main.settle();
    expect(main.text(a)).toBe('内容，还能接着写');
  });
});

describe('回收站', () => {
  it('刚点了“还原”的文章，不会被紧接着的“清空回收站”永久删除（界面还没收到“还原”的回话时，它在名单里）', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const junk = await write(rig, '不要了的', '……');
    const keep = await write(rig, '删错了、要留的', '很重要的内容');
    expect(await actions.saveFile()).toBe(true);
    await actions.trashArticle(junk);
    await actions.trashArticle(keep);
    await actions.openFromList(keep); // 到回收站里找到它
    expect(getState().articles.get(keep)?.deletedAt).not.toBeNull();

    const slow = main.gateReply('restoreArticles'); // 主进程正忙：这次回话来得慢
    const restoring = actions.restoreArticle(keep); // 点“还原”
    await slow.arrived; // 主进程已经把它还原了，界面还没收到回话
    main.confirmAnswers.push(0);
    const emptying = actions.emptyTrash(); // 接着点“清空回收站”并确认
    await sleep(5);
    slow.release();
    await Promise.all([restoring, emptying]);
    await main.settle();

    expect(main.vault.hasArticle(keep)).toBe(true);
    expect(main.vault.getMeta(keep).deletedAt).toBeNull();
    expect(main.text(keep)).toBe('很重要的内容');
    expect(getState().articles.get(keep)?.deletedAt).toBeNull();
    expect(main.vault.hasArticle(junk)).toBe(false); // 真在回收站里的那篇照常清掉
    expect(getState().articles.has(junk)).toBe(false);
    // 还原的那篇仍然能正常打开、编辑、同步
    await actions.selectArticle(keep);
    expect(rig.screen()).toBe('很重要的内容');
    typeText(rig.controller, '还在。');
    await main.settle();
    expect(main.text(keep)).toBe(rig.screen());
  });

  it('“清空回收站”的确认框开着的时候又有一篇进了回收站：只清提问时列出来的那几篇', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const junk = await write(rig, '不要了的', '……');
    const later = await write(rig, '后来才删的', '还没想好要不要彻底删掉');
    expect(await actions.saveFile()).toBe(true);
    await actions.trashArticle(junk);

    let answer!: (button: number) => void;
    main.handlers.confirm = (opts: Parameters<NonNullable<typeof main.handlers.confirm>>[0]) => {
      main.confirms.push(opts);
      return new Promise<number>((resolve) => (answer = resolve));
    };
    const emptying = actions.emptyTrash(); // “清空回收站（共 1 篇）？”
    await main.waitArrival('confirm');
    expect(main.confirms.at(-1)?.message).toContain('共 1 篇');
    await actions.trashArticle(later); // 这时又有一篇进了回收站
    answer(0);
    await emptying;
    await main.settle();

    expect(main.vault.hasArticle(junk)).toBe(false);
    expect(main.vault.hasArticle(later)).toBe(true); // 用户确认的是“共 1 篇”，不是它
    expect(main.vault.getMeta(later).deletedAt).not.toBeNull();
    expect(getState().articles.has(later)).toBe(true);
    expect(main.text(later)).toBe('还没想好要不要彻底删掉');
  });

  it('“永久删除”的确认框开着的时候这篇文章被还原了：不删，界面上它也还在', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const keep = await write(rig, '差点删掉的', '很重要的内容');
    expect(await actions.saveFile()).toBe(true);
    await actions.trashArticle(keep);
    await actions.openFromList(keep);

    // 确认框一直开着，直到测试替用户点下去；这期间从别处把它还原了
    let answer!: (button: number) => void;
    main.handlers.confirm = (opts: Parameters<NonNullable<typeof main.handlers.confirm>>[0]) => {
      main.confirms.push(opts);
      return new Promise<number>((resolve) => (answer = resolve));
    };
    const purging = actions.purgeArticle(keep);
    await main.waitArrival('confirm');
    await actions.restoreArticle(keep);
    answer(0); // “永久删除”
    await purging;
    await main.settle();

    expect(main.vault.hasArticle(keep)).toBe(true);
    expect(main.vault.getMeta(keep).deletedAt).toBeNull();
    expect(getState().articles.get(keep)?.deletedAt).toBeNull();
    expect(rig.current()).toBe(keep); // 屏幕上还是它，没有被清空
    expect(rig.screen()).toBe('很重要的内容');
    typeText(controller, '接着写。');
    await main.settle();
    expect(main.text(keep)).toBe(rig.screen());
    expect(controller.hasUnsynced).toBe(false);
  });

  it('文章被清出回收站之后，它的“历史版本”对话框跟着关掉（否则它画不出来，却把整个页面挡在后面）', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const a = await write(rig, '甲', '内容');
    expect(await actions.saveFile()).toBe(true);
    await actions.trashArticle(a);
    await actions.openFromList(a); // 在回收站里看着它
    expect(controller.articleId).toBe(a);

    const sheet = main.gateReply('confirm'); // “清空回收站？”的确认框开着，用户还没点
    main.confirmAnswers.push(0);
    const emptying = actions.emptyTrash();
    await sheet.arrived;
    await actions.runCommand('showHistory'); // 这时从菜单打开了它的历史版本
    expect(getState().dialog).toEqual({ kind: 'history', articleId: a });
    sheet.release(); // 然后点了“清空回收站”
    await emptying;
    await main.settle();

    expect(getState().articles.has(a)).toBe(false);
    expect(getState().dialog).toBeNull();
    // 页面没有被挡住：菜单命令照常响应
    await actions.runCommand('newArticle');
    expect(getState().articles.size).toBe(1);
    expect(controller.articleId).toBe(getState().currentId);
  });

  it('按了“移到回收站”，删除完成之前又点了另一篇：删完之后停在点的那一篇，而不是相邻的一篇', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    const c = await write(rig, '丙', '丙的内容');
    const b = await write(rig, '乙', '乙的内容');
    const a = await write(rig, '甲', '甲的内容');
    actions.visibleIds.current = [a, b, c]; // 列表里的顺序（真实界面里由列表组件维护）

    const gate = main.gateReply('trashArticles');
    const trashing = actions.trashArticle(a); // 文章 › 移到回收站
    await gate.arrived; // 主进程已经把甲放进回收站，回话还在路上
    const clicking = actions.openFromList(c); // 用户点了丙
    gate.release();
    await Promise.all([trashing, clicking]);
    await main.settle();

    expect(main.vault.getMeta(a).deletedAt).not.toBeNull();
    expect(controller.articleId).toBe(getState().currentId);
    expect(rig.current()).toBe(c);
    expect(rig.screen()).toBe('丙的内容');
    void b;
  });
});
