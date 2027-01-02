/**
 * 随机交错测试：把打字、粘贴（有时过一会儿改成带格式）、改格式、用格式刷、链接、引用（复制、粘贴、点过去、从被引列表跳过去、返回）、图片、表格、聊天记录和横线（放图片要等主进程存好，期间别的操作照常）、
 * 批注（写、再批一条、改、删、收起）、改标题、改日期、标星、切换、新建、删除、还原、撤销、保存……按随机的顺序和间隔混在一起，
 * 线路延迟和写盘耗时（保存要多久才写完）也各不相同，然后检查“无论怎么交错都必须成立”的几条：
 *
 *   每一步之后  界面上的“当前文章”和编辑器显示的是同一篇
 *               写下的批注，不亲手删就一直在，正文怎么改都不会少一条
 *   全部停下后  每篇文章在主进程里的内容，正是它最后一次在屏幕上时的样子（正文、标题和批注）
 *               有内容的文章一篇都不会少；没人碰过的空白草稿一篇都不会多
 *               界面记着的元数据、“有改动”标记和主进程一致，状态栏不再当作还有修改没交出去
 *               没有任何报错
 *   最后保存    从磁盘上重新打开文件，读到的就是上面这些内容，正文用到的每一张图片都在文件里
 *
 * 三种节奏：
 *   any    任何时刻都可能打字（比人手快得多：专门去踩切换途中的空当）
 *   human  点列表会让编辑器先失去焦点，切换完成、过了反应时间之后才接着打字
 *   chaos  在 any 的基础上再加：主进程拒收某篇文章的同步、保存失败、放弃全部修改、
 *          永久删除、清空回收站、恢复历史版本、查找替换。故障最后会解除，
 *          解除之后上面那几条照样必须成立（被用户亲手永久删除或放弃的内容除外）。
 *
 * 环境变量：FUZZ_SEEDS（每种节奏跑多少个种子，默认 20）、FUZZ_START（起始种子）、
 * FUZZ_STEPS（每个种子多少步，默认 50）、FUZZ_ONLY（只跑这一个种子，并打印全过程）。
 */

import { Fragment, Slice, type Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Selection, TextSelection } from '@tiptap/pm/state';
import { expect, it, vi } from 'vitest';

// “写 .jp 文件”这一步可以放慢，制造“保存还在写盘”的空当：打字、切换、删除、放弃修改都可能落在里面。
const W = globalThis as unknown as { __jpFuzzWriteDelay: number };
W.__jpFuzzWriteDelay = 0;
vi.mock('../../src/main/storage/atomic', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/main/storage/atomic')>();
  return {
    ...real,
    replaceFile: async (...args: Parameters<typeof real.replaceFile>) => {
      const ms = args[0].endsWith('.jp') ? (globalThis as unknown as { __jpFuzzWriteDelay: number }).__jpFuzzWriteDelay : 0;
      if (ms > 0) await new Promise((r) => setTimeout(r, ms));
      return real.replaceFile(...args);
    },
  };
});

import { FileSession } from '../../src/main/fileSession';
import { citedCounts, citingOf } from '../../src/renderer/src/cited';
import type { ConfirmOptions } from '../../src/shared/api';
import { JournalPadError } from '../../src/shared/errors';
import { docAssets } from '../../src/shared/assets';
import { docToText } from '../../src/shared/text';
import type { ArticleInput, ArticlePatch, ChatOp, DocJson, Stars, TableOp } from '../../src/shared/types';
import { bootRenderer, fromWeb, mulberry32, paste, sleep, typeText } from './harness';

type Mode = 'any' | 'human' | 'chaos';

/** 一张“图片”：PNG 的签名加上几个字节（存取不解码；量大小时测试台当它是 640×480，见 setup.ts）。 */
const fakePng = (n: number): File =>
  new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Buffer.from(`图${n}`.repeat(20))])], `图${n}.png`, { type: 'image/png' });

const TABLE_OPS: TableOp[] = ['rowAbove', 'rowBelow', 'columnLeft', 'columnRight', 'deleteRow', 'deleteColumn', 'headerRow', 'deleteTable'];
const CHAT_OPS: ChatOp[] = ['themAbove', 'meAbove', 'themBelow', 'meBelow', 'switchSide', 'deleteMessage', 'deleteChat'];

