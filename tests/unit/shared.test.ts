import { describe, expect, it } from 'vitest';
import { searchVault } from '../../src/main/search';
import { Vault } from '../../src/main/vault';
import { compileQuery, countMatches, findAll, makeSnippet, MAX_QUERY_LENGTH } from '../../src/shared/search';
import { countText, DEFAULT_ALIGN, describeText, docToLines, docToText, EMPTY_DOC, hasContent, makeExcerpt } from '../../src/shared/text';
import {
  addDays,
  addMonths,
  formatStampCompact,
  formatStampDate,
  inputValueToStamp,
  isValidStamp,
  monthGrid,
  stampToInputValue,
  stampWeekday,
  toLocalStamp,
} from '../../src/shared/time';
import type { DocJson } from '../../src/shared/types';
import { doc } from './helpers';

describe('字数统计', () => {
  it('中文按字、西文按词', () => {
    expect(countText('').words).toBe(0);
    expect(countText('你好世界').words).toBe(4);
    expect(countText('Hello world').words).toBe(2);
    expect(countText('你好，world。').words).toBe(5);
    expect(countText('今天学了 TypeScript 和 React 18').words).toBe(8);
    expect(countText('  多个   空格\n\n和换行\t ').words).toBe(7);
    expect(countText("don't stop-believing").words).toBe(2);
    expect(countText('3.14 是圆周率').words).toBe(5);
  });

  it('字符数不计空白；代理对算一个字符', () => {
    expect(countText('a b\nc').chars).toBe(3);
    expect(countText('你 好').chars).toBe(2);
    expect(countText('𠮷野家').chars).toBe(3); // 𠮷 在扩展 B 区
    expect(countText('𠮷野家').words).toBe(3);
    expect(countText('😀😀').chars).toBe(2);
    expect(countText('全角　空格').chars).toBe(4);
  });

  it('日文、韩文也按字计', () => {
    expect(countText('こんにちは').words).toBe(5);
    expect(countText('안녕하세요').words).toBe(5);
  });

  it('字数分成汉字、标点、单词、数字、其他文字五样', () => {
    const parts = (text: string): number[] => {
      const s = countText(text);
      expect(s.words, text).toBe(s.han + s.punct + s.latin + s.numbers + s.other);
      return [s.han, s.punct, s.latin, s.numbers, s.other];
    };
    expect(parts('今天学了 TypeScript 和 React 18。')).toEqual([5, 1, 2, 1, 0]);
    expect(parts('3.14 约等于 50% 的 A4 纸')).toEqual([5, 0, 1, 2, 0]);
    expect(parts('人々は「こんにちは」と言う！ＯＫ')).toEqual([3, 3, 0, 0, 10]);
    expect(parts('a - b 😀😀')).toEqual([0, 2, 2, 0, 0]);
  });

  it('中文标点每个算 1 字，……和——各算 2；外文行里的引号、破折号跟着单词走', () => {
    expect(countText('“等等……”他说。')).toMatchObject({ words: 9, punct: 5 });
    expect(countText('“走吧。”——他转身就走。')).toMatchObject({ words: 13, punct: 6 });
    expect(countText('“……”')).toMatchObject({ words: 4, punct: 4 });
    expect(countText('他说“Hello”，然后走了。')).toMatchObject({ words: 11, punct: 4, latin: 1 });
    expect(countText('这件事don’t panic就好')).toMatchObject({ words: 7, punct: 0, latin: 2 });
    expect(countText('“Hello,” she said — don’t stop…')).toMatchObject({ words: 6, punct: 1, latin: 5 });
    // 一行一行分开看
    expect(countText('“你好”\n“Hello”')).toMatchObject({ words: 5, punct: 2, latin: 1 });
  });

  it('只有汉字和中文标点时，字数等于字符数', () => {
    const pool = [...'今天下了雪〇々，。！？、：；（）《》「」“”‘’…—· 　'];
    let seed = 20261214;
    const pick = (n: number): number => (seed = (seed * 1664525 + 1013904223) >>> 0) % n;
    for (let i = 0; i < 300; i++) {
      const text = Array.from({ length: pick(40) }, () => pool[pick(pool.length)]).join('');
      const s = countText(text);
      expect(s.words, text).toBe(s.chars);
      expect(s.chars + s.spaces, text).toBe([...text].length);
    }
  });

  it('计空白的字符数：空格、全角空格、制表符算；换行、看不见的字符、引用的占位符不算', () => {
    const invisible = String.fromCharCode(0x200b, 0xfeff, 0xfffc);
    expect(countText(`你 好　吗\t？\n${invisible}是`)).toMatchObject({ chars: 5, spaces: 3 });
  });

  it('段落和句子：空段落不算，段内换行不另起一段；只有标点的不算一句', () => {
    const blocks = ['今天下雪了。晚上读书！真的吗？', '', ' 　', '没有句号的一行\n换行之后又一句。', '“……”', '他说：“你好。”然后走了。'];
    expect(describeText(blocks)).toEqual({ ...countText(blocks.join('\n')), paragraphs: 4, sentences: 7 });
    expect(describeText([''])).toMatchObject({ words: 0, paragraphs: 0, sentences: 0 });
  });
});

