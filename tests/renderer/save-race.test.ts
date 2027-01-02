/**
 * 保存还在写盘时又来了别的操作。写盘这一步被扣住，用来把“保存进行中”的那段时间拉长。
 */

import { afterEach, expect, it, vi } from 'vitest';

interface Gate {
  arrived: () => void;
  hold: Promise<void>;
  /** 放行之后这次写盘失败（磁盘满）。 */
  fail: boolean;
}
const G = globalThis as unknown as { __jpWriteGate: Gate | null };
G.__jpWriteGate = null;

vi.mock('../../src/main/storage/atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/atomic')>();
  return {
    ...real,
    replaceFile: async (...args: Parameters<typeof real.replaceFile>) => {
      const holder = globalThis as unknown as { __jpWriteGate: Gate | null };
      const gate = holder.__jpWriteGate;
      if (gate && args[0].endsWith('.jp')) {
        holder.__jpWriteGate = null;
        gate.arrived();
        await gate.hold;
        if (gate.fail) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }
      return real.replaceFile(...args);
    },
  };
});

import { FileSession } from '../../src/main/fileSession';
import { JournalPadError } from '../../src/shared/errors';
import { docToText } from '../../src/shared/text';
import type { DocJson } from '../../src/shared/types';
import { bootRenderer, sleep, typeText, type Rig } from './harness';

/** 扣住下一次“写 .jp 文件”。fail：放行之后让它失败。 */
function holdNextFileWrite(opts: { fail?: boolean } = {}): { arrived: Promise<void>; release: () => void } {
  let arrived!: () => void;
  let release!: () => void;
  const arrivedP = new Promise<void>((r) => (arrived = r));
  const hold = new Promise<void>((r) => (release = r));
  G.__jpWriteGate = { arrived, hold, fail: opts.fail === true };
  return { arrived: arrivedP, release };
}

let rig: Rig | undefined;
afterEach(async () => {
  G.__jpWriteGate = null;
  await rig?.dispose();
  rig = undefined;
});

async function onDisk(r: Rig, id: string, path = r.main.env.file()): Promise<string> {
  const disk = await FileSession.open(path, 'correct-horse-battery', {
    ...r.main.env.env,
    recoveryDir: `${r.main.env.dir}/elsewhere-recovery`,
    backupRoot: `${r.main.env.dir}/elsewhere-backups`,
  });
  try {
    return docToText(disk.vault.getDoc(id));
  } finally {
    await disk.close('discard');
  }
}

it('保存还在写盘时“放弃未保存的修改”：等保存完成再放弃——屏幕、主进程、文件三方一致，没有“未保存的修改”', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '第一版');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  typeText(controller, '，后来写的重要内容');
  await main.settle();

  const gate = holdNextFileWrite();
  const saving = actions.saveFile(); // ⌘S
  await gate.arrived; // 要写的内容已经生成，正在写盘
  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile(); // 文件 › 放弃未保存的修改…
  await new Promise((r) => setTimeout(r, 30));
  gate.release();
  expect(await saving).toBe(true);
  await reverting;
  await main.settle();

  // 以前：文件里是新内容，屏幕和主进程却回到了旧内容，还标着“有未保存的修改”；再按一次保存，新内容就被旧内容盖掉了。
  expect(await onDisk(rig, a)).toBe('第一版，后来写的重要内容');
  expect(main.text(a)).toBe('第一版，后来写的重要内容');
  expect(rig.screen()).toBe('第一版，后来写的重要内容');
  expect(main.vault.isDirty).toBe(false);
  expect(getState().info?.dirty).toBe(false);
  expect(getState().saving).toBe(false);

  expect(await actions.saveFile()).toBe(true);
  expect(await onDisk(rig, a)).toBe('第一版，后来写的重要内容');
});