async function run(seed: number, mode: Mode, steps: number): Promise<{ problems: string[]; trace: string[]; log: string[] }> {
  const rnd = mulberry32(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const rig = await bootRenderer();
  const { main, actions, controller, getState } = rig;
  main.latencyMs = pick([0, 1, 1, 2, 4]);
  // 写盘耗时（毫秒）。由种子直接决定，不占用随机数序列。
  W.__jpFuzzWriteDelay = [0, 0, 3, 0, 15, 50][seed % 6]!;

  const problems: string[] = [];
  const trace: string[] = [];
  /** 每篇文章最后一次在屏幕上时的样子。 */
  const lastDoc = new Map<string, string>();
  const lastTitle = new Map<string, string>();
  const lastNotes = new Map<string, string>();
  /** 每篇文章该有哪些批注（id），以及那时放弃过几次修改：放弃修改会把没保存的批注一起丢掉，之后从头算起。 */
  const noteIds = new Map<string, { ids: Set<string>; reverted: number }>();
  /** 在屏幕上出现过的文章（放弃修改之后 lastDoc 会清空，这个不清）。 */
  const seen = new Set<string>();
  let n = 0;
  let focusInEditor = true;
  let focusBackAt = 0;

  // ---- 故障注入与“用户亲手丢掉的东西”（只在 chaos 里用到） ----------------------
  const chaos = mode === 'chaos';
  /** 这些文章的正文同步会被主进程拒收（真实情况：单篇文章超过大小上限）。 */
  const rejecting = new Set<string>();
  /** 接下来这么多次保存会失败。 */
  let failSaves = 0;
  /** 用户亲手永久删除过（或清空回收站时在回收站里）的文章：不见了是应该的。 */
  const maybeGone = new Set<string>();
  let injected = false;
  /** 主进程真的执行过几次“放弃修改”。被拒绝的、没有可放弃的那些次不算：它们什么都不该丢。 */
  let reverted = 0;
  if (chaos) {
    const realRevert = main.handlers.revert!;
    main.handlers.revert = async () => {
      const state = await realRevert();
      reverted++;
      return state;
    };
    const realUpdate = main.handlers.updateArticle!;
    main.handlers.updateArticle = (id: string, input: ArticleInput) => {
      if ((input?.doc || input?.notes) && rejecting.has(id)) throw new JournalPadError('INVALID', '单篇文章内容过大');
      return realUpdate(id, input);
    };
    const realSave = main.handlers.save!;
    main.handlers.save = () => {
      if (failSaves > 0) {
        failSaves--;
        throw new JournalPadError('IO', '写入磁盘失败');
      }
      return realSave();
    };
    main.handlers.confirm = (opts: ConfirmOptions) => {
      main.confirms.push(opts);
      // “有修改没能存进后台，这次保存不会包含它们”：有时先存其余的，有时取消
      if (opts.message.includes('没能存进后台')) return rnd() < 0.5 ? 0 : 1;
      return 0; // 永久删除、清空回收站、放弃修改：都点确定
    };
  }

  const normalize = (doc: DocJson): string => JSON.stringify(controller.editor.schema.nodeFromJSON(doc).toJSON());
  const observe = (): void => {
    const cur = getState().currentId;
    const shown = controller.articleId;
    if (cur !== shown) problems.push(`界面当前文章 ${cur} ≠ 编辑器里的 ${shown}（第 ${trace.length} 步之后）`);
    if (shown && cur === shown) {
      seen.add(shown);
      lastDoc.set(shown, JSON.stringify(controller.editor.getJSON()));
      lastTitle.set(shown, getState().titleDraft);
      const { notes } = controller;
      lastNotes.set(shown, JSON.stringify(notes));
      const ids = new Set(notes.map((x) => x.id));
      const known = noteIds.get(shown);
      if (known?.reverted === reverted) for (const id of known.ids) if (!ids.has(id)) problems.push(`文章 ${shown} 的批注 ${id} 不见了（第 ${trace.length} 步之后）`);
      noteIds.set(shown, { ids, reverted });
    }
  };
  // 图片是过一会儿才放进来的，放进来的那一刻它就在屏幕上。这一刻可能正赶上点了别的文章、内容还在路上：
  // 图片放进屏幕上的这一篇，下一步之前屏幕就换走了。所以这一刻也要看一眼，不然会以为它最后在屏幕上时没有这张图。
  const finishInsert = controller.finishInsert.bind(controller);
  controller.finishInsert = (token, images) => {
    const result = finishInsert(token, images);
    if (result === 'done') observe();
    return result;
  };

  /** chaos 独有的操作。返回 true 表示这一步已经用掉了。 */
  const chaosStep = async (): Promise<boolean> => {
    const cur = getState().currentId;
    const meta = cur ? getState().articles.get(cur) : undefined;
    const c = rnd();
    if (c < 0.2) {
      if (!cur) return false;
      rejecting.add(cur);
      injected = true;
      trace.push(`break-sync ${cur}`);
    } else if (c < 0.38) {
      rejecting.clear();
      trace.push('heal-sync');
      void controller.flush();
    } else if (c < 0.46) {
      failSaves = 1;
      injected = true;
      trace.push('fail-next-save');
    } else if (c < 0.56) {
      if (!cur || !meta || meta.deletedAt === null) return false;
      maybeGone.add(cur);
      trace.push(`purge ${cur}`);
      void actions.purgeArticle(cur);
    } else if (c < 0.62) {
      const inTrash = [...getState().articles.values()].filter((a) => a.deletedAt !== null).map((a) => a.id);
      if (inTrash.length === 0) return false;
      for (const id of inTrash) maybeGone.add(id);
      trace.push(`empty-trash (${inTrash.length})`);
      void actions.emptyTrash();
    } else if (c < 0.7) {
      // 放弃全部未保存的修改。一半的时候等手头的事都落定再做，一半的时候和别的操作搅在一起。
      // 真的放弃了的话，对内容的预期从头算起（之前在屏幕上见过的样子已经被用户亲手放弃了）。
      // 没有真的放弃（排在它前面的保存没成、被拒绝了；或者没有可放弃的）：什么都不该丢，预期照旧。
      trace.push('revert');
      const before = reverted;
      const forget = (): void => {
        if (reverted === before) {
          trace.push('（这次没有放弃任何东西）');
          return;
        }
        lastDoc.clear();
        lastTitle.clear();
        lastNotes.clear();
      };
      if (rnd() < 0.5) {
        await main.settle();
        await actions.revertFile();
        await main.settle();
        forget();
      } else {
        void actions.revertFile().finally(forget);
      }
    } else if (c < 0.82) {
      // 只读的文章（回收站里的、正在被删除的）不能恢复历史版本：界面会拒绝并提示，这里就不去试了
      if (!cur || !meta || meta.isNew || !controller.editor.isEditable || !main.vault.hasArticle(cur)) return false;
      const versions = main.vault.getHistory(cur).versions;
      if (versions.length === 0) return false;
      const t = pick(versions).t;
      trace.push(`restore-version ${cur}`);
      actions.restoreVersion(cur, main.vault.getVersionDoc(cur, t));
    } else {
      if (!cur || !controller.editor.isEditable) return false;
      trace.push('find-replace');
      controller.find(pick(['〈', '〉', '1', '2']), {});
      if (rnd() < 0.5) controller.replaceOne(pick(['', '#', '〈〈']));
      else controller.replaceEvery(pick(['', '#']));
      controller.find('', {});
    }
    return true;
  };

  try {
    await actions.newArticle();
    observe();
    await actions.newArticle();
    observe();

    for (let i = 0; i < steps; i++) {
      if (getState().dialog?.kind === 'cited') rig.store.closeDialog(); // “返回”回到了被引列表：看过了，关掉
      if (chaos && rnd() < 0.2 && (await chaosStep())) {
        observe();
        continue;
      }
      const r = rnd();
      const cur = getState().currentId;
      const meta = cur ? getState().articles.get(cur) : undefined;
      if (mode === 'human' && !focusInEditor && Date.now() >= focusBackAt) focusInEditor = true;
      const mayType = mode === 'any' || focusInEditor;

      if (r < 0.28) {
        if (cur && controller.editor.isEditable && mayType) {
          const tok = `〈${n++}〉`;
          if (rnd() < 0.85) {
            typeText(controller, tok);
            trace.push(`type ${tok} -> ${cur}`);
          } else {
            // 粘贴网页上居中、加粗的一段和一个列表；过一小会儿改成带格式，这期间别的事（切换文章的内容到了）可能正好发生
            trace.push(`paste ${tok} -> ${cur}`);
            const line = { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: tok, marks: [{ type: 'bold' }] }] };
            const list = { type: 'bulletList', content: [{ type: 'listItem', content: [line] }] };
            paste(rig, Slice.maxOpen(Fragment.fromJSON(controller.editor.schema, [line, list])), fromWeb(`${tok}\n${tok}`));
            observe(); // 等的时候屏幕可能就换走了：先看一眼
            const wait = pick([-1, -1, 0, 2]);
            if (wait >= 0) await sleep(wait);
            if (rnd() < 0.7) controller.setPasteStyle('rich');
            if (rnd() < 0.3) controller.setPasteStyle('plain');
          }
        }
      } else if (r < 0.3) {
        // 链接：给随便选中的字加上（没有选中就写进去一处），或者把选中的都去掉
        if (cur && controller.editor.isEditable && mayType) {
          const { view } = controller.editor;
          const { doc, tr } = view.state;
          const a = Math.floor(rnd() * (doc.content.size + 1));
          const b = rnd() < 0.5 ? a : Math.floor(rnd() * (doc.content.size + 1));
          view.dispatch(tr.setSelection(TextSelection.between(doc.resolve(Math.min(a, b)), doc.resolve(Math.max(a, b)))));
          if (rnd() < 0.2) {
            trace.push(`unlink -> ${cur}`);
            controller.linkMenu(null);
            await actions.runCommand('removeLink');
          } else {
            trace.push(`link -> ${cur}`);
            await actions.runCommand('insertLink');
            // 填网址的这一会儿里，别的事（切换文章的内容、图片到了）可能正好发生
            const wait = pick([-1, -1, 0, 2, 5]);
            if (wait >= 0) await sleep(wait);
            const { dialog } = getState();
            if (dialog?.kind === 'link') actions.submitLink('a.example', dialog.name && pick([dialog.name, `〈${n++}〉`, '']));
          }
        }
      } else if (r < 0.38) {
        if (cur && mayType) {
          const tok = `《${n++}》`;
          actions.changeTitle(getState().titleDraft + tok);
          trace.push(`title ${tok} -> ${cur}`);
        }
      } else if (r < 0.56) {
        const ids = [...getState().articles.keys()];
        if (ids.length) {
          const id = pick(ids);
          trace.push(`select ${id}`);
          if (mode === 'human') {
            void controller.flush(); // 鼠标按在列表上，编辑器先失去焦点
            focusInEditor = false;
            focusBackAt = Date.now() + 150;
          }
          void actions.openFromList(id);
        }
      } else if (r < 0.64) {
        trace.push('new');
        void actions.newArticle();
      } else if (r < 0.68) {
        if (cur && meta?.deletedAt === null) {
          trace.push(`trash ${cur}`);
          void actions.trashArticle(cur);
        }
      } else if (r < 0.71) {
        if (cur && meta && meta.deletedAt !== null) {
          trace.push(`restore ${cur}`);
          void actions.restoreArticle(cur);
        }
      } else if (r < 0.74) {
        if (cur && meta?.deletedAt === null) {
          const k = Math.floor(rnd() * 56);
          const patch: ArticlePatch = k < 28 ? { inherent: `2026-11-${String(1 + k).padStart(2, '0')}T08:00:00` } : { stars: (k % 4) as Stars };
          trace.push(`meta ${cur} ${JSON.stringify(patch)}`);
          void actions.patchArticle(cur, patch);
        }
      } else if (r < 0.79) {
        if (cur && mayType) {
          trace.push(rnd() < 0.7 ? 'undo' : 'redo');
          if (trace.at(-1) === 'undo') controller.undo();
          else controller.redo();
        }
      } else if (r < 0.85) {
        trace.push('save');
        void actions.saveFile();
      } else if (r < 0.89) {
        trace.push('blur');
        void controller.flush();
      } else if (r < 0.925) {
        // 引用：把屏幕上这篇（或者其中一段话）复制为引用、粘贴到光标处、换一种显示方式，点正文里的一处引用跳过去，从一篇的被引列表跳过去，再返回。
        // 跳转和切换文章走的是同一条路，所以和别的操作搅在一起时，上面那几条照样必须成立。
        const how = rnd();
        if (how < 0.28) {
          if (cur && mayType) {
            const view = controller.editor.view;
            const size = view.state.doc.content.size;
            if (rnd() < 0.5) {
              const a = Math.floor(rnd() * (size + 1));
              const b = Math.floor(rnd() * (size + 1));
              const doc = view.state.doc;
              view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(Math.min(a, b)), doc.resolve(Math.max(a, b)))));
            }
            trace.push(`cite-copy ${cur}`);
            actions.copyCitation();
          }
        } else if (how < 0.6) {
          if (cur && controller.editor.isEditable && mayType) {
            trace.push(`cite-paste -> ${cur}`);
            actions.pasteCitation();
          }
        } else if (how < 0.7) {
          if (cur && controller.editor.isEditable && mayType) {
            trace.push(`cite-style -> ${cur}`);
            controller.editor.commands.selectAll();
            actions.setCiteStyle(pick([{ show: 'date' }, { show: 'title' }, { show: 'both' }, { paren: true }, { paren: false }] as const));
          }
        } else if (how < 0.8) {
          const { articles } = getState();
          const targets = [...citedCounts(articles.values()).keys()].filter((id) => articles.has(id));
          if (targets.length) {
            const target = pick(targets);
            const { id } = pick(citingOf(articles.values(), target));
            trace.push(`cited ${target} -> ${id}`);
            void actions.openFromCited({ articleId: target }, id, Math.floor(rnd() * 2));
          }
        } else if (how < 0.92) {
          const cites: { target: string; quote: string | null; before: string; after: string; pos: number }[] = [];
          controller.editor.state.doc.descendants((node, pos) => {
            if (node.type.name === 'citation') cites.push({ ...(node.attrs as { target: string; quote: string | null; before: string; after: string }), pos });
            return true;
          });
          if (cur && cites.length) {
            const { pos, target, quote, before, after } = pick(cites);
            trace.push(`cite-follow ${cur} -> ${target}`);
            void actions.followCitation({ target, quote, before, after }, pos + 1);
          }
        } else {
          trace.push('cite-back');
          void actions.citeBack();
        }
      } else if (r < 0.94) {
        // 批注：对随便选中的一段（或者整篇）写一条，有时写完，有时写到一半就去干别的；在旧的上面再批一条、改一条、删一条；收起或显示。
        if (cur && controller.editor.isEditable && mayType) {
          const { notes } = controller;
          const how = rnd();
          const view = controller.editor.view;
          const tok = `［${n++}］`;
          if (how < 0.5 || !notes.length) {
            const saved = view.state.selection.toJSON();
            const { doc } = view.state;
            const ends = [Math.floor(rnd() * (doc.content.size + 1)), Math.floor(rnd() * (doc.content.size + 1))].sort((a, b) => a - b);
            view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(ends[0]!), doc.resolve(ends[1]!))));
            trace.push(`note ${tok} -> ${cur}`);
            actions.annotate();
            controller.writeNote(tok);
            view.dispatch(view.state.tr.setSelection(Selection.fromJSON(view.state.doc, saved)));
          } else if (how < 0.65) {
            trace.push(`note-again ${tok} -> ${cur}`);
            controller.annotateAgain(pick(notes).id);
            controller.writeNote(tok);
          } else if (how < 0.85) {
            trace.push(`note-edit ${tok} -> ${cur}`);
            controller.editNote(pick(notes).id);
            controller.writeNote(rnd() < 0.3 ? '' : tok); // 删空了的，存下来的还是原来那条
          } else if (how < 0.95) {
            const { id } = pick(notes);
            trace.push(`note-remove ${id} -> ${cur}`);
            noteIds.get(cur)?.ids.delete(id);
            controller.removeNote(id);
          } else {
            trace.push('notes-toggle');
            actions.toggleNotes();
          }
          if (rnd() < 0.6) controller.finishNote();
        }
      } else if (r < 0.962) {
        // 格式：随手改一处的格式，或者用格式刷（工具栏上的刷子 / “复制格式、粘贴格式”）把一处的格式刷到另一处。
        // 做完把光标放回原处：改格式不挪动位置，之后打的字还是落在原来的地方。
        if (cur && controller.editor.isEditable && mayType) {
          const view = controller.editor.view;
          // 原来的选区原样记下：它也可能是选中的一个物体，或者两个物体之间的那种光标
          const saved = view.state.selection.toJSON();
          const size = view.state.doc.content.size;
          const selectSome = (): void => {
            const a = Math.floor(rnd() * (size + 1));
            const b = rnd() < 0.3 ? a : Math.floor(rnd() * (size + 1));
            const doc = view.state.doc;
            view.dispatch(view.state.tr.setSelection(TextSelection.between(doc.resolve(Math.min(a, b)), doc.resolve(Math.max(a, b)))));
          };
          const how = rnd();
          selectSome();
          if (how < 0.35) {
            const what = pick(['bold', 'italic', 'underline', 'size', 'textColor', 'highlight', 'center', 'left'] as const);
            trace.push(`format ${what} -> ${cur}`);
            if (what === 'size') controller.setFontSize(pick([9, 14, 22, null]));
            else if (what === 'textColor' || what === 'highlight') controller.setColor(what, pick(['red', 'blue', null]));
            else if (what === 'center' || what === 'left') controller.setAlign(what);
            else controller.toggle(what);
          } else if (how < 0.65) {
            trace.push(`copy-paste-format -> ${cur}`);
            controller.copyFormat();
            selectSome();
            controller.pasteFormat();
          } else {
            const mode = pick(['once', 'sticky'] as const);
            trace.push(`painter ${mode} -> ${cur}`);
            controller.startPainter(mode);
            controller.painterPress();
            // 按着鼠标的这一小会儿里，别的事（切换文章的内容到了）可能正好发生
            const hold = pick([-1, -1, 0, 2]);
            if (hold >= 0) await sleep(hold);
            if (controller.articleId === cur && view.state.doc.content.size === size) selectSome();
            controller.painterRelease();
            // 有时紧接着又是一下（双击的第二下）：先收回刚刷的，再刷这时选中的
            if (rnd() < 0.4) {
              if (hold >= 0) await sleep(hold);
              controller.painterPress(true);
              if (controller.articleId === cur && view.state.doc.content.size === size) selectSome();
              controller.painterRelease();
            }
            if (rnd() < 0.7) controller.stopPainter();
          }
          if (controller.articleId === cur && view.state.doc.content.size === size) {
            view.dispatch(view.state.tr.setSelection(Selection.fromJSON(view.state.doc, saved)));
          }
        }
      } else if (r < 0.98) {
        // 物体：放一张图片（要等主进程存好、量出大小，这期间别的操作照常进行）、放一个表格、放一段聊天记录、放一条横线、
        // 对一个表格（一段聊天记录）做一种操作、改一个物体的对齐、在一个物体的题注里写字。
        if (cur && controller.editor.isEditable && mayType) {
          const view = controller.editor.view;
          const how = rnd();
          const figures: { pos: number; node: PMNode }[] = [];
          view.state.doc.forEach((node, pos) => {
            if (node.type.name === 'figure') figures.push({ pos, node });
          });
          if (how < 0.3 || !figures.length) {
            const kind = rnd();
            if (kind < 0.4) {
              trace.push(`image -> ${cur}`);
              actions.insertImageFiles([fakePng(n++)]);
            } else if (kind < 0.6) {
              const sides = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(['them', 'me'] as const));
              trace.push(`chat ${sides.join()} -> ${cur}`);
              controller.insertChat(sides);
            } else if (kind < 0.75) {
              trace.push(`rule -> ${cur}`);
              controller.insertRule();
            } else {
              const rows = 1 + Math.floor(rnd() * 3);
              const cols = 1 + Math.floor(rnd() * 3);
              trace.push(`table ${rows}x${cols} -> ${cur}`);
              controller.insertTable(rows, cols);
            }
          } else {
            const { pos, node } = pick(figures);
            const what = rnd();
            if (what < 0.3) {
              const align = pick(['left', 'center', 'right'] as const);
              trace.push(`figure-align ${align} -> ${cur}`);
              view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)));
              controller.setAlign(align);
            } else if (what < 0.6 || node.firstChild?.type.name === 'image') {
              const tok = `〔${n++}〕`;
              trace.push(`caption ${tok} -> ${cur}`);
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos + node.nodeSize - 2)));
              typeText(controller, tok);
            } else if (node.firstChild?.type.name === 'chat') {
              // 光标放到名字或者随便哪条消息里，做一种操作，有时标上时间，再写几个字
              const lines = node.firstChild;
              let at = pos + 3;
              for (let k = Math.floor(rnd() * lines.childCount); k > 0; k--) at += lines.child(k - 1).nodeSize;
              const op = pick(CHAT_OPS);
              trace.push(`chat-op ${op} -> ${cur}`);
              view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at)));
              controller.chatCommand(op);
              if (rnd() < 0.3) rig.stamp(pick([null, '2026-12-05T18:30:00', '2026-12-05T21:00:00']));
              typeText(controller, `〔${n++}〕`);
            } else {
              const op = pick(TABLE_OPS);
              trace.push(`table-op ${op} -> ${cur}`);
              const cell = Selection.findFrom(view.state.doc.resolve(pos + 1), 1, true);
              if (cell) view.dispatch(view.state.tr.setSelection(cell));
              controller.tableCommand(op);
            }
          }
        }
      } else {
        const ms = pick([1, 2, 5, 20, 400]);
        trace.push(`wait ${ms}`);
        await sleep(ms);
      }
      observe();
      const gap = pick([-1, -1, 0, 0, 1, 2, 3, 8]);
      if (gap >= 0) {
        await sleep(gap);
        observe();
      }
    }

    await main.settle();
    await controller.flush();
    await main.settle(80);
    observe();

    if (chaos) {
      // 故障解除。之前交不出去的内容都还在界面手里：回到那几篇文章，它们会自己补交。
      rejecting.clear();
      failSaves = 0;
      for (let round = 0; round < 3 && controller.hasUnsynced; round++) {
        for (const id of controller.unsyncedIds()) {
          if (!getState().articles.has(id)) continue;
          await actions.selectArticle(id);
          observe();
          await controller.flush();
          await main.settle(80);
        }
      }
      observe();
    }

    // ---- 全部停下之后 --------------------------------------------------------
    const vault = main.vault;
    for (const [id, doc] of lastDoc) {
      const title = lastTitle.get(id) ?? '';
      if (!vault.hasArticle(id)) {
        if (maybeGone.has(id)) continue; // 用户亲手永久删除的
        const text = docToText(JSON.parse(doc) as DocJson).trim();
        if (text !== '' || title !== '' || lastNotes.get(id) !== '[]') problems.push(`有内容的文章 ${id} 不见了（标题“${title}”，正文“${text}”，批注 ${lastNotes.get(id)}）`);
        continue;
      }
      if (JSON.stringify(vault.getNotes(id)) !== lastNotes.get(id)) {
        problems.push(`文章 ${id} 的批注：主进程里是 ${JSON.stringify(vault.getNotes(id))}，最后在屏幕上是 ${lastNotes.get(id)}`);
      }
      if (normalize(vault.getDoc(id)) !== doc) {
        problems.push(`文章 ${id} 的正文：主进程里是“${main.text(id)}”，最后在屏幕上是“${docToText(JSON.parse(doc) as DocJson)}”`);
      }
      if (vault.getMeta(id).title !== title) problems.push(`文章 ${id} 的标题：主进程里是“${vault.getMeta(id).title}”，标题框里是“${title}”`);
    }
    for (const a of vault.states()) {
      if (vault.isBlankDraft(a.id) && a.id !== controller.articleId) problems.push(`没人碰过的空白草稿 ${a.id} 留在了文件里`);
      if (!seen.has(a.id)) problems.push(`文章 ${a.id} 从来没有显示过，却留了下来`);
    }
    const inStore = [...getState().articles.values()].sort((x, y) => x.id.localeCompare(y.id));
    const inMain = vault.listMetas().sort((x, y) => x.id.localeCompare(y.id));
    if (JSON.stringify(inStore) !== JSON.stringify(inMain)) {
      const bad = inMain.find((m) => JSON.stringify(m) !== JSON.stringify(getState().articles.get(m.id)));
      problems.push(`界面记着的元数据和主进程不一致：${JSON.stringify(bad)} 对 ${JSON.stringify(bad && getState().articles.get(bad.id))}`);
    }
    if (getState().info?.dirty !== vault.isDirty) problems.push(`“有改动”标记：界面 ${getState().info?.dirty}，主进程 ${vault.isDirty}`);
    if (controller.hasUnsynced) {
      const detail = controller
        .unsyncedIds()
        .map((id) => `${id}（界面${getState().articles.has(id) ? '有' : '没有'}这篇，主进程${vault.hasArticle(id) ? '有' : '没有'}）`)
        .join('、');
      problems.push(`有内容没能同步：${detail}`);
    }
    if (controller.getSnapshot().pending) problems.push('都交完了，状态栏却还当作有修改没交出去');
    const complaints = getState()
      .toasts.filter((t) => t.level !== 'info')
      .map((t) => t.message)
      // 注入的故障该报就得报，它们不算问题。“放弃修改”排在一次没存成（或者被取消）的保存后面时如实拒绝，也是该有的
      .filter(
        (m) =>
          !(
            injected &&
            (m.includes('没能存进后台') || m.startsWith('保存失败') || m.startsWith('没有放弃任何修改：刚才的保存没有成功'))
          ),
      )
      // “还原”的回话还没到界面，测试手就又点了“永久删除”：主进程不删（它已经不在回收站里了），界面如实说一句
      .filter((m) => !(chaos && m.startsWith('没有删除：这篇文章已经不在回收站里了')))
      // 图片还没放好，测试手就换了一篇文章（或者把这篇删了）：图片不放，界面如实说一句
      .filter((m) => !m.startsWith('图片没有放进去'));
    if (complaints.length) problems.push(`界面报了错：${complaints.join(' | ')}`);
    // 注入了同步故障时，界面会把每次失败记进日志（来源 sync），这是应该的
    const reported = main.reported.filter((x) => !(injected && x.source === 'sync'));
    if (reported.length) problems.push(`界面上报了内部错误：${reported.map((x) => x.source).join(',')}`);
    if (getState().saving) problems.push('保存状态卡在“正在保存”');

    // ---- 最后保存，再从磁盘上读回来 ------------------------------------------
    if (!(await actions.saveFile())) problems.push('最后一次保存没有成功');
    await main.settle(60);
    if (vault.isDirty) problems.push('保存之后仍然显示有改动');
    const disk = await FileSession.open(main.env.file(), 'correct-horse-battery', main.env.env);
    try {
      for (const a of vault.states()) {
        if (vault.isBlankDraft(a.id)) {
          if (disk.vault.hasArticle(a.id)) problems.push(`空白草稿 ${a.id} 被写进了文件`);
          continue;
        }
        if (!disk.vault.hasArticle(a.id)) {
          problems.push(`文章 ${a.id} 没有写进文件`);
          continue;
        }
        if (JSON.stringify(disk.vault.getDoc(a.id)) !== JSON.stringify(vault.getDoc(a.id))) problems.push(`文章 ${a.id}：文件里的正文和内存里的不一样`);
        if (JSON.stringify(disk.vault.getNotes(a.id)) !== JSON.stringify(a.notes)) problems.push(`文章 ${a.id}：文件里的批注和内存里的不一样`);
        for (const image of docAssets(disk.vault.getDoc(a.id))) {
          try {
            await disk.readImage(image);
          } catch {
            problems.push(`文章 ${a.id} 用到的图片 ${image} 没有写进文件`);
          }
        }
        const onDisk = disk.vault.getMeta(a.id);
        if (onDisk.title !== a.title || onDisk.deletedAt !== a.deletedAt || onDisk.inherent !== a.inherent) {
          problems.push(`文章 ${a.id}：文件里的标题 / 回收站状态 / 固有时间和内存里的不一样`);
        }
      }
      if (disk.recoveryInfo) problems.push('刚保存完的文件，重新打开却提示有东西要恢复');
    } finally {
      await disk.close('keep');
    }
    return { problems, trace, log: main.log };
  } finally {
    W.__jpFuzzWriteDelay = 0;
    await rig.dispose();
  }
}

const SEEDS = Number(process.env.FUZZ_SEEDS ?? 20);
const START = Number(process.env.FUZZ_START ?? 1);
const STEPS = Number(process.env.FUZZ_STEPS ?? 50);
const ONLY = process.env.FUZZ_ONLY ? Number(process.env.FUZZ_ONLY) : null;

for (const mode of ['any', 'human', 'chaos'] as const) {
  it(
    `随机交错（${mode}）：${ONLY ? `种子 ${ONLY}` : `种子 ${START}–${START + SEEDS - 1}`}，每个 ${STEPS} 步`,
    async () => {
      const failures: string[] = [];
      for (let seed = ONLY ?? START; seed < (ONLY ? ONLY + 1 : START + SEEDS); seed++) {
        const res = await run(seed, mode, STEPS);
        if (ONLY) {
          console.log(res.trace.join('\n'));
          console.log('---- 线路 ----');
          console.log(res.log.join('\n'));
        }
        for (const p of res.problems) failures.push(`[${mode} 种子 ${seed}] ${p}`);
      }
      expect(failures).toEqual([]);
    },
    3_600_000,
  );
}
