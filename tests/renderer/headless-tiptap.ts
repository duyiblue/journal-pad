/**
 * 测试里顶替 '@tiptap/core' 的模块：就是原来的 @tiptap/core，只是 Editor 不挂到页面上。
 * 文档模型、命令、撤销历史、查找插件……全都是真的，只是没有 DOM 视图。
 */

import * as real from '../../node_modules/@tiptap/core/dist/index.js';

export * from '../../node_modules/@tiptap/core/dist/index.js';

export class Editor extends real.Editor {
  constructor(options: Partial<real.EditorOptions> = {}) {
    super({ ...options, element: null });
    // 挂到页面上的编辑器在创建视图时会装上全部插件；不挂载就要自己补上这一步。
    const self = this as unknown as { editorState: { reconfigure(config: { plugins: unknown[] }): unknown } };
    self.editorState = self.editorState.reconfigure({ plugins: this.extensionManager.plugins }) as typeof self.editorState;
  }
}
