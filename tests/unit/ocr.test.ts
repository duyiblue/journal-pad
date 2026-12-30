/** 认图上的字：中文在前、英文在前各认一遍的结果怎样合起来。真的认字见 tests/e2e/chat-shot.e2e.ts。 */

import { expect, it } from 'vitest';
import { mergeReadings } from '../../src/main/app/ocr';
import type { TextLine } from '../../src/shared/types';

/** 一行行字，从上到下；写在同一行里的位置一样。 */
const lines = (...texts: string[]): TextLine[] => texts.map((text, i) => ({ text, x: 0.1, y: i / 10, w: 0.5, h: 0.05 }));
const texts = (list: readonly TextLine[]): string[] => list.map((l) => l.text);

it('没有认第二遍，就是第一遍的', () => {
  expect(texts(mergeReadings(lines('你好', 'ok'), []))).toEqual(['你好', 'ok']);
});

it('图上一个汉字都没有：全用英文在前的那一遍', () => {
  expect(texts(mergeReadings(lines('Friday？', 'Yes！ |ll leave at 5', '21:14'), lines('Friday?', "Yes! I'll leave at 5", '21:14')))).toEqual(['Friday?', "Yes! I'll leave at 5", '21:14']);
});

it('中英文都有：只换掉英文的句子，汉字、单个的词、标点还是中文在前认的', () => {
  const chinese = lines('你明天几点到？', '|ll be there at 5', 'OK！', '？', '老地方那家 Manner 见');
  const english = lines('1RHAJLA', "I'll be there at 5", 'OK!', '?', 'E17 Manner');
  expect(texts(mergeReadings(chinese, english))).toEqual(['你明天几点到？', "I'll be there at 5", 'OK！', '？', '老地方那家 Manner 见']);
});

it('英文那一遍在同一个地方没有认出字：留着原来的', () => {
  const english = lines('1RHAJLA', "I'll be there at 5").map((l, i) => (i === 1 ? { ...l, x: 0.55, w: 0.1 } : l));
  expect(texts(mergeReadings(lines('你好', '|ll be there at 5'), english))).toEqual(['你好', '|ll be there at 5']);
});
