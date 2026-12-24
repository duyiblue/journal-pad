/**
 * 把图片放进文件，原图一个字节也不改（加密、存放见 FileSession.addImage）。
 *
 * HEIC（iPhone 拍的照片）浏览器显示不了，所以另外转一份 JPEG，跟着原图存在一起：显示用 JPEG，“图片另存为”给的是原图。
 * 这份 JPEG 只管显示，宽度到 SHOWN_WIDTH 就够清楚了，不必和原图一样大——原尺寸的 JPEG 往往比 HEIC 原图还大好几倍。
 *
 * 转换用的是 macOS 自带的图片解码（ImageIO）：借 osascript 跑一小段 JavaScript，照片从标准输入进去，
 * JPEG 从标准输出出来（base64）——全程在内存里，不留临时文件，免得磁盘上多出一份没加密的照片。
 * 照片里记着的方向（竖着拍的）也照着转好。别的系统上没有这条路：请用户先把照片导出成 JPEG。
 */

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { MAX_IMAGE_BYTES, sniffImage, type ImageInfo } from '../../shared/assets';
import { JournalPadError, toErrorInfo } from '../../shared/errors';
import { t } from '../../shared/i18n';
import type { FileSession } from '../fileSession';

/** 显示用的 JPEG 最多这么宽（像素）。正文那一栏在 100% 时宽 692，高分屏上是 1384 个像素点：放大到 185% 都不会糊。 */
const SHOWN_WIDTH = 2560;

// 照片里记着的方向（Orientation）是 5 到 8 时，显示要转 90 度：显示出来的宽，是存着的高。
const HEIC_TO_JPEG = `
ObjC.import('Foundation');
ObjC.import('ImageIO');
ObjC.import('CoreGraphics');
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const src = $.CGImageSourceCreateWithData(input, $());
  if (!src || $.CGImageSourceGetCount(src) < 1) return '';
  const props = ObjC.castRefToObject($.CGImageSourceCopyPropertiesAtIndex(src, 0, $()));
  const number = (key) => Number(props.objectForKey(key).intValue) || 0;
  const [w, h] = [number('PixelWidth'), number('PixelHeight')];
  if (!(w > 0 && h > 0)) return '';
  const width = number('Orientation') >= 5 ? h : w;
  const side = Math.round(Math.max(w, h) * Math.min(1, ${SHOWN_WIDTH} / width));
  const img = $.CGImageSourceCreateThumbnailAtIndex(src, 0, $({
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: side,
  }));
  if (!img) return '';
  const data = $.NSMutableData.data;
  const dest = $.CGImageDestinationCreateWithData(data, $('public.jpeg'), 1, $());
  $.CGImageDestinationAddImage(dest, img, $({ kCGImageDestinationLossyCompressionQuality: 0.85 }));
  return $.CGImageDestinationFinalize(dest) ? data.base64EncodedStringWithOptions(0).js : '';
}`;

/** 给 HEIC 照片转一份显示用的 JPEG。转不了就抛错（说明请用户先导出成 JPEG）。 */
export function heicToJpeg(bytes: Uint8Array): Promise<Buffer> {
  if (process.platform !== 'darwin') return Promise.reject(new JournalPadError('INVALID', t().errors.heicUnsupported));
  return new Promise((resolve, reject) => {
    const child = execFile(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', HEIC_TO_JPEG],
      { encoding: 'utf8', maxBuffer: 4 * MAX_IMAGE_BYTES, timeout: 120_000 },
      (err, stdout) => {
        const jpeg = err ? null : Buffer.from(stdout.trim(), 'base64');
        if (jpeg && sniffImage(jpeg) === 'image/jpeg') resolve(jpeg);
        else reject(new JournalPadError('INVALID', t().errors.heicFailed));
      },
    );
    // 转换程序提前退出时，往它的标准输入里写会出错：那种情况由上面的回调报告。
    child.stdin?.on('error', () => undefined);
    child.stdin?.end(bytes);
  });
}

/** 放进一张图片（粘贴、拖进来的，或者从磁盘上读出来的）。 */
export async function addImage(session: FileSession, bytes: Uint8Array): Promise<ImageInfo> {
  return session.addImage(bytes, sniffImage(bytes) === 'image/heic' ? await heicToJpeg(bytes) : undefined);
}

/** 把“插入图片”对话框里选中的文件一张张放进来。出问题的那几张（文件名和原因）另外列出来，别的照放。 */
export async function addImageFiles(
  session: FileSession,
  paths: readonly string[],
): Promise<{ added: (ImageInfo & { name: string })[]; failed: { name: string; message: string }[] }> {
  const added: (ImageInfo & { name: string })[] = [];
  const failed: { name: string; message: string }[] = [];
  for (const path of paths) {
    try {
      // 先看大小：选错了一个很大的文件，不必整个读进来才知道放不下。
      if ((await stat(path)).size > MAX_IMAGE_BYTES) throw new JournalPadError('INVALID', t().errors.imageTooLarge(MAX_IMAGE_BYTES));
      added.push({ ...(await addImage(session, await readFile(path))), name: basename(path) });
    } catch (err) {
      failed.push({ name: basename(path), message: toErrorInfo(err).message });
    }
  }
  return { added, failed };
}
