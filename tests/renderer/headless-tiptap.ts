/**
 * 测试里顶替 '@tiptap/core' 的模块：就是原来的 @tiptap/core，只是 Editor 不挂到页面上。
 * 文档模型、命令、撤销历史、查找插件……全都是真的，只是没有 DOM 视图。
 */

import { Plugin } from '@tiptap/pm/state';
import * as real from '../../node_modules/@tiptap/core/dist/index.js';

export * from '../../node_modules/@tiptap/core/dist/index.js';

/** 插件能在一次改动后面接着改（appendTransaction）。两个插件互相触发、没完没了时，不等它吃光内存：接着改到一百次就报错。 */
const runaway = new Plugin<number>({
  state: {
    init: () => 0,
    apply(tr, count) {
      if (!tr.getMeta('appendedTransaction')) return 0;
      if (count === 100) throw new Error('插件没完没了地接着改文档');
      return count + 1;
    },
  },
});

export class Editor extends real.Editor {
  constructor(options: Partial<real.EditorOptions> = {}) {
    super({ ...options, element: null });
    // 挂到页面上的编辑器在创建视图时会装上全部插件；不挂载就要自己补上这一步。
    const self = this as unknown as { editorState: { reconfigure(config: { plugins: unknown[] }): unknown } };
    self.editorState = self.editorState.reconfigure({ plugins: [...this.extensionManager.plugins, runaway] }) as typeof self.editorState;
  }
}
