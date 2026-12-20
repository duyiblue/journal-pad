/**
 * 自带字体有三处要对得上：菜单里的名单（editor/fonts.ts）、带进应用的字体文件（styles/fonts.ts 导入的 npm 包）、
 * 随成品带着的许可文件（build/FONT-LICENSES.txt）。这里核对它们一致。
 * 字体确实画得出来由 tests/e2e/editing.e2e.ts 核对，成品里带没带由 scripts/verify-dist.mjs 核对。
 *
 * 这几条用不着假的主进程；放在这一层，是因为字体名单是界面的代码。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { BUNDLED_FONTS, choiceLabel, fontLabel, LOCAL_FONTS } from '../../src/renderer/src/editor/fonts';
import { catalog, LANGS, setLang } from '../../src/shared/i18n';

const ROOT = join(__dirname, '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

/** styles/fonts.ts 导入的样式表（'包名/文件.css'）。 */
const sheets = [...read('src/renderer/src/styles/fonts.ts').matchAll(/^import '(.+\.css)';$/gm)].map((m) => m[1]!);
const packageOf = (sheet: string): string => sheet.split('/').slice(0, 2).join('/');

/** 一个 font-family 值里的各个字体名。 */
const families = (value: string): string[] => value.split(',').map((name) => name.trim().replace(/^"|"$/g, ''));

afterEach(() => setLang('zh'));

describe('自带字体', () => {
  it('菜单里是这七款；名字随界面语言，工具栏按文档里的值认得出它们', () => {
    setLang('zh');
    expect(BUNDLED_FONTS.map((f) => fontLabel(f.value))).toEqual(['宋体', '黑体', '楷体', '仿宋', 'Times New Roman', 'Arial', 'Source Code Pro']);
    setLang('en');
    expect(BUNDLED_FONTS.map((f) => fontLabel(f.value))).toEqual(['Songti', 'Heiti', 'Kaiti', 'Fangsong', 'Times New Roman', 'Arial', 'Source Code Pro']);
  });

  it('自带的和本机的两组里没有重名的', () => {
    for (const lang of LANGS) {
      const labels = [...BUNDLED_FONTS, ...LOCAL_FONTS].map((f) => choiceLabel(f, catalog(lang)));
      expect(new Set(labels).size).toBe(labels.length);
    }
  });

  it('带进应用的每一款字体文件都有菜单项在用，每个菜单项都用着带进来的字体', () => {
    // 样式表里写的族名；“ Variable”后缀在打进应用时去掉（electron.vite.config.mts 的 bundledFontStyles）
    const shipped = new Set(
      sheets.flatMap((sheet) =>
        [...read(join('node_modules', sheet)).matchAll(/font-family: '([^']+)'/g)].map((m) => m[1]!.replace(/ Variable$/, '')),
      ),
    );
    const used = BUNDLED_FONTS.map((f) => families(f.value).filter((name) => shipped.has(name)));
    for (const names of used) expect(names.length).toBeGreaterThan(0);
    expect(new Set(used.flat())).toEqual(shipped);
  });

  it('许可文件列着每一个字体包和它的版本，打包时带上', () => {
    const pkg = JSON.parse(read('package.json')) as { devDependencies: Record<string, string> };
    const fontPackages = Object.keys(pkg.devDependencies).filter((name) => /^@(fontsource|fontsource-variable|free-fonts)\//.test(name));
    expect(new Set(sheets.map(packageOf))).toEqual(new Set(fontPackages));
    const licenses = read('build/FONT-LICENSES.txt');
    for (const name of fontPackages) expect(licenses).toContain(`npm package: ${name} ${pkg.devDependencies[name]}\n`);
    expect(licenses).toContain('SIL OPEN FONT LICENSE Version 1.1');
    expect(read('electron-builder.yml')).toContain('from: build/FONT-LICENSES.txt');
  });
});
