/**
 * 界面自己的文件怎样认（src/main/app/page.ts）：软件放在什么名字的文件夹里都认得出自己的，别处的一概不认。
 * 真的从这样的文件夹里启动软件，见 tests/e2e/smoke.e2e.ts。
 */

import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isFileIn } from '../../src/main/app/page';

describe('认出界面自己的文件', () => {
  it('软件放在什么名字的文件夹里都行', () => {
    const names = ['普通', '带 空格 (1)', '[归档]', '~旧的', '100% 完成', '%20', 'a\\b', 'C# 项目', '什么?', "it's & {x}^|`\"<y>", 'a:b;c=d,e+f!$@*', '表情😀'];
    for (const name of names) {
      const dir = `/软件/${name}/out/renderer`;
      expect(isFileIn(dir, pathToFileURL(`${dir}/assets/字体.woff2`).href), name).toBe(true);
    }
  });

  it('同一个文件的网址换一种写法，照样认得', () => {
    const dir = '/软件/[归档] ~旧的/out/renderer';
    const node = pathToFileURL(`${dir}/index.html`).href;
    const chromium = new URL(`file://${dir}/index.html`).href; // 和 Chromium 一样：方括号、波浪号原样留着
    expect(node).not.toBe(chromium);
    for (const url of [node, chromium, `${chromium}?a=1#b`]) expect(isFileIn(dir, url), url).toBe(true);
  });

  it('别处的文件、不是本机文件的网址，一概不认', () => {
    const dir = '/软件/out/renderer';
    const elsewhere = [
      'file:///etc/passwd',
      'file:///软件/out/main/index.js',
      'file:///软件/out/renderer-2/index.html', // 名字的开头一样，是另一个文件夹
      'file:///软件/out/renderer/../main/index.js',
      'file:///软件/out/renderer/%2e%2e/main/index.js',
      'file:///软件/out/renderer/..%2Fmain/index.js',
      'file:///软件/out/renderer/%',
      'file://别的电脑/软件/out/renderer/index.html',
      'https://example.com/软件/out/renderer/index.html',
      '/软件/out/renderer/index.html',
      '',
    ];
    for (const url of elsewhere) expect(isFileIn(dir, url), url).toBe(false);
  });
});
