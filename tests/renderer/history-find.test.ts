import { afterEach, describe, expect, it } from 'vitest';
import { bootRenderer, paraDoc, typeText, type Rig } from './harness';

let rig: Rig | undefined;
afterEach(async () => {
  await rig?.dispose();
  rig = undefined;
});

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe('恢复历史版本', () => {
  async function twoArticles(): Promise<{ r: Rig; a: string; b: string; version: { title: string; doc: import('../../src/shared/types').DocJson } }> {
    const r = await bootRenderer();
    const { main, actions, controller } = r;
    await actions.newArticle();
    const a = r.current();
    actions.changeTitle('甲');
    typeText(controller, '甲的第一版');
    await main.settle();
    await actions.saveFile();
    typeText(controller, '，后来又改了');
    await main.settle();
    await actions.saveFile(); // 甲现在有一个可恢复的旧版本

    await actions.newArticle();
    const b = r.current();
    actions.changeTitle('乙');
    typeText(controller, '乙的重要内容，尚未保存');
    await main.settle();

    const t = main.vault.getHistory(a).versions[0]!.t;
    return { r, a, b, version: main.vault.getVersionDoc(a, t) };
  }

  it('只会恢复到屏幕上正显示的那一篇：甲的旧版本绝不会写进乙', async () => {
    const { r, a, b, version } = await twoArticles();
    rig = r;
    expect(r.current()).toBe(b);
    expect(r.actions.restoreVersion(a, version)).toBe(false);
    await r.main.settle();
    expect(r.main.text(b)).toBe('乙的重要内容，尚未保存');
    expect(r.main.vault.getMeta(b).title).toBe('乙');
    expect(r.main.text(a)).toBe('甲的第一版，后来又改了');
    expect(r.getState().toasts.at(-1)?.level).toBe('warn');
  });

  it('屏幕上就是这一篇时照常恢复；这是一步普通的修改，可以撤销', async () => {
    const { r, a, version } = await twoArticles();
    rig = r;
    await r.actions.selectArticle(a);
    r.actions.changeTitle('甲（改过标题）');
    await r.main.settle();

    expect(r.actions.restoreVersion(a, version)).toBe(true);
    await r.main.settle();
    expect(r.main.text(a)).toBe('甲的第一版');
    expect(r.main.vault.getMeta(a).title).toBe('甲');
    expect(r.getState().titleDraft).toBe('甲');

    // 撤销：正文和标题一起回到恢复之前（标题是当时还没保存的那个，别处找不回来）
    r.controller.undo();
    await r.main.settle();
    expect(r.main.text(a)).toBe('甲的第一版，后来又改了');
    expect(r.getState().titleDraft).toBe('甲（改过标题）');
    expect(r.main.vault.getMeta(a).title).toBe('甲（改过标题）');

    // 重做：又一起回到恢复之后
    r.controller.redo();
    await r.main.settle();
    expect(r.main.text(a)).toBe('甲的第一版');
    expect(r.getState().titleDraft).toBe('甲');
    expect(r.main.vault.getMeta(a).title).toBe('甲');

    // 恢复之后用户自己又改了标题：这时撤销正文，不去动他新起的标题
    r.actions.changeTitle('恢复之后新起的标题');
    r.controller.undo();
    await r.main.settle();
    expect(r.main.text(a)).toBe('甲的第一版，后来又改了');
    expect(r.getState().titleDraft).toBe('恢复之后新起的标题');
    expect(r.main.vault.getMeta(a).title).toBe('恢复之后新起的标题');
  });

  it('恢复的版本正文和现在一样、只有标题不同：之后撤销别的操作不会把标题带回去，撤销恢复那一步才会', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('旧标题');
    typeText(controller, '正文没变过。');
    await main.settle();
    await actions.saveFile();
    actions.changeTitle('新标题'); // 只改标题
    await main.settle();
    await actions.saveFile();
    const version = main.vault.getVersionDoc(a, main.vault.getHistory(a).versions[0]!.t);
    expect(version.title).toBe('旧标题');

    expect(actions.restoreVersion(a, version)).toBe(true); // 为了找回旧标题
    await main.settle();
    expect(getState().titleDraft).toBe('旧标题');

    controller.closeUndoGroup();
    typeText(controller, '接着写了一句。');
    await main.settle();
    controller.undo(); // 撤销刚写的这一句：和标题没有关系
    await main.settle();
    expect(rig.screen()).toBe('正文没变过。');
    expect(getState().titleDraft).toBe('旧标题');
    expect(main.vault.getMeta(a).title).toBe('旧标题');

    controller.undo(); // 这才是撤销“恢复历史版本”
    await main.settle();
    expect(rig.screen()).toBe('正文没变过。');
    expect(getState().titleDraft).toBe('新标题');
    expect(main.vault.getMeta(a).title).toBe('新标题');

    controller.redo();
    await main.settle();
    expect(getState().titleDraft).toBe('旧标题');
    controller.redo(); // 重做那一句：标题不动
    await main.settle();
    expect(rig.screen()).toBe('正文没变过。接着写了一句。');
    expect(getState().titleDraft).toBe('旧标题');
    expect(main.vault.getMeta(a).title).toBe('旧标题');
  });

  it('同一篇连着恢复两个版本（来回恢复）：一步一步撤销，标题和正文每一步都对得上', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('一');
    typeText(controller, '第一版');
    await main.settle();
    await actions.saveFile();
    actions.changeTitle('二');
    typeText(controller, '，第二版');
    await main.settle();
    await actions.saveFile();
    actions.changeTitle('三');
    typeText(controller, '，第三版');
    await main.settle();
    await actions.saveFile();
    const versions = main.vault.getHistory(a).versions.map((v) => main.vault.getVersionDoc(a, v.t));
    const v1 = versions.find((v) => v.title === '一')!;
    const v2 = versions.find((v) => v.title === '二')!;

    expect(actions.restoreVersion(a, v1)).toBe(true); // 三 → 一
    expect(actions.restoreVersion(a, v2)).toBe(true); // 一 → 二
    expect(actions.restoreVersion(a, v1)).toBe(true); // 二 → 一（和第一次恢复之后一模一样）
    await main.settle();
    const now = (): string => `${getState().titleDraft}｜${rig!.screen()}`;
    expect(now()).toBe('一｜第一版');

    controller.undo();
    expect(now()).toBe('二｜第一版，第二版');
    controller.undo();
    expect(now()).toBe('一｜第一版');
    controller.undo();
    expect(now()).toBe('三｜第一版，第二版，第三版');
    controller.redo();
    expect(now()).toBe('一｜第一版');
    controller.redo();
    expect(now()).toBe('二｜第一版，第二版');
    controller.redo();
    expect(now()).toBe('一｜第一版');
    await main.settle();
    expect(main.vault.getMeta(a).title).toBe('一');
    expect(main.text(a)).toBe('第一版');
  });

  it('恢复一个和现在一模一样的版本：什么都不做，也不占一步撤销', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('旧标题');
    typeText(controller, '正文');
    await main.settle();
    await actions.saveFile();
    actions.changeTitle('新标题');
    await main.settle();
    await actions.saveFile(); // 历史版本：旧标题 + 同样的正文
    const version = main.vault.getVersionDoc(a, main.vault.getHistory(a).versions[0]!.t);

    expect(actions.restoreVersion(a, version)).toBe(true); // 第一次恢复：只换了标题
    await main.settle();
    expect(getState().titleDraft).toBe('旧标题');
    const sent = main.log.length;
    expect(actions.restoreVersion(a, version)).toBe(true); // 又点了一次同一个版本：什么都没变
    await main.settle();
    expect(getState().titleDraft).toBe('旧标题');
    expect(rig.screen()).toBe('正文');
    expect(main.log.length).toBe(sent); // 没有多余的同步

    // 以前：这次“什么都没变”的恢复也算一步；撤销它时被认成第一次恢复，标题提前变回了“新标题”，再撤销也对不上。
    controller.undo(); // 撤销的就是第一次恢复
    await main.settle();
    expect(getState().titleDraft).toBe('新标题');
    expect(main.vault.getMeta(a).title).toBe('新标题');
    expect(rig.screen()).toBe('正文');
    controller.redo();
    await main.settle();
    expect(getState().titleDraft).toBe('旧标题');
    expect(main.vault.getMeta(a).title).toBe('旧标题');
  });

  it('恢复、接着写、改标题、再恢复两次：一步一步撤销回去，每一步的正文和标题都是当时的样子', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    actions.changeTitle('旧标题');
    typeText(controller, '正文');
    await main.settle();
    await actions.saveFile();
    actions.changeTitle('新标题');
    await main.settle();
    await actions.saveFile();
    const version = main.vault.getVersionDoc(a, main.vault.getHistory(a).versions[0]!.t);
    const now = (): string => `${getState().titleDraft}｜${rig!.screen()}`;

    expect(actions.restoreVersion(a, version)).toBe(true); // ① 只换了标题：新标题 → 旧标题
    controller.closeUndoGroup();
    typeText(controller, '后来又写了一段。'); // 接着写
    actions.changeTitle('第三个标题'); // 用户自己改的标题：不在正文的撤销历史里
    await main.settle();
    expect(actions.restoreVersion(a, version)).toBe(true); // ② 再恢复到那个版本：正文和标题都换回去
    expect(actions.restoreVersion(a, version)).toBe(true); // ③ 又点了一次：什么都没变
    await main.settle();
    expect(now()).toBe('旧标题｜正文');

    controller.undo(); // 撤销 ②
    expect(now()).toBe('第三个标题｜正文后来又写了一段。');
    controller.undo(); // 撤销“接着写”的那一段：标题是用户自己改的，不动
    expect(now()).toBe('第三个标题｜正文');
    controller.undo(); // 撤销 ①：它当初换下来的是“新标题”，但用户后来自己起了“第三个标题”，不去覆盖
    expect(now()).toBe('第三个标题｜正文');
    controller.redo();
    controller.redo();
    controller.redo(); // 重做 ②
    expect(now()).toBe('旧标题｜正文');
    await main.settle();
    expect(main.vault.getMeta(a).title).toBe('旧标题');
    expect(main.text(a)).toBe('正文');
  });

  it('切到别的文章再回来撤销，标题照样跟着回去', async () => {
    const { r, a, b, version } = await twoArticles();
    rig = r;
    await r.actions.selectArticle(a);
    r.actions.changeTitle('认真想好的新标题');
    await r.main.settle();
    expect(r.actions.restoreVersion(a, version)).toBe(true);
    await r.main.settle();

    await r.actions.selectArticle(b);
    await r.actions.selectArticle(a);
    expect(r.getState().titleDraft).toBe('甲');
    r.controller.undo();
    await r.main.settle();
    expect(r.getState().titleDraft).toBe('认真想好的新标题');
    expect(r.main.vault.getMeta(a).title).toBe('认真想好的新标题');
    expect(r.main.vault.getMeta(b).title).toBe('乙');
  });

  it('回收站里的文章不能恢复历史版本', async () => {
    const { r, a, version } = await twoArticles();
    rig = r;
    await r.actions.trashArticle(a);
    await r.actions.openFromList(a);
    expect(r.actions.restoreVersion(a, version)).toBe(false);
    await r.main.settle();
    expect(r.main.text(a)).toBe('甲的第一版，后来又改了');
  });

  it('旧版本里有这一版软件不认识的东西（更新的软件存的）：不恢复，说明原因；照着恢复会把它们悄悄丢掉', async () => {
    let a = '';
    const future = { type: 'doc', content: [...paraDoc('重要内容').content!, { type: 'futureWidget', attrs: { payload: '不认识的东西' } }] };
    const r = (rig = await bootRenderer(async (main, categoryId) => {
      a = main.vault.createArticle({ categoryId, title: '旧版', doc: future }, Date.now() - 1000).id;
      main.session.noteMutation();
      await main.session.save();
      main.vault.updateArticle(a, { title: '新版', doc: paraDoc('后来写的') }, Date.now());
    }));
    await r.actions.selectArticle(a);
    expect(r.controller.getSnapshot()).toMatchObject({ editable: true, degraded: false });
    const version = r.main.vault.getVersionDoc(a, r.main.vault.getHistory(a).versions[0]!.t);
    expect(JSON.stringify(version.doc)).toContain('futureWidget');
    expect(r.actions.restoreVersion(a, version)).toBe(false);
    await r.main.settle();
    expect(r.getState().toasts.at(-1)).toMatchObject({ level: 'warn', message: expect.stringContaining('不认识') });
    expect(r.screen()).toBe('后来写的');
    expect(r.main.vault.getMeta(a)).toMatchObject({ title: '新版', dirty: false });
    expect(r.controller.getSnapshot().canUndo).toBe(false);
  });

  it('切到另一篇文章时，上一篇的“历史版本”对话框随之关闭', async () => {
    const { r, a, b } = await twoArticles();
    rig = r;
    await r.actions.runCommand('showHistory');
    expect(r.getState().dialog).toEqual({ kind: 'history', articleId: b });
    r.store.closeDialog();
    await r.actions.runCommand('showHistory');
    await r.actions.selectArticle(a);
    expect(r.getState().dialog).toBeNull();
  });
});

