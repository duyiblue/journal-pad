/**
 * 保存与同步。约定：界面说“已保存”，就必须是屏幕上看到的内容真的都进了文件；
 * 做不到的时候要说出来，而不是装作没事。
 */

import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import { JournalPadError } from '../../src/shared/errors';
import type { DocJson } from '../../src/shared/types';
import { saveStatus } from '../../src/renderer/src/derive';
import { bootRenderer, sleep, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

/** 界面这边记着的元数据是否和主进程完全一致。 */
function expectStoreMatchesMain(r: Rig): void {
  const { main, getState } = r;
  const inMain = main.vault.listMetas().sort((x, y) => x.id.localeCompare(y.id));
  const inStore = [...getState().articles.values()].sort((x, y) => x.id.localeCompare(y.id));
  expect(inStore).toEqual(inMain);
  expect(getState().info?.dirty).toBe(main.vault.isDirty);
}

/** 状态栏右边那个按钮现在是什么样（接法照着 StatusBar.tsx）。 */
function statusOf(r: Rig): ReturnType<typeof saveStatus> {
  const snap = r.controller.getSnapshot();
  const { saving, info } = r.getState();
  return saveStatus({ saving, fileDirty: info?.dirty ?? false, syncFailed: snap.syncFailed, unsyncedCount: snap.unsynced.length, pending: snap.pending });
}

describe('保存', () => {
  it('刚打的字主进程还没收到，状态栏就不再说“已保存”，按钮也点得了；交出去、等回执的那一会儿也不闪回去', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState, store } = rig;
    await actions.newArticle();
    typeText(controller, '存过的。');
    await main.settle();
    expect(await actions.saveFile()).toBe(true);
    expect(statusOf(rig)).toMatchObject({ kind: 'saved', disabled: true });

    // 从这里起，状态栏每变一次都记下来
    const seen: string[] = [];
    const look = (): number => seen.push(statusOf(rig!).kind);
    const stops = [controller.subscribe(look), store.useStore.subscribe(look)];
    const gate = main.gateReply('updateArticle');
    typeText(controller, '刚打的字');
    await Promise.resolve(); // 状态是下一刻才更新的
    expect(statusOf(rig)).toMatchObject({ kind: 'dirty', disabled: false });
    expect(getState().info?.dirty).toBe(false); // 主进程还不知道
    void controller.flush();
    await gate.arrived; // 交出去了，回执扣在路上
    await sleep(20);
    expect(statusOf(rig).kind).toBe('dirty');
    gate.release();
    await main.settle();
    expect(getState().info?.dirty).toBe(true);
    expect(seen).not.toContain('saved');
    expect(seen).toContain('dirty');
    for (const stop of stops) stop();

    // 标题、批注也一样
    expect(await actions.saveFile()).toBe(true);
    expect(statusOf(rig).kind).toBe('saved');
    actions.changeTitle('起个标题');
    await Promise.resolve();
    expect(statusOf(rig).kind).toBe('dirty');
    expect(await actions.saveFile()).toBe(true);
    expect(statusOf(rig).kind).toBe('saved');
    actions.annotate();
    controller.writeNote('一条批注');
    await Promise.resolve();
    expect(statusOf(rig).kind).toBe('dirty');
    expect(await actions.saveFile()).toBe(true);

    // 打了又撤销，和存着的一样：交过去之后主进程说没有改动，回到“已保存”
    typeText(controller, '不要的');
    controller.undo();
    await Promise.resolve();
    expect(statusOf(rig).kind).toBe('dirty');
    await main.settle();
    expect(statusOf(rig).kind).toBe('saved');
  });

  it('只新建了一篇空白文章就按保存：文件一个字节都不变，也不显示“有未保存的修改”', async () => {
    rig = await bootRenderer();
    const { main, actions, getState } = rig;
    const before = await readFile(main.env.file());
    await actions.newArticle();
    const draft = rig.current();
    expect(getState().info?.dirty).toBe(false);

    expect(await actions.saveFile()).toBe(true);
    expect((await readFile(main.env.file())).equals(before)).toBe(true);
    expect(getState().articles.get(draft)).toMatchObject({ isNew: true, dirty: false });
    expectStoreMatchesMain(rig);
  });

  it('保存之后，界面记着的“哪些文章有改动”和主进程一致——包括保存途中才改的', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    typeText(controller, '甲');
    await main.settle();
    await actions.newArticle();
    const b = rig.current();
    typeText(controller, '乙');
    await main.settle();

    const saving = actions.saveFile();
    await main.waitArrival('save'); // “保存”已经到了主进程，正在排队写盘
    typeText(controller, '，保存途中又写的');
    void controller.flush();
    expect(await saving).toBe(true);
    await main.settle();

    expectStoreMatchesMain(rig);
    expect(getState().articles.get(a)).toMatchObject({ dirty: false, isNew: false });
    expect(main.text(b)).toBe('乙，保存途中又写的');

    expect(await actions.saveFile()).toBe(true);
    await main.settle();
    expectStoreMatchesMain(rig);
    expect(getState().info?.dirty).toBe(false);
  });

  it('保存还没结束又按了一次保存：这期间写的字也会被存进去', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    typeText(controller, '第一句。');
    await main.settle();

    const gate = main.gateReply('save');
    const first = actions.saveFile();
    await gate.arrived; // 第一次保存已经写完盘，只是结果还没回到界面
    typeText(controller, '第二句。');
    expect(await actions.saveFile()).toBe(false); // 正在保存：记下来，等会儿接着存
    gate.release();
    expect(await first).toBe(true);
    await main.settle();

    expect(main.text(a)).toBe('第一句。第二句。');
    expect(main.vault.isDirty).toBe(false);
    expect(getState().info?.dirty).toBe(false);
    expectStoreMatchesMain(rig);
  });
});