it('保存还在写盘时继续打字：这些字不在这次保存里，但也不会丢——保存完仍然标着有改动', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '第一句。');
  await main.settle();

  const gate = holdNextFileWrite();
  const saving = actions.saveFile();
  await gate.arrived;
  typeText(controller, '写盘途中敲的。');
  await controller.flush();
  gate.release();
  expect(await saving).toBe(true);
  await main.settle();

  expect(await onDisk(rig, a)).toBe('第一句。');
  expect(main.text(a)).toBe('第一句。写盘途中敲的。');
  expect(main.vault.isDirty).toBe(true);
  expect(getState().info?.dirty).toBe(true);
  expect(getState().articles.get(a)?.dirty).toBe(true);

  expect(await actions.saveFile()).toBe(true);
  expect(await onDisk(rig, a)).toBe('第一句。写盘途中敲的。');
  expect(getState().info?.dirty).toBe(false);
});

it('字刚打完还没同步就标了星，写盘途中又改成几颗：字和星都在；存进文件的是开始写盘时的那几颗，保存完仍然标着有改动', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '一句话');
  void actions.patchArticle(a, { stars: 1 });
  const gate = holdNextFileWrite();
  const saving = actions.saveFile();
  await gate.arrived;
  await actions.patchArticle(a, { stars: 3 });
  gate.release();
  expect(await saving).toBe(true);
  await main.settle();

  expect(await onDisk(rig, a)).toBe('一句话');
  expect(getState().articles.get(a)).toEqual(main.vault.getMeta(a));
  expect(getState().articles.get(a)).toMatchObject({ stars: 3, dirty: true });
  expect(getState().info?.dirty).toBe(true);
  // 文件里是一颗：改回一颗，就没有要保存的了
  await actions.patchArticle(a, { stars: 1 });
  expect(getState().articles.get(a)).toMatchObject({ stars: 1, dirty: false });
  expect(getState().info?.dirty).toBe(false);
});

it('“放弃修改”排在一次较慢的保存后面时：这段时间页面是锁住的，文章点不回屏幕上；做完之后屏幕就是主进程里的内容，放弃掉的不会再回来', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '第一版');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);

  typeText(controller, '，要存的');
  await main.settle();
  const gate = holdNextFileWrite();
  const saving = actions.saveFile(); // ⌘S，写盘较慢
  await gate.arrived;
  typeText(controller, '，写盘期间又写、随后决定不要的');
  await controller.flush();
  expect(main.text(a)).toBe('第一版，要存的，写盘期间又写、随后决定不要的');

  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile();
  await sleep(40);
  expect(getState().busy).not.toBeNull(); // 页面锁住，显示“正在放弃未保存的修改…”
  expect(main.log.some((l) => l.startsWith('> revert('))).toBe(false); // 保存有结果之前，不去请主进程还原

  // 这段时间里什么都做不了：切换、新建都不起作用（真实界面上整个页面是点不动的）
  await actions.openFromList(a);
  await actions.newArticle();
  await actions.runCommand('newArticle');
  expect(getState().articles.size).toBe(1);
  expect(controller.articleId).toBe(getState().currentId);

  gate.release(); // 保存写完，接着执行还原
  expect(await saving).toBe(true);
  await reverting;
  await main.settle();

  expect(getState().busy).toBeNull();
  expect(rig.current()).toBe(a); // 做完之后回到原来那篇
  expect(main.text(a)).toBe('第一版，要存的'); // “上次保存的样子”是这次保存完成之后的样子
  expect(rig.screen()).toBe('第一版，要存的');
  expect(main.vault.isDirty).toBe(false);
  expect(getState().info?.dirty).toBe(false);

  typeText(controller, '接着写的。');
  await main.settle();
  expect(main.text(a)).not.toContain('随后决定不要的');
  expect(rig.screen()).toBe(main.text(a));
  expect(await onDisk(rig, a)).toBe('第一版，要存的');
});

