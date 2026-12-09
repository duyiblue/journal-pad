/**
 * 软件的名字还写在几处没法引用代码常量的配置里。这里核对它们和 src/shared/brand.ts 一致，
 * 免得以后改名时漏掉一处（打包出来的成品另由 scripts/verify-dist.mjs 核对）。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { APP_NAME, APP_NAME_EN, FILE_EXTENSION } from '../../src/shared/brand';

const ROOT = join(__dirname, '..', '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');

/** electron-builder.yml 里某个键的所有取值（这个文件只用到 `key: value` 这种简单写法）。 */
function yamlValues(key: string): string[] {
  return [...read('electron-builder.yml').matchAll(new RegExp(`^\\s*(?:- )?${key}:\\s*(.*?)\\s*$`, 'gm'))].map((m) => m[1]!);
}

/** 英文名的两种写法：包名 journal-pad、应用标识里的 journalpad。 */
const kebab = APP_NAME_EN.toLowerCase().replace(/\s+/g, '-');
const compact = APP_NAME_EN.toLowerCase().replace(/\s+/g, '');

describe('名字处处一致', () => {
  it('package.json / package-lock.json', () => {
    const pkg = JSON.parse(read('package.json')) as { name: string; productName: string; description: string };
    // Electron 拿 productName 当应用名：菜单栏、应用数据目录的名字都是它。
    expect(pkg.productName).toBe(APP_NAME);
    expect(pkg.name).toBe(kebab);
    expect(pkg.description.startsWith(`${APP_NAME}（${APP_NAME_EN}）`)).toBe(true);
    const lock = JSON.parse(read('package-lock.json')) as { name: string; packages: Record<string, { name?: string }> };
    expect(lock.name).toBe(kebab);
    expect(lock.packages['']!.name).toBe(kebab);
  });

  it('electron-builder.yml（打包配置）', () => {
    expect(yamlValues('appId')).toEqual([`app.${compact}.editor`]);
    expect(yamlValues('productName')).toEqual([APP_NAME]);
    expect(yamlValues('CFBundleDisplayName')).toEqual([APP_NAME]);
    expect(yamlValues('title')).toEqual([APP_NAME]); // 安装盘（dmg）的标题
    expect(yamlValues('copyright')[0]!.startsWith(`${APP_NAME}（${APP_NAME_EN}）`)).toBe(true);
    // 文件关联：扩展名，以及访达里“种类”一栏显示的名字
    expect(yamlValues('ext')).toEqual([FILE_EXTENSION]);
    expect(yamlValues('name')).toEqual([`${APP_NAME}文件`]);
    expect(yamlValues('description')).toEqual([`${APP_NAME}加密文件`]);
  });

  it('页面标题', () => {
    expect(read('src/renderer/index.html')).toContain(`<title>${APP_NAME}</title>`);
  });
});