describe('文档 → 纯文本', () => {
  const rich: DocJson = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '普通' },
          { type: 'text', text: '加粗', marks: [{ type: 'bold' }] },
          { type: 'hardBreak' },
          { type: 'text', text: '换行后' },
        ],
      },
      { type: 'paragraph' },
      { type: 'horizontalRule' },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '第一项' }] }] },
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: '第二项' }] },
              {
                type: 'orderedList',
                content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: '嵌套' }] }] }],
              },
            ],
          },
        ],
      },
    ],
  };

  it('每个文本块一行，格式标记不影响文本；横线不是文字，不占一行', () => {
    expect(docToLines(rich)).toEqual(['普通加粗\n换行后', '', '第一项', '第二项', '嵌套']);
    expect(docToText(rich)).toBe('普通加粗\n换行后\n\n第一项\n第二项\n嵌套');
  });

  it('聊天记录：对方的名字、每条消息、题注各是一行；谁说的、什么时候说的都不算文字', () => {
    const line = (type: string, text: string, attrs?: Record<string, unknown>): DocJson => ({ type, ...(attrs && { attrs }), content: [{ type: 'text', text }] });
    const chat: DocJson = {
      type: 'figure',
      content: [
        { type: 'chat', content: [line('chatName', '小林'), line('chatMessage', '到了吗', { side: 'them', time: '2026-12-05T18:30:00' }), line('chatMessage', '还有两站', { side: 'me', time: null })] },
        line('caption', '约饭'),
      ],
    };
    expect(docToLines({ type: 'doc', content: [chat] })).toEqual(['小林', '到了吗', '还有两站', '约饭']);
  });

  it('空文档与异常输入', () => {
    expect(hasContent(doc())).toBe(false);
    expect(hasContent(doc('', '  '))).toBe(false);
    expect(hasContent(doc('x'))).toBe(true);
    expect(docToText(null)).toBe('');
    expect(docToText({ type: 'doc' })).toBe('');
  });

  it('摘要压缩空白并截断', () => {
    expect(makeExcerpt('  第一行\n\n  第二行   尾巴 ')).toBe('第一行 第二行 尾巴');
    expect(makeExcerpt('字'.repeat(500), 10)).toBe('字'.repeat(10));
  });

  it('引用（行内对象）占一个占位符：和前后的文字在同一行；不计字数，摘要和检索片段里只留一个空当，被引的那段话检索不到', () => {
    const cite = { type: 'citation', attrs: { target: 'abc', quote: '被引的那段话', before: '前', after: '后', show: 'date', paren: true } };
    const cited: DocJson = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '见' }, cite, { type: 'text', text: '那一篇里的关键词' }] }],
    };
    const obj = String.fromCharCode(0xfffc);
    const text = docToText(cited);
    expect(docToLines(cited)).toEqual([`见${obj}那一篇里的关键词`]);
    expect(countText(text)).toMatchObject({ words: 9, chars: 9 });
    expect(makeExcerpt(text)).toBe('见 那一篇里的关键词');
    // 只有一处引用的正文不是空的
    expect(hasContent({ type: 'doc', content: [{ type: 'paragraph', content: [cite] }] })).toBe(true);

    const v = Vault.createEmpty(0);
    const cat = v.addCategory('日记', 0).id;
    const a = v.createArticle({ categoryId: cat, doc: cited }, 1);
    expect(v.getMeta(a.id)).toMatchObject({ words: 9, chars: 9, excerpt: '见 那一篇里的关键词' });
    const hit = searchVault(v, { query: '关键词', options: {} }).hits[0]!;
    expect(hit.snippet!.text).toBe('见 那一篇里的关键词');
    expect(hit.snippet!.text.slice(hit.snippet!.range[0], hit.snippet!.range[1])).toBe('关键词');
    expect(searchVault(v, { query: '被引的那段话', options: {} }).hits).toEqual([]);
  });
});

