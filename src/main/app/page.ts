/**
 * 界面自己的文件：页面在哪里，怎样认出一个请求要的是它们（别的本机文件一律不给读，见 index.ts 的 lockDownNetwork）。
 *
 * 软件可能放在任何名字的文件夹里，所以两处都不能想当然：
 *   - 页面的网址由这里算好，不用 loadFile：它不转义路径里的 % 和 \，会找到别处去；
 *   - 认文件时先把网址还原成路径再比，不比网址的文字：同一个文件的网址有不止一种写法
 *     （[ 也可以写成 %5B），Node 和 Chromium 写的就不一样。
 */

import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isInside } from '../fileSession';

const PAGE_DIR = join(__dirname, '../renderer');

/** 界面的一个页面：index.html 是窗口里打开的，export.html 是导出时排版用的（见 export.ts）。 */
export function pageUrl(name: 'index.html' | 'export.html'): string {
  return pathToFileURL(join(PAGE_DIR, name)).href;
}

/** 这个网址指的是不是 dir 里的文件。 */
export function isFileIn(dir: string, url: string): boolean {
  try {
    return isInside(fileURLToPath(url), dir);
  } catch {
    return false; // 不是本机文件的网址，或者还原不出路径
  }
}

/** 这个网址指的是不是界面自己的文件。 */
export function isPageFile(url: string): boolean {
  return isFileIn(PAGE_DIR, url);
}