describe('同步失败（主进程拒收某篇文章的修改，例如内容过大）', () => {
  async function stuck(): Promise<{ r: Rig; a: string; accept: () => void }> {
    const r = await bootRenderer();
    const { main, actions, controller } = r;
    await actions.newArticle();
    const a = r.current();
    typeText(controller, '保存得了的内容。');
    await main.settle();
    expect(await actions.saveFile()).toBe(true);

    const real = main.handlers.updateArticle!;
    let rejecting = true;
    main.handlers.updateArticle = (id: string, input: { doc?: DocJson }) => {
      if (rejecting && id === a && input?.doc) throw new JournalPadError('INVALID', '单篇文章内容过大');
      return real(id, input);
    };
    typeText(controller, '这一段同步不过去。');
    await main.settle();
    return { r, a, accept: () => (rejecting = false) };
  }

  it('界面一直看得见：有提示，状态里标着“没能存进后台”', async () => {
    const { r, a } = await stuck();
    rig = r;
    expect(r.getState().toasts.map((t) => t.message).join()).toContain('没能存进后台');
    expect(r.controller.getSnapshot().syncFailed).toBe(true);
    expect(r.controller.hasUnsynced).toBe(true);
    expect(r.main.text(a)).toBe('保存得了的内容。');
    expect(r.screen()).toBe('保存得了的内容。这一段同步不过去。');
  });

  it('按保存不会谎报成功：先问；取消就什么都不存', async () => {
    const { r } = await stuck();
    rig = r;
    const flash = r.getState().savedFlashAt;
    expect(await r.actions.saveFile()).toBe(false); // 没有预先准备回答 = 取消
    expect(r.main.confirms.at(-1)?.message).toContain('没能存进后台');
    expect(r.main.confirms.at(-1)?.buttons).toEqual(['先保存其余内容', '取消']);
    expect(r.getState().savedFlashAt).toBe(flash);
    expect(r.getState().saving).toBe(false);
  });

  it('选择“先保存其余内容”：存得了的都存了，这一篇仍然标着没同步', async () => {
    const { r, a } = await stuck();
    rig = r;
    await r.actions.newArticle();
    const b = r.current();
    typeText(r.controller, '别的文章');
    await r.main.settle();

    r.main.confirmAnswers.push(0);
    expect(await r.actions.saveFile()).toBe(true);
    expect(r.main.vault.getMeta(b)).toMatchObject({ isNew: false, dirty: false });
    expect(r.controller.isUnsynced(a)).toBe(true);
    await r.actions.selectArticle(a);
    expect(r.controller.getSnapshot().syncFailed).toBe(true);
  });

  it('切到别的文章再切回来：屏幕上仍是用户写的内容，不会被主进程那份旧的悄悄换掉', async () => {
    const { r, a } = await stuck();
    rig = r;
    await r.actions.newArticle();
    typeText(r.controller, '别的文章');
    await r.main.settle();
    expect(r.controller.getSnapshot().syncFailed).toBe(false); // 这一篇没问题

    await r.actions.selectArticle(a);
    await r.main.settle();
    expect(r.screen()).toBe('保存得了的内容。这一段同步不过去。');
    expect(r.controller.getSnapshot().syncFailed).toBe(true);
    expect(r.controller.getSnapshot().canUndo).toBe(true);
  });

  it('切到别的文章之后，界面仍然知道有一篇没交出去（状态栏、列表据此一直标着），并且能直接回到它', async () => {
    const { r, a } = await stuck();
    rig = r;
    await r.actions.newArticle();
    typeText(r.controller, '别的文章');
    await r.main.settle();

    const snap = r.controller.getSnapshot();
    expect(snap.syncFailed).toBe(false); // 屏幕上这一篇没问题
    expect(snap.unsynced).toEqual([a]); // 但还有一篇的修改只在窗口里
    // 状态栏：不显示“已保存”，按钮可点（即使文件本身此刻没有别的未保存修改）
    for (const fileDirty of [true, false]) {
      const bar = saveStatus({ saving: false, fileDirty, syncFailed: snap.syncFailed, unsyncedCount: snap.unsynced.length, pending: snap.pending });
      expect(bar).toEqual({ kind: 'stuck-elsewhere', dirty: true, stuck: true, disabled: false });
    }
    expect(r.controller.getUnsynced()).toBe(snap.unsynced);
    typeText(r.controller, '，接着写');
    await r.main.settle();
    expect(r.controller.getUnsynced()).toBe(snap.unsynced); // 列表没变，还是同一个对象（界面不必重画）

    await r.actions.showUnsynced(); // 点状态栏上的提示
    expect(r.current()).toBe(a);
    expect(r.screen()).toBe('保存得了的内容。这一段同步不过去。');
    await r.main.settle();
    const back = r.controller.getSnapshot();
    expect(back.syncFailed).toBe(true);
    expect(saveStatus({ saving: false, fileDirty: false, syncFailed: back.syncFailed, unsyncedCount: back.unsynced.length, pending: back.pending }).kind).toBe(
      'stuck-here',
    );
  });

  it('一次带标题的同步失败了，而更新的标题已经随后一次同步交了出去：重试时不会把旧标题又交上去', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('初稿');
    typeText(controller, '正文');
    await main.settle();
    expect(await actions.saveFile()).toBe(true);

    // 主进程拒收这篇文章的正文（真实情况：单篇文章超过大小上限）。只带标题的同步不受影响。
    const real = main.handlers.updateArticle!;
    let rejecting = true;
    main.handlers.updateArticle = (id: string, input: { title?: string; doc?: DocJson }) => {
      if (rejecting && id === a && input?.doc) throw new JournalPadError('INVALID', '单篇文章内容过大');
      return real(id, input);
    };

    const slow = main.gateReply('updateArticle'); // 这次同步的回话来得慢（内容很大）
    typeText(controller, '（贴进来的一大段，让它超了限）');
    actions.changeTitle('改过一次的标题');
    void controller.flush(); // 同步①：正文 + “改过一次的标题”——主进程拒收
    await slow.arrived;
    actions.changeTitle('最后定下来的标题'); // ①的回话还在路上，用户接着把标题改完
    void controller.flush(); // 同步②：只有标题（标题框失焦）——主进程收下了
    slow.release();
    await main.settle();

    // 到这里还是对的：正文没交出去（如实标着），标题是最新的
    expect(controller.isUnsynced(a)).toBe(true);
    expect(getState().titleDraft).toBe('最后定下来的标题');
    expect(main.vault.getMeta(a).title).toBe('最后定下来的标题');

    // 用户把那一大段删短了，正文又交得出去了
    rejecting = false;
    typeText(controller, '。');
    await main.settle();
    expect(controller.hasUnsynced).toBe(false); // 不再有任何“没能存进后台”的提示
    expect(main.text(a)).toBe(rig.screen());
    expect(getState().titleDraft).toBe('最后定下来的标题'); // 标题框里一直是它

    // 以前：同步①失败时把它带的旧标题重新排上了队，跟着这次同步交了上去——
    // 标题框里是“最后定下来的标题”，存进文件的却是“改过一次的标题”。
    expect(main.vault.getMeta(a).title).toBe('最后定下来的标题');
    expect(getState().articles.get(a)?.title).toBe('最后定下来的标题'); // 列表里那一行
  });

  it('关闭之前主进程来要内容时，界面如实报告“还有交不出去的”', async () => {
    const { r } = await stuck();
    rig = r;
    expect(await r.main.requestFlush()).toBe(true);
  });

  it('标题同步失败也一样记着，切走再回来不丢', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('原来的标题');
    await main.settle();
    const real = main.handlers.updateArticle!;
    let rejecting = true;
    main.handlers.updateArticle = (id: string, input: { title?: string }) => {
      if (rejecting && id === a && input?.title !== undefined) throw new JournalPadError('INTERNAL', '程序内部错误');
      return real(id, input);
    };
    actions.changeTitle('新的标题');
    await main.settle();
    expect(controller.isUnsynced(a)).toBe(true);

    await actions.newArticle();
    typeText(controller, '别的');
    await main.settle();
    await actions.selectArticle(a);
    expect(getState().titleDraft).toBe('新的标题');

    rejecting = false;
    await main.settle();
    expect(main.vault.getMeta(a).title).toBe('新的标题');
    expect(controller.hasUnsynced).toBe(false);
  });

  it('主进程恢复正常后，内容补交成功，一切回到常态', async () => {
    const { r, a, accept } = await stuck();
    rig = r;
    accept();
    typeText(r.controller, '！');
    await r.main.settle();
    expect(r.main.text(a)).toBe('保存得了的内容。这一段同步不过去。！');
    expect(r.controller.getSnapshot().syncFailed).toBe(false);
    expect(r.controller.hasUnsynced).toBe(false);
    expect(await r.main.requestFlush()).toBe(false);
    const asked = r.main.confirms.length;
    expect(await r.actions.saveFile()).toBe(true);
    expect(r.main.confirms.length).toBe(asked); // 不再多问
    expect(r.main.vault.isDirty).toBe(false);
    expect(r.controller.getSnapshot().unsynced).toEqual([]);
  });
});

