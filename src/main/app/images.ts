/**
 * 把图片放进文件：HEIC 先转成 JPEG，然后交给 Vault（认格式、查大小、查总量都在那里）。
 *
 * HEIC（iPhone 拍的照片）浏览器显示不了，要转成 JPEG。用的是 macOS 自带的图片解码（ImageIO）：
 * 借 osascript 跑一小段 JavaScript，照片从标准输入进去，JPEG 从标准输出出来（base64）——全程在内存里，
 * 不留临时文件，免得磁盘上多出一份没加密的照片。按原尺寸转（质量 92%），照片里记着的方向（竖着拍的）也照着转好；
 * 拍摄时间、地点这些附带的信息不带过去。别的系统上没有这条路：请用户先把照片导出成 JPEG。
 */

import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { MAX_IMAGE_BYTES, sniffImage, type ImageInfo } from '../../shared/assets';
import { JournalPadError, toErrorInfo } from '../../shared/errors';
import { t } from '../../shared/i18n';
import type { Vault } from '../vault';

const HEIC_TO_JPEG = `
ObjC.import('Foundation');
ObjC.import('ImageIO');
ObjC.import('CoreGraphics');
function run() {
  const input = $.NSFileHandle.fileHandleWithStandardInput.readDataToEndOfFile;
  const src = $.CGImageSourceCreateWithData(input, $());
  if (!src || $.CGImageSourceGetCount(src) < 1) return '';
  const props = ObjC.castRefToObject($.CGImageSourceCopyPropertiesAtIndex(src, 0, $()));
  const side = Math.max(props.objectForKey('PixelWidth').intValue, props.objectForKey('PixelHeight').intValue);
  if (!(side > 0)) return '';
  const img = $.CGImageSourceCreateThumbnailAtIndex(src, 0, $({
    kCGImageSourceCreateThumbnailFromImageAlways: true,
    kCGImageSourceCreateThumbnailWithTransform: true,
    kCGImageSourceThumbnailMaxPixelSize: side,
  }));
  if (!img) return '';
  const data = $.NSMutableData.data;
  const dest = $.CGImageDestinationCreateWithData(data, $('public.jpeg'), 1, $());
  $.CGImageDestinationAddImage(dest, img, $({ kCGImageDestinationLossyCompressionQuality: 0.92 }));
  return $.CGImageDestinationFinalize(dest) ? data.base64EncodedStringWithOptions(0).js : '';
}`;

/** HEIC 照片转成 JPEG。转不了就抛错（说明请用户先导出成 JPEG）。 */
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
export async function addImage(vault: Vault, bytes: Uint8Array): Promise<ImageInfo> {
  return vault.addImage(sniffImage(bytes) === 'heic' ? await heicToJpeg(bytes) : bytes);
}

/** 把“插入图片”对话框里选中的文件一张张放进来。出问题的那几张（文件名和原因）另外列出来，别的照放。 */
export async function addImageFiles(
  vault: Vault,
  paths: readonly string[],
): Promise<{ added: (ImageInfo & { name: string })[]; failed: { name: string; message: string }[] }> {
  const added: (ImageInfo & { name: string })[] = [];
  const failed: { name: string; message: string }[] = [];
  for (const path of paths) {
    try {
      // 先看大小：选错了一个很大的文件，不必整个读进来才知道放不下。
      if ((await stat(path)).size > MAX_IMAGE_BYTES) throw new JournalPadError('INVALID', t().errors.imageTooLarge(MAX_IMAGE_BYTES));
      added.push({ ...(await addImage(vault, await readFile(path))), name: basename(path) });
    } catch (err) {
      failed.push({ name: basename(path), message: toErrorInfo(err).message });
    }
  }
  return { added, failed };
}