describe('文内查找与替换', () => {
  it('“替换”每按一次前进一处——即使换上去的文字里又含有查找词', async () => {
    rig = await bootRenderer();
    const { actions, controller } = rig;
    await actions.newArticle();
    typeText(controller, 'cat cat cat');
    controller.find('cat', {});
    await tick();
    expect(controller.getSnapshot().findCount).toBe(3);
    for (let i = 0; i < 3; i++) expect(controller.replaceOne('cats')).toBe(true);
    expect(rig.screen()).toBe('cats cats cats'); // 以前是 “catsss cat cat”

    // 只改大小写（默认不区分大小写，换上去的词本身就是一处匹配）
    await actions.newArticle();
    typeText(controller, 'apple apple apple');
    controller.find('apple', {});
    for (let i = 0; i < 3; i++) controller.replaceOne('Apple');
    expect(rig.screen()).toBe('Apple Apple Apple');

    // 替换成空（删除）
    await actions.newArticle();
    typeText(controller, 'a-b-a-b-a');
    controller.find('a', {});
    controller.replaceOne('');
    controller.replaceOne('');
    expect(rig.screen()).toBe('-b--b-a');
    await tick();
    expect(controller.getSnapshot().findCount).toBe(1);

    // 每次替换是独立的一步撤销
    controller.undo();
    expect(rig.screen()).toBe('-b-a-b-a');
  });

  it('查找词长得离谱（几万个字，只会是程序填进来的）：当作找不到，不报错；上一次找到的不会留着，被“替换”换掉', async () => {
    rig = await bootRenderer((main, categoryId) => {
      for (const name of ['甲', '乙']) main.vault.createArticle({ categoryId, title: name, doc: paraDoc(`${'日'.repeat(500)}${name}`) }, Date.now());
    });
    const { actions, controller, getState } = rig;
    await actions.newArticle();
    typeText(controller, '会议会议纪要');
    controller.find('会议', {});
    await tick();
    expect(controller.getSnapshot().findCount).toBe(2);
    controller.find('今'.repeat(40_000), {});
    await tick();
    expect(controller.getSnapshot().findCount).toBe(0);
    expect(controller.replaceOne('今晚')).toBe(false);
    expect(controller.replaceEvery('今晚')).toBe(0);
    expect(rig.screen()).toBe('会议会议纪要');
    controller.find('纪要', {});
    expect(controller.replaceEvery('记录')).toBe(1);
    expect(rig.screen()).toBe('会议会议记录');

    // 在所有文章里搜也一样：不会截成前 500 个字去搜，把只是开头一样的文章也列出来
    await rig.main.settle(); // 正文刚改过，交过去之后会再搜一遍：先等它过去
    actions.setQuery(`${'日'.repeat(500)}甲`);
    await rig.main.settle();
    expect(getState().search?.hits).toEqual([]);
    actions.setQuery(`${'日'.repeat(499)}甲`);
    await rig.main.settle();
    expect(getState().search?.hits.map((h) => getState().articles.get(h.id)?.title)).toEqual(['甲']);
    expect(rig.main.reported).toEqual([]);
  });

  it('很长的文章里一次替换两万处，再撤销：一两秒就好，不会卡住', async () => {
    rig = await bootRenderer();
    const { actions, controller } = rig;
    await actions.newArticle();
    const paragraph = { type: 'paragraph', attrs: { textAlign: 'left' }, content: [{ type: 'text', text: '天地玄黄，宇宙洪荒。'.repeat(10) }] };
    controller.replaceContent({ type: 'doc', content: Array.from({ length: 2000 }, () => paragraph) });
    const before = rig.screen();
    controller.find('，', {});
    const started = performance.now();
    expect(controller.replaceEvery('、')).toBe(20_000);
    await tick(); // 改完之后才轮到做的那些事，也算在内
    controller.undo();
    await tick();
    expect(rig.screen()).toBe(before);
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('查找高亮不跟着文章走：关掉查找条之后回到之前查过的文章，不会再冒出高亮', async () => {
    rig = await bootRenderer();
    const { main, actions, controller, getState } = rig;
    await actions.newArticle();
    const a = rig.current();
    typeText(controller, 'foo bar foo');
    await main.settle();
    await actions.newArticle();
    const b = rig.current();
    typeText(controller, 'nothing here');
    await main.settle();

    await actions.selectArticle(a);
    actions.openFind();
    controller.find('foo', {}); // 用户在查找条里输入 foo
    await tick();
    expect(controller.getSnapshot().findCount).toBe(2);

    await actions.selectArticle(b); // 查找条还开着，换了一篇
    actions.closeFind();
    await tick();
    expect(getState().findOpen).toBe(false);

    await actions.selectArticle(a);
    await tick();
    expect(controller.getSnapshot()).toMatchObject({ findQuery: '', findCount: 0 });
    expect(controller.getSnapshot().canUndo).toBe(true); // 去掉高亮不影响撤销历史
  });

  it('查找条已经开着时再按一次“查找”：只是把焦点放回查找框，查找词不动', async () => {
    rig = await bootRenderer();
    const { actions, controller, getState } = rig;
    await actions.newArticle();
    typeText(controller, 'foo bar foo');
    actions.openFind();
    expect(getState().findSeed?.query).toBe(''); // 第一次打开：空的查找框
    controller.find('foo', {});
    await tick();

    actions.openFind();
    expect(getState().findSeed?.query).toBeNull(); // “保持原样”
    expect(controller.getSnapshot().findCount).toBe(2);

    // 选中了一段文字再按：用选中的文字作查找词
    controller.editor.commands.setTextSelection({ from: 5, to: 8 });
    actions.openFind();
    expect(getState().findSeed?.query).toBe('bar');
  });
});