it('“放弃修改”做到一半时，在它之前就已经在路上的“打开文章”不会把还原之前的内容留在屏幕上', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '甲的正文');
  await main.settle();
  await actions.newArticle();
  const b = rig.current();
  actions.changeTitle('乙');
  typeText(controller, '乙的正文');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);

  await actions.selectArticle(a);
  typeText(controller, '（不要的修改）');
  await main.settle();

  // “打开乙”的回复被卡住；这时用户确认了“放弃修改”
  const opening = main.gateReply('getArticle');
  const selecting = actions.selectArticle(b);
  await opening.arrived;
  main.confirmAnswers.push(0);
  const reverting = actions.revertFile();
  await sleep(20);
  opening.release();
  await selecting;
  await reverting;
  await main.settle();

  expect(getState().busy).toBeNull();
  const shown = rig.current();
  expect(controller.articleId).toBe(shown);
  expect(rig.screen()).toBe(main.text(shown));
  expect(main.text(a)).toBe('甲的正文');
  expect(main.text(b)).toBe('乙的正文');
  expect(main.vault.isDirty).toBe(false);
});

it('“放弃修改”排在一次保存后面，而那次保存失败了：什么都不放弃，内容原样回到屏幕上', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '第一版');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  typeText(controller, '，按了保存、以为存上了的内容');
  await main.settle();

  const gate = holdNextFileWrite({ fail: true });
  const saving = actions.saveFile(); // ⌘S
  await gate.arrived;
  typeText(controller, '，之后又写了一点不想要的');
  await controller.flush();
  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile();
  await sleep(40);
  gate.release(); // 磁盘满了，这次保存没写成
  expect(await saving).toBe(false);
  await reverting;
  await main.settle();
  expect(main.log.some((l) => l.startsWith('> revert('))).toBe(false);

  // 用户以为“按了保存的那部分”已经在文件里了；保存没成，就不能再把它丢掉。
  const all = '第一版，按了保存、以为存上了的内容，之后又写了一点不想要的';
  expect(await onDisk(rig, a)).toBe('第一版');
  expect(main.text(a)).toBe(all);
  expect(getState().busy).toBeNull();
  expect(rig.current()).toBe(a);
  expect(rig.screen()).toBe(all);
  expect(getState().info?.dirty).toBe(true);
  const said = getState().toasts.map((t) => t.message);
  expect(said.some((m) => m.startsWith('保存失败'))).toBe(true);
  expect(said.some((m) => m.includes('没有放弃任何修改'))).toBe(true);
  expect(said.some((m) => m.includes('已回到上次保存的状态'))).toBe(false);

  // 磁盘好了：再保存就都进去了
  expect(await actions.saveFile()).toBe(true);
  expect(await onDisk(rig, a)).toBe(all);
});

it('“放弃修改”的询问框还开着时又从菜单新建了一篇文章，然后才点“放弃”：做完之后界面和主进程里的文章对得上，没有多出来的', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '甲的正文');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  typeText(controller, '（不要的修改）');
  await main.settle();

  // 询问框一直开着，直到测试替用户点下去（真实应用里，菜单在这期间仍然点得动）
  let answer!: (button: number) => void;
  main.handlers.confirm = (opts: Parameters<NonNullable<typeof main.handlers.confirm>>[0]) => {
    main.confirms.push(opts);
    return new Promise<number>((resolve) => (answer = resolve));
  };
  const reverting = actions.revertFile();
  await main.waitArrival('confirm');
  await sleep(10);
  await actions.runCommand('newArticle'); // 菜单 › 新建文章
  const draft = rig.current();
  expect(draft).not.toBe(a);
  expect(getState().articles.size).toBe(2);

  answer(0); // “放弃修改”
  await reverting;
  await main.settle();

  expect(getState().busy).toBeNull();
  expect(rig.current()).toBe(a); // 那篇新建的也属于“未保存的修改”，一起没了
  expect(rig.screen()).toBe('甲的正文');
  expect([...getState().articles.keys()]).toEqual([a]);
  expect(main.vault.listMetas().map((m) => m.id)).toEqual([a]);
  expect(main.vault.isDirty).toBe(false);
  expect(getState().info?.dirty).toBe(false);
  expect(getState().toasts.filter((t) => t.level !== 'info')).toEqual([]);

  // 之后照常可以新建、可以写
  await actions.newArticle();
  typeText(controller, '新的一篇');
  await main.settle();
  expect(main.text(rig.current())).toBe('新的一篇');
});

