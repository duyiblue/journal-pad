/**
 * 读一张聊天截图：把图片解开成像素，切成几段交给主进程认字，再分出一条条消息（见 chatShot.ts）。
 * 图片只在内存里用一下，不存进文件。
 */

import { MAX_IMAGE_BYTES, sniffImage } from '../../shared/assets';
import { t } from '../../shared/i18n';
import type { TextLine } from '../../shared/types';
import { api, ApiError } from './api';
import { chatColumn, cutRows, readBubbles, type Shot, type ShotBox } from './chatShot';

const invalid = (message: string): ApiError => new ApiError({ code: 'INVALID', message });

/** 一个图片文件的字节。先看大小：很大的文件不必整个读进来，才知道放不下。 */
export async function imageBytesOf(file: File): Promise<Uint8Array> {
  if (file.size > MAX_IMAGE_BYTES) throw invalid(t().errors.imageTooLarge(MAX_IMAGE_BYTES));
  return new Uint8Array(await file.arrayBuffer());
}

/** 分句只看大块的颜色，横着缩到大约这么多格就够了；一张很长的截图也不占多少内存。 */
const COLUMNS = 400;
/** 同时认几段。 */
const AT_ONCE = 4;

/** image：能直接显示的那张图片（HEIC 转成了 JPEG）。 */
export async function readShot(file: File): Promise<{ image: Blob; shot: Shot }> {
  const bytes = await imageBytesOf(file);
  const type = sniffImage(bytes);
  if (!type) throw invalid(t().errors.imageUnsupported);
  const image =
    type === 'image/heic'
      ? new Blob([(await api.heicToJpeg(bytes)) as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' })
      : new Blob([bytes as Uint8Array<ArrayBuffer>], { type });
  const bitmap = await createImageBitmap(image).catch(() => {
    throw invalid(t().figure.unreadable);
  });
  try {
    const { height } = bitmap;
    const step = Math.max(1, Math.round(bitmap.width / COLUMNS));
    // 截了整个窗口的，四周透明的阴影垫上品红：和窗口里的颜色分得开
    const small = canvas(Math.max(1, Math.floor(bitmap.width / step)), Math.max(1, Math.floor(height / step)), '#f0f');
    small.imageSmoothingEnabled = false; // 每一格是原图上的一个点，不和旁边的颜色混在一起
    small.drawImage(bitmap, 0, 0, small.canvas.width * step, small.canvas.height * step, 0, 0, small.canvas.width, small.canvas.height);
    const [from, to] = chatColumn(small.getImageData(0, 0, small.canvas.width, small.canvas.height));
    const pixels = small.getImageData(from, 0, to - from, small.canvas.height);
    const left = from * step;
    const width = to === small.canvas.width ? bitmap.width - left : (to - from) * step;

    /** 认聊天那一栏里从 top 到 bottom 的一段。margin：四周留多宽的空白。 */
    const readPiece = async (top: number, bottom: number, margin = 0): Promise<TextLine[]> => {
      const part = canvas(width + 2 * margin, bottom - top + 2 * margin, '#fff');
      part.drawImage(bitmap, left, top, width, bottom - top, margin, margin, width, bottom - top);
      const { width: w, height: h } = part.canvas;
      const found = await api.readText(await pngOf(part.canvas));
      // 很矮的图上，系统偶尔一个字都认不出来，四周留一圈空白就又认得了。平时不留：留了反而容易认错
      if (!found.length && !margin) return readPiece(top, bottom, 24);
      return found.map((l) => ({ text: l.text, x: (l.x * w - margin) / width, y: (top + l.y * h - margin) / height, w: (l.w * w) / width, h: (l.h * h) / height }));
    };
    const cuts = [...cutRows(pixels).slice(0, -1).map((row) => row * step), height];
    const lines: TextLine[] = [];
    for (let i = 1; i < cuts.length; i += AT_ONCE) {
      const batch = cuts.slice(i, i + AT_ONCE).map((bottom, j) => readPiece(cuts[i + j - 1]!, bottom));
      lines.push(...(await Promise.all(batch)).flat());
    }
    const shot = readBubbles(pixels, lines);
    /** 那一栏里的位置，换成在整张图上的。 */
    const whole = (box: ShotBox): ShotBox => ({ ...box, x: (left + box.x * width) / bitmap.width, w: (box.w * width) / bitmap.width });
    return { image, shot: { ...shot, messages: shot.messages.map((m) => ({ ...m, box: whole(m.box) })) } };
  } finally {
    bitmap.close();
  }
}

/** 一块画布，先涂满一种颜色（图片透明的地方会露出来）。 */
function canvas(width: number, height: number, color: string): CanvasRenderingContext2D {
  const el = document.createElement('canvas');
  el.width = width;
  el.height = height;
  const context = el.getContext('2d', { willReadFrequently: true })!;
  context.fillStyle = color;
  context.fillRect(0, 0, width, height);
  return context;
}

async function pngOf(el: HTMLCanvasElement): Promise<Uint8Array> {
  const blob = await new Promise<Blob | null>((resolve) => el.toBlob(resolve, 'image/png'));
  if (!blob) throw invalid(t().figure.unreadable);
  return new Uint8Array(await blob.arrayBuffer());
}
