/**
 * 不是测试，而是一个小工具：生成一个包含大量文章的示例文件，用来检验大文件下的性能。
 * 只有设置了环境变量才会运行：
 *
 *   JOURNAL_PAD_GEN_OUT=/path/to/big.jp JOURNAL_PAD_GEN_COUNT=10000 npx vitest run tests/unit/generate.test.ts
 *
 * 生成的文件密码是 correct-horse-battery。密钥派生默认用测试强度（很快）；
 * 加上 JOURNAL_PAD_GEN_KDF=default 则和正式软件新建的文件一样（N = 2^18）。
 * 内容默认是中文的；加上 JOURNAL_PAD_GEN_LANG=en 则是英文的。
 */

import { describe, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { DEFAULT_ALIGN } from '../../src/shared/text';
import { toLocalStamp } from '../../src/shared/time';
import type { DocJson } from '../../src/shared/types';
import { FAST_KDF } from './helpers';

const out = process.env.JOURNAL_PAD_GEN_OUT;
const count = Number(process.env.JOURNAL_PAD_GEN_COUNT ?? 10000);

const CHINESE = {
  sentences: [
    '今天起得很早，窗外还是灰蒙蒙的一片。',
    '上午把拖了很久的报告写完了，心里轻松了不少。',
    '中午和朋友去吃了一家新开的面馆，味道意外地好。',
    '下午开了一个很长的会，大家各执一词，最后也没有结论。',
    '回家的路上下起了雨，没有带伞，索性慢慢走回去。',
    '晚上读了几十页书，书里有一句话让我想了很久。',
    '人大概就是这样，一边怀疑，一边继续往前走。',
    '给家里打了个电话，妈妈说一切都好，让我别惦记。',
    '最近总觉得时间过得很快，一个星期一眨眼就过去了。',
    '想起很多年前的一个夏天，那时候我们什么都不怕。',
    'I wrote some code today and fixed a stubborn bug in the parser.',
    '周末打算去郊外走走，已经很久没有好好看过山了。',
    '理财这件事，说到底是和自己的欲望相处。',
    '有些话当时没有说出口，后来就再也没有机会说了。',
    '把房间彻底收拾了一遍，扔掉了很多用不上的东西。',
  ],
  tags: ['学校', '工作', '爱情', '政治', '理财', '价值观', '旅游', '读书', '家人', '健康'],
  categories: ['日记', '随感', '事件', '报告'],
  titles: ['的一天', '随想', '记事', '小结', '夜读'],
  needle: '这里藏着一个独一无二的词：紫电青霜。',
};
const ENGLISH: typeof CHINESE = {
  sentences: [
    'Up early today; it was still grey outside the window. ',
    'Finally finished the report I had been putting off, and felt a good deal lighter. ',
    'Had lunch with a friend at a new noodle place that turned out surprisingly good. ',
    'A very long meeting in the afternoon, with everyone holding their ground and nothing decided. ',
    'It started to rain on the way home, and with no umbrella I simply walked back slowly. ',
    'Read a few dozen pages in the evening and kept thinking about one sentence. ',
    'Called home; everyone is well, and I am not to worry. ',
    'Time seems to go so fast lately: a week is over before I notice. ',
    'Remembered a summer many years ago, when we were not afraid of anything. ',
    'Planning a walk in the hills this weekend. ',
  ],
  tags: ['school', 'work', 'love', 'money', 'values', 'travel', 'reading', 'family', 'health'],
  categories: ['Diary', 'Thoughts', 'Events', 'Reports'],
  titles: ['A Day', 'Thoughts', 'Notes', 'Summary', 'Night Reading'],
  needle: 'Somewhere in here hides a word used only once: petrichor. ',
};
const TEXT = process.env.JOURNAL_PAD_GEN_LANG === 'en' ? ENGLISH : CHINESE;

// 固定种子的伪随机数，保证每次生成的内容一样
let seed = 20261208;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0x100000000;
}
function pick<T>(list: readonly T[]): T {
  return list[Math.floor(rand() * list.length)]!;
}

/** 第 i 篇的正文。cited：第一段末尾引用的那篇。 */
function makeDoc(i: number, cited: string | undefined): DocJson {
  const paragraphs = 2 + Math.floor(rand() * 7);
  const content: DocJson[] = [];
  for (let p = 0; p < paragraphs; p++) {
    const n = 2 + Math.floor(rand() * 6);
    let text = '';
    for (let k = 0; k < n; k++) text += pick(TEXT.sentences);
    const node: DocJson = { type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text }] };
    if (p === 0 && i % 5 === 0) {
      node.content = [
        { type: 'text', text: text.slice(0, 6), marks: [{ type: 'bold' }] },
        { type: 'text', text: text.slice(6) },
      ];
    }
    if (p === 0 && cited) node.content!.push({ type: 'citation', attrs: { target: cited, quote: null, before: '', after: '', show: 'date', paren: true } });
    content.push(node);
  }
  if (i === 7777) content.push({ type: 'paragraph', attrs: { textAlign: DEFAULT_ALIGN }, content: [{ type: 'text', text: TEXT.needle }] });
  return { type: 'doc', content };
}

describe.skipIf(!out)('生成大文件', () => {
  it(`写入 ${count} 篇文章`, async () => {
    const now = Date.now();
    const kdf = process.env.JOURNAL_PAD_GEN_KDF === 'default' ? undefined : FAST_KDF;
    const env = { recoveryDir: `${out}.tmp-recovery`, backupRoot: `${out}.tmp-backups`, appVersion: 'gen', kdf };
    const s = await FileSession.create(out!, 'correct-horse-battery', env);
    const cats = TEXT.categories.map((c) => s.vault.addCategory(c, now).id);
    const tags = TEXT.tags.map((t) => s.vault.addTag(t, now).id);
    const span = 20 * 365 * 86400_000; // 分布在过去二十年
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const when = now - Math.floor((1 - i / count) * span);
      const tagIds = tags.filter(() => rand() < 0.18);
      // 三篇里有一篇引用一篇更早的：越早的被引得越多，最早的几篇特别多，大多数只有一两次
      const cited = i % 3 === 1 ? ids[Math.floor(i * (((i * 7) % 101) / 101) ** 3)] : undefined;
      const { id } = s.vault.createArticle(
        {
          categoryId: i % 10 < 7 ? cats[0]! : pick(cats),
          title: i % 13 === 0 ? '' : `${toLocalStamp(when).slice(0, 10)} ${pick(TEXT.titles)}`,
          doc: makeDoc(i, cited),
          tagIds,
          inherent: toLocalStamp(when),
        },
        when,
      );
      ids.push(id);
      // 少数几篇标了星，越多颗的越少。不用 rand()：它的先后定着后面每一篇的内容
      const stars = i % 29 === 5 ? 3 : i % 17 === 4 ? 2 : i % 11 === 3 ? 1 : 0;
      if (stars) s.vault.setMeta(id, { stars });
    }
    await s.save();
    await s.close('discard');
    const { rm } = await import('node:fs/promises');
    await rm(env.recoveryDir, { recursive: true, force: true });
    await rm(env.backupRoot, { recursive: true, force: true });
    expect(count).toBeGreaterThan(0);
  }, 300_000);
});