it('保存还在写盘时又按了一次保存，随后“放弃未保存的修改”：第二次按保存之前写的那一段不会被丢掉', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '第一版');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);

  typeText(controller, '，第二版');
  await main.settle();
  const gate = holdNextFileWrite();
  const saving = actions.saveFile(); // ⌘S：这次写盘较慢
  await gate.arrived; // 要写的内容已经生成（到“第二版”为止），正在写盘

  typeText(controller, '，写完又按了一次保存的一段');
  expect(await actions.saveFile()).toBe(false); // 再按 ⌘S：界面记下“等这次存完接着再存一次”
  expect(getState().saving).toBe(true); // 状态栏一直是“正在保存…”

  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile(); // 文件 › 放弃未保存的修改…
  await sleep(40);
  expect(getState().busy).not.toBeNull(); // 页面锁住，等保存有结果
  expect(main.log.some((l) => l.startsWith('> revert('))).toBe(false); // 这时还没有去请主进程还原
  gate.release(); // 第一次保存写完；紧接着的第二次保存把那一段也存进去
  expect(await saving).toBe(true);
  await reverting;
  await main.settle();

  // 以前：主进程里的顺序成了“保存① → 放弃修改 → 保存②”，那一段没赶上①，被放弃修改丢掉，
  // ②存的是还原之后的内容——文件、主进程、屏幕上都没有它，也没有任何提示。
  const all = '第一版，第二版，写完又按了一次保存的一段';
  expect(getState().saving).toBe(false);
  expect(getState().busy).toBeNull();
  expect(await onDisk(rig, a)).toBe(all);
  expect(main.text(a)).toBe(all);
  expect(rig.current()).toBe(a);
  expect(rig.screen()).toBe(all);
  expect(getState().info?.dirty).toBe(false);
  expect(controller.getSnapshot().canUndo).toBe(true); // 屏幕没有被动过：撤销历史也还在
});

it('“放弃修改”因为保存没成功而没有执行：屏幕不动，只在窗口里的（同步失败的）内容和它的标记都还在', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  actions.changeTitle('甲');
  typeText(controller, '第一版');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  actions.changeTitle('甲（改过标题）'); // 这个改动交得出去：文件因此有未保存的修改
  await main.settle();

  // 从现在起主进程拒收这一篇的正文（真实情况：单篇文章超过大小上限）
  const real = main.handlers.updateArticle!;
  main.handlers.updateArticle = (id: string, input: { doc?: DocJson }) => {
    if (id === a && input?.doc) throw new JournalPadError('INVALID', '单篇文章内容过大');
    return real(id, input);
  };
  typeText(controller, '，只在窗口里的一大段');
  await main.settle();
  expect(controller.isUnsynced(a)).toBe(true);

  const write = holdNextFileWrite({ fail: true });
  main.confirmAnswers.push(0); // “先保存其余内容”
  const saving = actions.saveFile(); // ⌘S：写盘较慢，最后失败
  await write.arrived;
  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile();
  await sleep(40);
  write.release(); // 磁盘满，保存没写成
  expect(await saving).toBe(false);
  await reverting;
  await main.settle();

  expect(getState().busy).toBeNull();
  expect(main.log.some((l) => l.startsWith('> revert('))).toBe(false); // 根本没有去请主进程还原
  expect(getState().toasts.some((t) => t.message.includes('没有放弃任何修改'))).toBe(true);
  expect(rig.current()).toBe(a);
  expect(rig.screen()).toBe('第一版，只在窗口里的一大段');
  expect(getState().titleDraft).toBe('甲（改过标题）');
  expect(controller.isUnsynced(a)).toBe(true);
  expect(controller.getSnapshot().canUndo).toBe(true);
  expect(main.vault.getMeta(a).title).toBe('甲（改过标题）');
  expect(main.vault.isDirty).toBe(true);
});