describe('迟到的同步结果', () => {
  it('文章已经被永久删除之后才回来的失败，不会给它记上“没同步”（否则之后每次保存、关闭都多一次警告）', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    typeText(controller, '别的文章');
    await main.settle();
    await actions.newArticle();
    const w = rig.current();
    typeText(controller, '同步得了的内容。');
    await main.settle();
    await actions.saveFile();

    // 主进程从此拒收这一篇的正文（不管它还在不在）
    const real = main.handlers.updateArticle!;
    main.handlers.updateArticle = (id: string, input: { doc?: DocJson }) => {
      if (id === w && input?.doc) throw new JournalPadError('INVALID', '单篇文章内容过大');
      return real(id, input);
    };
    typeText(controller, '这一段交不出去。');
    await main.settle();
    expect(controller.isUnsynced(w)).toBe(true);

    await actions.trashArticle(w);
    await actions.openFromList(w); // 到回收站里看它：界面还会再试着交一次
    const gate = main.gateReply('purgeArticles');
    main.confirmAnswers.push(0);
    const emptying = actions.emptyTrash();
    await gate.arrived; // 主进程已经把它永久删除了
    void controller.flush(); // 这时那次“再试一次”才发出去，注定失败
    gate.release();
    await emptying;
    await main.settle();

    expect(getState().articles.has(w)).toBe(false);
    expect(controller.hasUnsynced).toBe(false);
    expect(controller.getSnapshot().syncFailed).toBe(false);
    expect(await main.requestFlush()).toBe(false);
    const asked = main.confirms.length;
    expect(await actions.saveFile()).toBe(true);
    expect(main.confirms.length).toBe(asked);
  });

  it('“放弃未保存的修改”：请求还在路上时屏幕上没有可以打字的地方，旧内容不会被又写回去', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('甲');
    typeText(controller, '第一版');
    await main.settle();
    await actions.saveFile();
    typeText(controller, '，没保存的修改');
    await main.settle();
    expect(main.vault.isDirty).toBe(true);

    main.confirmAnswers.push(0); // 放弃修改
    const gate = main.gateReply('revert');
    const reverting = actions.revertFile();
    await gate.arrived; // 主进程已经还原，界面还没收到回话
    expect(getState().busy).not.toBeNull(); // 页面锁住
    expect(getState().currentId).toBeNull();
    expect(controller.articleId).toBeNull();
    expect(controller.getSnapshot().editable).toBe(false);
    actions.changeTitle('这时改的标题');
    void controller.flush();
    // 这时在列表里点原来那篇、新建文章，都不起作用——
    // 以前点得回来：取到的可能还是“还原之前”的内容，它会留在屏幕上，再敲一个字就把放弃掉的又同步回主进程。
    await actions.openFromList(a);
    await actions.newArticle();
    await actions.runCommand('newArticle');
    expect(getState().currentId).toBeNull();
    expect(controller.articleId).toBeNull();
    expect(getState().articles.size).toBe(1);
    gate.release();
    await reverting;
    await main.settle();

    expect(rig.current()).toBe(a);
    expect(rig.screen()).toBe('第一版');
    expect(getState().titleDraft).toBe('甲');
    expect(main.text(a)).toBe('第一版');
    expect(main.vault.getMeta(a).title).toBe('甲');
    expect(main.vault.isDirty).toBe(false);
    expect(getState().info?.dirty).toBe(false);
    expect(controller.getSnapshot().canUndo).toBe(false); // 还原之后撤销历史从头算
  });
});

