/**
 * 正文里的图片怎么显示：向主进程要图片的字节，做成 blob: 网址给 <img> 用。
 * 同一张图只要一次。没有图片节点用着的那些，占的内存多了就从最久没用的放起（再要用时重新取）；
 * 文件关闭、换了内容时全部放掉（resetImages）。
 */

import { api } from '../api';

interface Entry {
  /** 图片的网址；文件里没有这张图（显示成“图片缺失”）就是 null。 */
  url: Promise<string | null>;
  /** 正用着它的有几处。 */
  users: number;
  bytes: number;
  /** 最近一次有人要它是第几次。 */
  used: number;
}

/** 没人用着的图片最多占这么多内存。 */
const KEEP_BYTES = 256 * 1024 * 1024;

const entries = new Map<string, Entry>();
let clock = 0;
/** resetImages 一次加一：在那之前发出去的请求，回来时已经不作数。 */
let epoch = 0;

/** 要用一张图片：返回它的网址（文件里没有这张图就是 null）。用完了调用 release。 */
export function acquireImage(id: string): { url: Promise<string | null>; release: () => void } {
  let entry = entries.get(id);
  if (!entry) {
    const mine = epoch;
    const created: Entry = { url: Promise.resolve(null), users: 0, bytes: 0, used: 0 };
    created.url = api.getImage(id).then(
      ({ type, bytes }) => {
        if (mine !== epoch) return null;
        created.bytes = bytes.byteLength;
        return URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
      },
      () => {
        // 没取到的不记着：图片可能重新放进来，磁盘可能插回来，下次再要就再取一次。
        if (entries.get(id) === created) entries.delete(id);
        return null;
      },
    );
    entries.set(id, (entry = created));
  }
  const held = entry;
  held.users++;
  held.used = ++clock;
  let released = false;
  return {
    url: held.url,
    release: () => {
      if (released) return;
      released = true;
      held.users--;
      trim();
    },
  };
}

function drop(id: string, e: Entry): void {
  entries.delete(id);
  void e.url.then((url) => url && URL.revokeObjectURL(url));
}

/** 没人用着的图片占的内存太多了：从最久没用的放起。 */
function trim(): void {
  let total = 0;
  for (const e of entries.values()) total += e.bytes;
  if (total <= KEEP_BYTES) return;
  const idle = [...entries].filter(([, e]) => e.users === 0).sort((a, b) => a[1].used - b[1].used);
  for (const [id, e] of idle) {
    if (total <= KEEP_BYTES) break;
    drop(id, e);
    total -= e.bytes;
  }
}

/**
 * 存过盘了，问一声主进程：这里留着的图片，文件里还有没有。没有了的放掉（再要用就重新取，取不到），返回它们的 id。
 * 用过一张图片的文章都永久删除了，这次保存之后文件里就没有它了；这里还留着的话，粘贴、重做回来的那一张看着好好的，
 * 重新打开文件才显示“图片缺失”。
 */
export async function dropLostImages(): Promise<string[]> {
  if (!entries.size) return [];
  const lost = await api.lostImages([...entries.keys()]).catch(() => []); // 文件这就关了：不用问了
  for (const id of lost) {
    const e = entries.get(id);
    if (e) drop(id, e);
  }
  return lost;
}

/**
 * 这个窗口里复制（剪切、拖动）出去过的图片。粘贴进来的图片只认这些：别的窗口、别的文件里复制来的图片，
 * 这个文件里不一定有，粘贴进来只会是一张“图片缺失”。
 */
const carried = new Set<string>();

/** 一张图片随着复制出去了（见 image.ts 的 renderHTML）。 */
export function carryImage(id: string): void {
  carried.add(id);
}

/** 粘贴进来的这张图片认不认。 */
export function claimImage(id: string | null | undefined): boolean {
  return !!id && carried.has(id);
}

/** 文件关闭、换了内容：放掉所有图片；之前复制出去的图片，粘贴回来也不再认。 */
export function resetImages(): void {
  epoch++;
  for (const e of entries.values()) void e.url.then((url) => url && URL.revokeObjectURL(url));
  entries.clear();
  carried.clear();
}

/** 量一张图片有多大（像素，照片里记着的方向已经转好）。读不出来（坏了、不是图片）就是 null。 */
export async function measureImage(id: string): Promise<{ width: number; height: number } | null> {
  const { url, release } = acquireImage(id);
  try {
    const src = await url;
    if (!src) return null;
    const img = new Image();
    img.src = src;
    await img.decode();
    return img.naturalWidth > 0 && img.naturalHeight > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null;
  } catch {
    return null;
  } finally {
    release();
  }
}