describe('段落的对齐方式', () => {
  it('新建文档的第一段用默认对齐状态', () => {
    expect(EMPTY_DOC.content).toEqual([{ type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN } }]);
  });
});

describe('精确检索', () => {
  const all = (text: string, q: string, o = {}): [number, number][] => findAll(text, compileQuery(q, o)!);

  it('字面量匹配，特殊字符不被当成正则', () => {
    expect(all('a.b a+b a*b (x) [y] $5 ^ \\ {1}', '.')).toEqual([[1, 2]]);
    expect(all('1+1=2, (1+1)*2=4', '1+1')).toEqual([
      [0, 3],
      [8, 11],
    ]);
    expect(all('价格是 $5.00', '$5.00')).toEqual([[4, 9]]);
    expect(all('路径 C:\\Users\\me', '\\Users')).toEqual([[5, 11]]);
    expect(all('a-b-c', '-')).toEqual([
      [1, 2],
      [3, 4],
    ]);
    expect(compileQuery('')).toBeNull();
  });

  it('中文是子串匹配，连续出现不重叠', () => {
    expect(all('我爱北京天安门，天安门上太阳升', '天安门')).toEqual([
      [4, 7],
      [8, 11],
    ]);
    expect(all('哈哈哈哈哈', '哈哈')).toEqual([
      [0, 2],
      [2, 4],
    ]);
    expect(all('没有这个词', '爱情')).toEqual([]);
  });

  it('默认不区分大小写，可以打开区分', () => {
    expect(all('Apple apple APPLE', 'apple').length).toBe(3);
    expect(all('Apple apple APPLE', 'apple', { caseSensitive: true })).toEqual([[6, 11]]);
  });

  it('全字匹配只约束西文单词，中文两侧不受限', () => {
    expect(all('art party start art.', 'art', { wholeWord: true })).toEqual([
      [0, 3],
      [16, 19],
    ]);
    expect(all('我的art作品 smart', 'art', { wholeWord: true })).toEqual([[2, 5]]);
    expect(all('一生的爱情故事', '爱情', { wholeWord: true })).toEqual([[3, 5]]);
    expect(all('v2 v20 v2.1', 'v2', { wholeWord: true })).toEqual([
      [0, 2],
      [7, 9],
    ]);
  });

  it('计数与上限', () => {
    const re = compileQuery('的')!;
    expect(countMatches('的'.repeat(50), re)).toBe(50);
    expect(countMatches('的'.repeat(50), re, 10)).toBe(10);
    expect(countMatches('', re)).toBe(0);
  });

  it('摘要片段：不跨行，标出匹配位置', () => {
    const text = '第一行不相关\n' + '前'.repeat(30) + '关键词' + '后'.repeat(60) + '\n第三行';
    const start = text.indexOf('关键词');
    const s = makeSnippet(text, [start, start + 3]);
    expect(s.text.startsWith('…')).toBe(true);
    expect(s.text.endsWith('…')).toBe(true);
    expect(s.text.includes('\n')).toBe(false);
    expect(s.text.slice(s.range[0], s.range[1])).toBe('关键词');

    const short = makeSnippet('  开头就是关键词', [6, 9]);
    expect(short.text).toBe('开头就是关键词');
    expect(short.text.slice(short.range[0], short.range[1])).toBe('关键词');
  });

  it('跨文章检索：标题和正文都搜，回收站默认不搜', () => {
    const v = Vault.createEmpty(0);
    const cat = v.addCategory('日记', 0).id;
    const a = v.createArticle({ categoryId: cat, title: '关于爱情', doc: doc('爱情是什么？', '没人说得清爱情。') }, 1);
    const b = v.createArticle({ categoryId: cat, title: '工作', doc: doc('今天加班。') }, 2);
    const c = v.createArticle({ categoryId: cat, title: '旧事', doc: doc('那时候的爱情') }, 3);
    v.trash([c.id], 4);

    const r = searchVault(v, { query: '爱情', options: {} });
    expect(r.hits.map((h) => h.id)).toEqual([a.id]);
    expect(r.hits[0]).toMatchObject({ count: 2, titleRanges: [[2, 4]] });
    expect(r.hits[0]!.snippet!.text).toContain('爱情是什么');

    expect(searchVault(v, { query: '爱情', options: {}, includeTrash: true }).hits.length).toBe(2);
    expect(searchVault(v, { query: '加班', options: {} }).hits.map((h) => h.id)).toEqual([b.id]);
    expect(searchVault(v, { query: '工作', options: {} }).hits[0]).toMatchObject({ id: b.id, count: 0, snippet: null });
    expect(searchVault(v, { query: '', options: {} }).hits).toEqual([]);

    // 编辑之后立刻能搜到新内容
    v.updateArticle(b.id, { doc: doc('今天加班。', '突然想到爱情。') }, 5);
    expect(searchVault(v, { query: '爱情', options: {} }).hits.length).toBe(2);
  });

  it('检索词有个上限：正好那么长的照常找；再长的一概找不到，不截短了去找（也不会编不成正则、报错）', () => {
    const long = '日'.repeat(MAX_QUERY_LENGTH - 1);
    expect(all(`${long}甲 ${long}乙`, `${long}乙`)).toEqual([[MAX_QUERY_LENGTH + 1, 2 * MAX_QUERY_LENGTH + 1]]);
    expect(compileQuery(`${long}甲乙`)).toBeNull();
    expect(compileQuery('今'.repeat(40_000))).toBeNull();
    const v = Vault.createEmpty(0);
    const cat = v.addCategory('日记', 0).id;
    const a = v.createArticle({ categoryId: cat, title: '甲', doc: doc(`日${long}甲`) }, 1);
    v.createArticle({ categoryId: cat, title: '乙', doc: doc(`日${long}乙`) }, 2);
    expect(searchVault(v, { query: `${long}甲`, options: {} }).hits.map((h) => h.id)).toEqual([a.id]);
    expect(searchVault(v, { query: `日${long}甲`, options: {} }).hits).toEqual([]); // 截成前 500 个字的话，两篇都“搜到”了
  });
});