it('另存为还在写新文件时又按了保存：新文件写好之后接着再存一次，这期间写的也进了新文件；“放弃修改”等的是这两次', async () => {
  rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '起点');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);
  typeText(controller, '甲');
  await main.settle();
  const saves = (): number => main.log.filter((l) => l.startsWith('> save(')).length;

  // 在“保存到…”里点了取消：什么都没存，这期间按的保存也不补
  const choosing = main.gateReply('saveAs');
  const cancelled = actions.runCommand('saveAs');
  await choosing.arrived;
  expect(await actions.saveFile()).toBe(false);
  choosing.release();
  await cancelled;
  await main.settle();
  expect(saves()).toBe(1);
  expect(getState()).toMatchObject({ saving: false, info: { dirty: true } });

  const copy = main.env.file('另存.jp');
  main.savePaths.push(copy);
  const gate = holdNextFileWrite();
  const savingAs = actions.runCommand('saveAs'); // ⇧⌘S，选好了位置，新文件写得慢
  await gate.arrived;
  typeText(controller, '乙');
  expect(await actions.saveFile()).toBe(false); // ⌘S：正在保存，记下来
  main.confirmAnswers.push(0); // “放弃修改”
  const reverting = actions.revertFile();
  await sleep(40);
  expect(main.log.some((l) => l.startsWith('> revert('))).toBe(false);
  gate.release();
  await savingAs;
  await reverting;
  await main.settle();

  // 以前：那次保存没有做。新文件里没有“乙”，状态栏一直说“未保存”；“放弃修改”只等了另存为，把“乙”丢了
  expect(main.session.path).toBe(copy);
  expect(await onDisk(rig, a, copy)).toBe('起点甲乙');
  expect(await onDisk(rig, a)).toBe('起点'); // 原来的文件不动
  expect(rig.screen()).toBe('起点甲乙');
  expect(getState()).toMatchObject({ saving: false, busy: null, info: { dirty: false } });
  expect(saves()).toBe(2);
});

it('保存还在写盘时接着打字，存完按一次撤销：回到刚存进文件的样子，不会一下子越过它（另存为也一样）', async () => {
  rig = await bootRenderer();
  const { main, actions, controller } = rig;
  await actions.newArticle();
  const a = rig.current();
  typeText(controller, '起点');
  await main.settle();
  expect(await actions.saveFile()).toBe(true);

  typeText(controller, '甲');
  const gate = holdNextFileWrite();
  const saving = actions.saveFile(); // ⌘S，写盘较慢
  await gate.arrived;
  typeText(controller, '乙'); // 紧接着打的：平时它和“甲”并成一步撤销
  gate.release();
  expect(await saving).toBe(true);
  await main.settle();
  expect(await onDisk(rig, a)).toBe('起点甲');
  controller.undo();
  expect(rig.screen()).toBe('起点甲'); // 以前：一下子回到“起点”
  controller.redo();

  typeText(controller, '丙');
  const copy = main.env.file('另存.jp');
  main.savePaths.push(copy);
  const writing = holdNextFileWrite();
  const savingAs = actions.runCommand('saveAs');
  await writing.arrived;
  typeText(controller, '丁');
  writing.release();
  await savingAs;
  await main.settle();
  expect(await onDisk(rig, a, copy)).toBe('起点甲乙丙');
  controller.undo();
  expect(rig.screen()).toBe('起点甲乙丙');
});
