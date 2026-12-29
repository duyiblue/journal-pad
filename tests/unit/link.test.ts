/** 什么样的算网址，补成什么样，哪些能打开（shared/link.ts）。 */

import { describe, expect, it } from 'vitest';
import { isHref, openable, toHref } from '../../src/shared/link';

describe('链接的网址', () => {
  it('填的网址：没写开头的补上，别的原样留着，两头的空白不要', () => {
    const cases: [string, string | null][] = [
      ['https://example.com/a?b=1#c', 'https://example.com/a?b=1#c'],
      ['  http://example.com \n', 'http://example.com'],
      ['HTTPS://Example.com/X', 'HTTPS://Example.com/X'],
      ['https://zh.wikipedia.org/wiki/日记', 'https://zh.wikipedia.org/wiki/日记'],
      ['http://nas/photos', 'http://nas/photos'], // 写明了 http 的，家里的机器也算
      ['www.example.com', 'https://www.example.com'],
      ['example.com:8080/x', 'https://example.com:8080/x'],
      ['medium.com/@someone/post', 'https://medium.com/@someone/post'],
      ['me@example.com', 'mailto:me@example.com'],
      ['mailto:me@example.com', 'mailto:me@example.com'],
    ];
    for (const [input, href] of cases) expect(toHref(input), input).toBe(href);
  });

  it('不是网址的：空着、几个字、中间有空格、别的开头，都不算', () => {
    const wrong = ['', '  ', 'https://', 'mailto:', '日记', '看完了。真好', '...', 'localhost', 'a@b', 'https://example.com/a b', '【标题】 https://example.com', '链接:https://example.com'];
    for (const input of [...wrong, 'javascript:alert(1)', 'data:text/html,x', 'file:///etc/passwd', 'ftp://example.com', 'https//example.com']) {
      expect(toHref(input), input).toBeNull();
    }
  });

  it('选中的字本身就是网址，和只是勉强也能当网址，分得开', () => {
    for (const text of ['https://example.com', ' www.example.com ', 'me@example.com']) expect(isHref(text), text).toBe(true);
    for (const text of ['3.5', '说明.md', 'example.com', '这篇报道', '看 https://example.com', '@某人', '']) expect(isHref(text), text).toBe(false);
  });

  it('打开：只有网页和邮件地址；中文转义好', () => {
    expect(openable('https://example.com/日记')).toBe('https://example.com/%E6%97%A5%E8%AE%B0');
    expect(openable('mailto:me@example.com')).toBe('mailto:me@example.com');
    for (const href of ['', '日记', 'javascript:alert(1)', 'file:///etc/passwd', 'x-apple.systempreferences:', 'smb://nas/share']) expect(openable(href), href).toBeNull();
  });
});
