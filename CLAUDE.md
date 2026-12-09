# 日本（Journal Pad）

本地、加密、以“文章”为单位的桌面写作/日记编辑器。Electron + TypeScript + TipTap（ProseMirror）+ React。
界面有中文、英文两套（见下面“界面语言”）；注释、文档、测试名都用中文；和用户交流也用中文。

名字：中文“日本”（取自“日记本”），英文 Journal Pad，文件扩展名 `.jp`。代码里只从 `src/shared/brand.ts` 取名字和扩展名；
写不进代码的几处（`package.json`、`electron-builder.yml`、`index.html`）由 `tests/unit/naming.test.ts` 核对。

先读 `docs/ARCHITECTURE.md`（设计与理由）和 `docs/FILE_FORMAT.md`（磁盘格式）。

## 环境

这台机器没有全局的 Node；工具链在 `.toolchain/`（未纳入版本管理）。每个 shell 先执行：

```bash
source scripts/env.sh
```

## 常用命令

```bash
npm run typecheck   # 四个 tsconfig：node / web / e2e / rtest
npm test            # vitest 单元测试（约 2 秒）
npm run test:renderer  # 界面逻辑对着“假主进程”的测试，含随机交错测试（约 2 分钟）
npm run test:e2e    # 构建 + Playwright 驱动真实应用（约 4 分钟，会弹出窗口）
npm run build       # electron-vite → out/
npm run dist        # 打包到 dist/mac-arm64/日本.app
npm run test:dist   # 对打包后的成品做冒烟验证（先 dist；约 15 秒，会弹出窗口）
```

端到端测试跑的是 `out/` 里的构建产物：改了 `src/` 之后要先 `npm run build`（`test:e2e` 脚本已包含）。

## 必须守住的不变式

- **文章内容的真身在主进程**（`src/main/vault.ts` 的 saved / working 两份状态）。界面只是视图；编辑器里看到的必须等于主进程里的内容（最多滞后一次同步）。
- **列表里高亮的、标题框里的、编辑器里的，任何时刻都是同一篇**（`store.currentId === controller.articleId`）。切换文章只走 `actions.selectArticle`；内容还在路上时屏幕完整地停在原来那篇。同步失败的内容不能悄悄丢，也不能在它没交出去时报“已保存”。
- **只读的文章谁也改不了**（回收站、降级只读）：会改正文的命令都要过 `EditorController` 的 `canEdit`。
- **会让屏幕上的内容作废的操作，做完之前不能留着能打字、能切换的界面**：删除冻结那一篇（`removing`）；
  “放弃未保存的修改”锁住整个页面（`store.busy`），先等进行中的保存有结果（没存成就什么都不放弃），
  在主进程里也和保存排同一条队（`FileSession.revert()`）。
- **确认框问的是提问那一刻的局面**：询问框开着时菜单命令不执行、关闭 / 退出作罢（`dialogs.ts` 的 `isAsking`）；
  确认之后要动的对象按当时的样子重新核对（永久删除只删此刻还在回收站里的：`Vault.purgeTrashed`）。
- **只要有修改还没交到主进程，界面就不能显示“已保存”**，不管那篇文章在不在屏幕上（`derive.ts` 的 `saveStatus`）。
- **对话框是模态的**，背景 `inert`；对某篇文章动手之前先核对屏幕上正是它。这几条界面规矩见 `docs/ARCHITECTURE.md` 第 6 节。
- **只有用户按保存才写 `.jp` 文件**。未保存的改动只进恢复日志（应用数据目录，加密）。不保存就关闭 = 文件保持上次保存的样子。
- **写文件永远走 `writeFileAtomic`**，并且先 `prepareSave()`、落盘成功后才 `commit()`。
- **磁盘上不能出现任何明文内容**：文件、恢复日志、备份都加密；`config.json` 和日志里不能有标题、正文、标签名、密码。日志只记错误类别和调用栈，不记 `error.message`。
- **不联网**：不要引入会发请求的依赖或功能；渲染进程保持沙箱 + CSP。
- 改磁盘格式要同步改 `docs/FILE_FORMAT.md` 和 `tools/decrypt.py`（`tests/unit/interop.test.ts` 会用它交叉验证）；旧版软件读了会丢信息的改动必须提高版本号。
- 密码学只用 Node 内置 `crypto`，不自己实现算法，不加原生模块。

## 界面语言

- **界面上的每一句话都写在 `src/shared/i18n/` 里，中文（`zh.ts`，底本）和英文（`en.ts`）两套都要写**；类型要求两边逐项对应，
  `tests/unit/i18n.test.ts` 还会扫一遍 `src`，不许有漏在文案表外面的中文。设计见 `docs/ARCHITECTURE.md` 第 7 节。
- 组件里用 `useT()`（`memo` 过的组件也要自己调用），别处用 `t()`。状态里存“是哪一句”（例如 `busy: 'reverting'`），不存文字。
- 用户写的东西（标题、类别、标签名）不翻译；文件名、标题这类内容不要拼进带 `**`、`[[ ]]` 标记的文案。
- 选定的语言是本机设置（`config.json` 的 `language`），不进 `.jp` 文件；换语言只走主进程的 `applyLanguage`。

## 测试约定

- 存储/模型层的改动必须有单元测试；用户可见的流程必须有端到端测试。
- 界面逻辑里和“先后顺序”有关的改动（切换文章、同步、保存、删除）必须在 `tests/renderer/` 里有测试：那里可以把主进程的某次回复卡住再放行（`tests/renderer/harness.ts`），也可以把“写文件”这一步扣住或弄失败（`tests/renderer/save-race.test.ts`）。改完再多跑一些随机交错：`FUZZ_SEEDS=200 npm run test:renderer -- fuzz`；失败的种子用 `FUZZ_ONLY=<种子>` 重放。
- 改了 `Vault`（尤其是“有改动”标记、空白草稿、保存 / 放弃 / 恢复日志）之后多跑一些模型测试：`VAULT_SEEDS=4000 VAULT_STEPS=200 npx vitest run tests/unit/vault-model.test.ts`；失败的种子用 `VAULT_ONLY=<种子>` 重放。
- 端到端测试的 `launch()` 默认这台“电脑”已经选好了中文（预先写一份 `config.json`），现有测试都按中文界面写；
  要测第一次打开时的语言选择页用 `launch({ language: null })`，要直接从英文界面开始用 `launch({ language: 'en' })`。
- 测试模式（`JOURNAL_PAD_TEST=1`）下原生对话框不弹出，而是从 `globalThis.__journalPadTest` 的队列取答案；队列为空时等同于“取消”（`holdMessages(true)` 之后改为一直等到有答案，用来模拟“对话框还开着”）。见 `tests/e2e/helpers.ts`。
- 源码里不要写不可见字符或 `\uXXXX` 形式的特殊字符，用 `String.fromCharCode(0x…)`。
