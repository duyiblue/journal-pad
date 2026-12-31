/** 用 macOS 自带的 PDFKit（“预览”用的就是它）读一份 PDF。要核对的是别人写的阅读器认不认，所以不能拿我们自己的代码去读。 */

import { execFileSync } from 'node:child_process';

export interface PdfContent {
  /** 要密码才打得开；给的密码打开了没有（不要密码的总是打开的）。 */
  locked: boolean;
  opened: boolean;
  pages: number;
  title: string;
  /** 目录（书签）上的各项。 */
  outline: string[];
  /** 全部的字。 */
  text: string;
  /** spots 说的那几处是什么颜色，写成 [红, 绿, 蓝]，0 到 255。 */
  colors: number[][];
}

const READ = `
ObjC.import('AppKit');
ObjC.import('PDFKit');
function run([path, password, spots]) {
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(path));
  const locked = doc.isLocked;
  const opened = !locked || doc.unlockWithPassword(password);
  if (!opened) return JSON.stringify({ locked, opened, pages: 0, title: '', outline: [], text: '', colors: [] });
  const root = doc.outlineRoot; // 没有目录的是 nil，它没有 numberOfChildren
  const outline = Array.from({ length: Number(root.numberOfChildren || 0) }, (_, i) => root.childAtIndex(i).label.js);
  const colors = JSON.parse(spots).map(([page, x, y]) => {
    const image = doc.pageAtIndex(page).thumbnailOfSizeForBox($.NSMakeSize(595, 842), $.kPDFDisplayBoxMediaBox);
    const pixels = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
    const color = pixels.colorAtXY(Math.floor(x * Number(pixels.pixelsWide)), Math.floor(y * Number(pixels.pixelsHigh))).colorUsingColorSpace($.NSColorSpace.sRGBColorSpace);
    return [color.redComponent, color.greenComponent, color.blueComponent].map((c) => Math.round(c * 255));
  });
  const title = ObjC.deepUnwrap(doc.documentAttributes).Title || '';
  return JSON.stringify({ locked, opened, pages: Number(doc.pageCount), title, outline, text: doc.string.js, colors });
}`;

/** 只在 macOS 上能用。spots：看看哪几处的颜色——第几页（从 0 数起）、横竖各在百分之几（0 到 1）。 */
export function readPdf(path: string, password = '', spots: [page: number, x: number, y: number][] = []): PdfContent {
  const out = execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', READ, path, password, JSON.stringify(spots)], { maxBuffer: 256 * 1024 * 1024 });
  return JSON.parse(out.toString()) as PdfContent;
}
