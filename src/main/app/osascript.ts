/**
 * 借 macOS 自带的 osascript 跑一小段 JavaScript，用系统的能力处理一张图片（转换 HEIC、认出图上的字）。
 * 图片从标准输入进去，结果从标准输出出来——全程在内存里，不留临时文件，免得磁盘上多出一份没加密的图片。
 */

import { execFile } from 'node:child_process';
import { MAX_IMAGE_BYTES } from '../../shared/assets';

/** script 里要有一个 run()，返回一个字符串。跑不成就抛错（错误里不带图片的内容）。 */
export function osascript(script: string, image: Uint8Array): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', script],
      { encoding: 'utf8', maxBuffer: 4 * MAX_IMAGE_BYTES, timeout: 120_000 },
      (err, stdout) => (err ? reject(new Error('osascript failed')) : resolve(stdout.trim())),
    );
    // 程序提前退出时，往它的标准输入里写会出错：那种情况由上面的回调报告。
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(image);
  });
}