describe('主进程要关这个文件（关文件、关窗口、退出）', () => {
  it('它说马上要关：页面从这一刻锁住，到真的关掉为止什么都做不了；它说不关了，就照常用', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    typeText(controller, '存过的。');
    await main.settle();
    expect(await actions.saveFile()).toBe(true);

    // 马上要关：先锁住，再来收最后的修改
    typeText(controller, '锁住之前刚打的字');
    main.emit('closing', true);
    expect(await main.requestFlush()).toBe(false);
    expect(getState().busy).toBe('closing');
    expect(main.text(a)).toBe('存过的。锁住之前刚打的字'); // 已经在屏幕上的字都交出来了
    await actions.newArticle();
    await actions.runCommand('newArticle');
    await actions.runCommand('revert');
    expect(getState().articles.size).toBe(1);
    expect(rig.current()).toBe(a);

    // 收上来的有没保存的修改，得先问：不关了
    main.emit('closing', false);
    await main.settle();
    expect(getState().busy).toBeNull();
    typeText(controller, '，接着写');
    await main.settle();
    expect(main.text(a)).toBe('存过的。锁住之前刚打的字，接着写');

    // 这回真的关了：回到欢迎页，不再锁着
    main.emit('closing', true);
    await main.requestFlush();
    expect(getState().busy).toBe('closing');
    await actions.closeFile();
    await main.settle();
    expect(getState()).toMatchObject({ phase: 'welcome', busy: null });
  });

  it('“放弃未保存的修改”做到一半时它说要关、又说不关了：放弃修改做完之前，页面一直锁着', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    typeText(controller, '第一版');
    await main.settle();
    expect(await actions.saveFile()).toBe(true);
    typeText(controller, '，不要的');
    await main.settle();

    // 主进程还原得很慢
    const real = main.handlers.revert!;
    let go!: () => void;
    const slow = new Promise<void>((r) => (go = r));
    main.handlers.revert = async () => {
      await slow;
      return real();
    };
    main.confirmAnswers.push(0); // “放弃修改”
    const reverting = actions.revertFile();
    await main.waitArrival('revert');
    expect(getState().busy).toBe('reverting');
    main.emit('closing', true);
    await main.requestFlush();
    expect(getState().busy).toBe('closing');
    main.emit('closing', false);
    await sleep(20);
    expect(getState().busy).toBe('reverting'); // 不关了，可放弃修改还没做完
    go();
    await reverting;
    await main.settle();
    expect(getState().busy).toBeNull();
    expect(rig.screen()).toBe('第一版');

    // 反过来：说了要关之后放弃修改才做完——还锁着，等真的关掉
    typeText(controller, '，又不要的');
    await main.settle();
    main.handlers.revert = real;
    main.confirmAnswers.push(0);
    const gate = main.gateReply('revert');
    const again = actions.revertFile();
    await gate.arrived;
    main.emit('closing', true);
    gate.release();
    await again;
    await main.settle();
    expect(getState().busy).toBe('closing');
  });
});
