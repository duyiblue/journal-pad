/**
 * 仓库克隆下来，npm install 之后就该能直接运行。
 *
 * Electron 的 npm 包只带一个下载程序，不再在安装时自动把本体下载好；没有本体，npm run dev 和 npm start 只会报
 * “Electron uninstall”。所以由我们在装完依赖时调用它（package.json 的 postinstall）。
 * 装过一次的电脑上看不出少了这一步，只能在这里核对。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

const ROOT = join(__dirname, '..', '..');
const read = <T>(path: string): T => JSON.parse(readFileSync(join(ROOT, path), 'utf8')) as T;

it('装依赖时会把 Electron 本体也装上', () => {
  const { scripts } = read<{ scripts: Record<string, string> }>('package.json');
  const electron = read<{ bin: Record<string, string> }>('node_modules/electron/package.json');
  expect(scripts.postinstall).toBe('install-electron');
  expect(Object.keys(electron.bin)).toContain('install-electron'); // 升级 Electron 之后，这个命令还在
});
