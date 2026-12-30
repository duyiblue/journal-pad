/**
 * 认出一张图片上的字（从聊天截图里取出聊天记录用，见 renderer/src/chatShot.ts）。
 *
 * 用的是 macOS 自带的文字识别（Vision）：在这台电脑上算，不联网，也不用另外带模型。借 osascript 调用（见 osascript.ts）。
 * 别的系统上没有这条路。
 *
 * 要告诉它哪种语言排在前面。中文在前才认得出汉字，可是英文句子会错几个字母（I'll 认成 |ll），标点也成了全角的；
 * 英文在前正好反过来，汉字一个也认不对。所以先按中文在前认，里面有英文句子的，再按英文在前认一遍，两遍合起来用（mergeReadings）。
 */

import { JournalPadError } from '../../shared/errors';
import { t } from '../../shared/i18n';
import type { TextLine } from '../../shared/types';
import { osascript } from './osascript';

const HAN = /\p{Script=Han}/u;
/** 没有汉字，至少有两个英文单词。 */
const ENGLISH = /^[^\p{Script=Han}]*[a-z]+ [^\p{Script=Han}]*[a-z]+[^\p{Script=Han}]*$/iu;

// recognitionLevel 0 是“准确”（1 是“快”，不认中文）。Vision 的坐标从左下角算起，这里换成从左上角算起。
const READ_TEXT = `
ObjC.import('Foundation');
ObjC.import('Vision');
function run() {
  const image = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const handler = $.VNImageRequestHandler.alloc.initWithDataOptions(image, $({}));
  const read = (languages) => {
    const request = $.VNRecognizeTextRequest.alloc.init;
    request.recognitionLevel = 0;
    request.usesLanguageCorrection = true;
    request.recognitionLanguages = $(languages);
    if (!handler.performRequestsError($([request]), $())) throw new Error('vision');
    return Array.from({ length: request.results.count }, (_, i) => {
      const found = request.results.objectAtIndex(i);
      const { origin, size } = found.boundingBox;
      return { text: found.topCandidates(1).objectAtIndex(0).string.js, x: origin.x, y: 1 - origin.y - size.height, w: size.width, h: size.height };
    });
  };
  const lines = read(['zh-Hans', 'zh-Hant', 'en-US']);
  const english = lines.some((l) => ${ENGLISH}.test(l.text)) ? read(['en-US', 'zh-Hans', 'zh-Hant']) : [];
  return JSON.stringify([lines, english]);
}`;

export async function readText(image: Uint8Array): Promise<TextLine[]> {
  if (process.platform !== 'darwin') throw new JournalPadError('INVALID', t().errors.readTextUnsupported);
  try {
    const [lines, english] = JSON.parse(await osascript(READ_TEXT, image)) as [TextLine[], TextLine[]];
    return mergeReadings(lines, english);
  } catch {
    throw new JournalPadError('INVALID', t().errors.readTextFailed);
  }
}

/** 两遍合起来：图上没有汉字的，用英文在前的那一遍；有汉字的，只把里面的英文句子换成那一遍认的。english：没有认第二遍就是空的。 */
export function mergeReadings(lines: TextLine[], english: readonly TextLine[]): TextLine[] {
  if (!english.length) return lines;
  if (!lines.some((l) => HAN.test(l.text))) return [...english];
  const same = (a: TextLine, b: TextLine): boolean =>
    Math.abs(a.y + a.h / 2 - b.y - b.h / 2) < a.h / 2 && Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > Math.max(a.w, b.w) * 0.7;
  return lines.map((line) => (ENGLISH.test(line.text) ? { ...line, text: english.find((e) => same(line, e))?.text ?? line.text } : line));
}
