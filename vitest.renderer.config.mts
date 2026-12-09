import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * 界面逻辑的测试（tests/renderer）：真实的 actions / store / 编辑器控制器，对面是假的主进程。
 * 和 tests/unit 分开，是因为它们需要把 '@tiptap/core' 换成不挂载页面的版本，而且跑得慢一些。
 */
export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@tiptap\/core$/,
        replacement: fileURLToPath(new URL('./tests/renderer/headless-tiptap.ts', import.meta.url)),
      },
    ],
  },
  test: {
    include: ['tests/renderer/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/renderer/setup.ts'],
    testTimeout: 120_000,
    hookTimeout: 60_000,
  },
});