describe('固有时间', () => {
  it('合法性检查', () => {
    expect(isValidStamp('2026-12-08T21:30:00')).toBe(true);
    expect(isValidStamp('2024-02-29T00:00:00')).toBe(true);
    expect(isValidStamp('2026-02-29T00:00:00')).toBe(false);
    expect(isValidStamp('2026-13-01T00:00:00')).toBe(false);
    expect(isValidStamp('2026-12-08T24:00:00')).toBe(false);
    expect(isValidStamp('2026-12-08 21:30:00')).toBe(false);
    expect(isValidStamp('2026-12-08')).toBe(false);
    expect(isValidStamp(12345)).toBe(false);
  });

  it('与物理时间、输入框的互转', () => {
    const ms = new Date(2026, 11, 8, 21, 30, 5).getTime();
    expect(toLocalStamp(ms)).toBe('2026-12-08T21:30:05');
    expect(stampToInputValue('2026-12-08T21:30:05')).toBe('2026-12-08T21:30');
    expect(inputValueToStamp('2026-12-05T08:15')).toBe('2026-12-05T08:15:00');
    expect(inputValueToStamp('2026-12-08T21:30', '2026-12-08T21:30:05')).toBe('2026-12-08T21:30:05');
    expect(inputValueToStamp('')).toBeNull();
    expect(inputValueToStamp('2026-02-31T08:15')).toBeNull();
    expect(inputValueToStamp('12026-02-01T08:15')).toBeNull();
  });

  it('往前、往后数日子和月份：跨月、跨年、闰年都对；那个月没有这一天，就是它的最后一天', () => {
    expect(addDays('2026-12-28', 0)).toBe('2026-12-28');
    expect(addDays('2026-12-28', 7)).toBe('2027-01-04');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
    expect(addDays('2024-03-01', -1)).toBe('2024-02-29');
    expect(addMonths('2026-12-28', 1)).toBe('2027-01-28');
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28');
    expect(addMonths('2026-01-31', -1)).toBe('2025-12-31');
    expect(addMonths('2024-02-29', 12)).toBe('2025-02-28');
    expect(addMonths('2026-12-01', -144)).toBe('2014-12-01');
    // 只有公元 1 年到 9999 年：固有时间写不下别的
    expect(addDays('0001-01-01', -1)).toBeNull();
    expect(addDays('9999-12-31', 1)).toBeNull();
    expect(addMonths('0001-01-15', -1)).toBeNull();
    expect(addMonths('9999-12-15', 1)).toBeNull();
    expect(addMonths('0099-12-31', 2)).toBe('0100-02-28');
  });

  it('一个月的日历：六个星期接连不断，从周一或周日排起，1 号在它那个星期里', () => {
    for (const weekStart of [0, 1]) {
      for (const month of ['2026-12', '2026-02', '2024-02', '2027-01', '2021-02']) {
        const grid = monthGrid(month, weekStart);
        expect(grid).toHaveLength(42);
        expect(new Date(`${grid[0]}T00:00:00Z`).getUTCDay(), `${month} 从周 ${weekStart} 排起`).toBe(weekStart);
        grid.forEach((day, i) => expect(day).toBe(addDays(grid[0]!, i)));
        expect(grid.slice(0, 7)).toContain(`${month}-01`);
        expect(grid).toContain(addDays(addMonths(`${month}-01`, 1)!, -1)); // 月底也在里面
      }
    }
    expect(monthGrid('2026-12', 1).slice(0, 2)).toEqual(['2026-11-30', '2026-12-01']);
    expect(monthGrid('2026-12', 0).slice(0, 3)).toEqual(['2026-11-29', '2026-11-30', '2026-12-01']);
    // 最前、最后一个月：外面的格子空着
    expect(monthGrid('0001-01', 0).slice(0, 2)).toEqual([null, '0001-01-01']);
    expect(monthGrid('9999-12', 1).filter((day) => day === null)).toHaveLength(9);
  });

  it('格式化与星期（与时区无关）', () => {
    expect(stampWeekday('2026-12-08T00:00:00')).toBe('周二');
    expect(stampWeekday('2000-01-01T23:59:59')).toBe('周六');
    expect(formatStampDate('2026-12-08T21:30:00')).toBe('2026年12月8日 周二');
    expect(formatStampCompact('2026-12-08T21:30:00')).toBe('2026-12-08 21:30');
    expect(formatStampCompact('2026-12-08T21:30:00', false)).toBe('2026-12-08');
  });

  it('字符串顺序就是时间顺序', () => {
    const stamps = ['2026-12-08T21:30:00', '2025-01-01T00:00:00', '2026-02-03T04:05:06', '2026-12-08T09:00:00'];
    const sorted = [...stamps].sort();
    expect(sorted).toEqual(['2025-01-01T00:00:00', '2026-02-03T04:05:06', '2026-12-08T09:00:00', '2026-12-08T21:30:00']);
  });
});
