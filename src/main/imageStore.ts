/**
 * 图片的字节现在都放在哪儿。（文件里有哪些图片、各用哪把密钥，记在 Vault 里；这里只管位置和读取。）
 *
 * 一张图片只加密一次：放进来的时候就用它自己的随机密钥封成一段（container.ts 的 sealImage）。这一段从此不再改动，
 * 搬来搬去的都是同样的字节：先单独放在恢复日志旁边，保存时原样搬进 .jp 文件的图片区。
 * 所以保存时不必碰已经在文件里的图片，内存里也不留图片：要用哪一张，再去读哪一段。
 */

import { readFile, stat } from 'node:fs/promises';
import { JournalPadError } from '../shared/errors';
import { t } from '../shared/i18n';
import { sealedLength, type AssetEntry, type ImageRecord } from './storage/codec';
import { openImage } from './storage/container';
import { OpenFile } from './storage/disk';
import { IMAGES_START } from './storage/jpFile';
import type { SaveContent } from './vault';

/** 封好的一段在哪儿：某个 .jp 文件的图片区里（从第 at 个字节起），或者单独的一个文件（还没保存过的图片）。 */
type Place = { file: OpenFile; at: number } | { path: string };

/** 文件里要带上的图片：索引列出的，和不列出、但还要留着的（见 SaveContent.spare）。 */
type Wanted = Pick<SaveContent, 'images' | 'spare'>;

/** 新的一版文件里，图片区怎么摆。 */
export interface Layout {
  /** 每张图片从图片区的第几个字节开始。 */
  at: ReadonlyMap<string, number>;
  /** 其中要写进去的那些；别的已经在新文件里了（新文件是从上一版克隆来的）。 */
  moved: readonly ImageRecord[];
  /** 图片区一共多长。 */
  imageBytes: number;
}

export class ImageStore {
  private readonly places = new Map<string, Place>();

  /**
   * file：现在这一版文件，它的图片区有 imageBytes 那么长，里面有 assets 这些图片。
   * 文件一直开着，随时去读；里面没有图片的文件不必开着（开着的话，它所在的外接硬盘推不出来），就是 null。
   */
  constructor(
    private file: OpenFile | null = null,
    private imageBytes = 0,
    assets: readonly AssetEntry[] = [],
  ) {
    if (file) for (const { id, at } of assets) this.places.set(id, { file, at });
    this.closeIfEmpty();
  }

  private closeIfEmpty(): void {
    if (!this.file || [...this.places.values()].some((place) => 'file' in place && place.file === this.file)) return;
    void this.file.close();
    this.file = null;
  }

  // ---- 还没保存过的图片：各在单独的一个文件里 ----------------------------------

  /** 这张图片封好的那一段放在 path 这个文件里了。已经在 .jp 文件里的不用。 */
  putBeside(id: string, path: string): void {
    const place = this.places.get(id);
    if (!place || 'path' in place) this.places.set(id, { path });
  }

  /** 现在单独放着的那些图片：[id, 文件]。 */
  beside(): [id: string, path: string][] {
    return [...this.places].flatMap(([id, place]) => ('path' in place ? [[id, place.path] as [string, string]] : []));
  }

  forget(id: string): void {
    this.places.delete(id);
  }

  has(id: string): boolean {
    return this.places.has(id);
  }

  /** 只留下还认得的那些图片。 */
  retain(known: (id: string) => boolean): void {
    for (const id of [...this.places.keys()]) if (!known(id)) this.places.delete(id);
  }

  // ---- 读取 ----------------------------------------------------------------

  /** 取来一张图片封好的那一段。 */
  async sealed(image: ImageRecord): Promise<Buffer> {
    const place = this.places.get(image.id);
    try {
      return await load(place, image);
    } catch (err) {
      // 正好赶上保存：它刚从单独的文件搬进了 .jp 文件，或者文件刚换成新的一版。
      const now = this.places.get(image.id);
      if (now === place) throw err;
      return load(now, image);
    }
  }

  /** 一张图片的内容：原图；HEIC 照片还有跟在后面的那份 JPEG。 */
  async read(image: ImageRecord): Promise<{ original: Buffer; jpeg: Buffer | null }> {
    const plain = unseal(await this.sealed(image), image);
    return { original: plain.subarray(0, image.size), jpeg: image.jpeg ? plain.subarray(image.size) : null };
  }

  /** 这张图片读得出来、没有坏。 */
  async canRead(image: ImageRecord): Promise<boolean> {
    return succeeds(this.read(image));
  }

  /** 这些图片里，在现在这一版文件里、却连封好的那一段都取不来的（id）。取得来、却解不开的不算：坏了的照原样带着，将来也许修得好。 */
  async unloadable(images: readonly ImageRecord[]): Promise<string[]> {
    const out: string[] = [];
    for (const image of images) if (this.here(image.id) !== null && !(await succeeds(this.sealed(image)))) out.push(image.id);
    return out;
  }

  // ---- 保存之前：找不到了的图片 ------------------------------------------------

  /**
   * 这些图片里，字节已经找不到了的那些（id）。可能是：
   *   - 还没保存过的，单独放着的那个文件被删掉了（比如被清理软件）；
   *   - 别的程序直接往 .jp 文件里写了东西，把图片冲掉了。我们自己从不这样写，每次保存都换成全新的一份；
   *     所以只要文件还是原来的样子，就不必一张张去读。
   *
   * 文件整个读不了了（外接硬盘拔掉了）不等于图片没了，照样抛错。但用户已经决定“仍然保存”或者“另存为”时，要能救多少救多少：
   * 这时传 rescue，也就是那个文件的路径。原处要是换成了另一版（硬盘拿到别的电脑上改过又插回来），
   * 图片多半还在它里面的老位置上，密钥对得上就是。
   */
  async missing(images: readonly ImageRecord[], rescue: string | null): Promise<Set<string>> {
    let intact = true;
    if (images.some((image) => this.here(image.id) !== null)) {
      try {
        intact = await this.file!.isIntact();
      } catch (err) {
        if (rescue === null) throw err;
        intact = false;
      }
    }
    const lost: ImageRecord[] = [];
    for (const image of images) {
      const place = this.places.get(image.id);
      if (!place) lost.push(image);
      else if ('path' in place ? !(await hasSize(place.path, sealedLength(image))) : !intact && !(await this.canRead(image))) lost.push(image);
    }
    if (rescue !== null && lost.length) await this.lookIn(rescue, lost);
    return new Set(lost.map((image) => image.id));
  }

  /** 在 path 那个文件的老位置上找 images，找到的从 images 里去掉。 */
  private async lookIn(path: string, images: ImageRecord[]): Promise<void> {
    const other = await OpenFile.open(path).catch(() => null);
    if (!other) return;
    let found = false;
    for (const image of [...images]) {
      const place = this.places.get(image.id);
      if (!place || 'path' in place) continue;
      const there = { file: other, at: place.at };
      try {
        unseal(await load(there, image), image);
      } catch {
        continue;
      }
      this.places.set(image.id, there);
      images.splice(images.indexOf(image), 1);
      found = true;
    }
    if (!found) await other.close(); // 找到了的话，存进新的一版之后再关（见 adopt）
  }

  /**
   * 这张图片在现在这一版文件里，而文件别的地方都好好的：它读不出来，是磁盘坏了一小块，不是整个文件读不了。
   * 单独放着、还没保存过的图片不算：文件还在（见 missing），只是一时读不出来，不要它就真的丢了。
   */
  async onBadSpot(id: string): Promise<boolean> {
    return this.here(id) !== null && this.file!.isIntact().catch(() => false);
  }

  // ---- 保存 ----------------------------------------------------------------

  /** 已经在现在这一版文件里的话，从图片区的第几个字节开始。 */
  private here(id: string): number | null {
    const place = this.places.get(id);
    return place && 'file' in place && place.file === this.file ? place.at : null;
  }

  /** 现在这一版文件里，新的一版还要的图片一共占多少。0：不用从它那里带什么。 */
  bytesKept({ images, spare }: Wanted): number {
    let bytes = 0;
    for (const image of [...images, ...spare]) if (this.here(image.id) !== null) bytes += sealedLength(image);
    return bytes;
  }

  /** 图片区里的“空地”（没有谁再用得着的图片留下的）太多了，超过了还要的四分之一：值得重新摆一遍，收回来。 */
  isWasteful(wanted: Wanted): boolean {
    const kept = this.bytesKept(wanted);
    return kept > 0 && (this.imageBytes - kept) * 4 > kept;
  }

  /** 摆好新的一版。inPlace：新文件是从现在这一版克隆来的，已经在里面的图片原地不动；否则一张挨着一张从头摆。 */
  arrange({ images, spare }: Wanted, inPlace: boolean): Layout {
    const at = new Map<string, number>();
    const moved: ImageRecord[] = [];
    let end = inPlace ? this.imageBytes : 0;
    for (const image of [...images, ...spare.filter(({ id }) => this.here(id) !== null)]) {
      const here = inPlace ? this.here(image.id) : null;
      at.set(image.id, here ?? end);
      if (here !== null) continue;
      moved.push(image);
      end += sealedLength(image);
    }
    return { at, moved, imageBytes: end };
  }

  /** 新的一版写好了、换上去了：以后从它那里读，别的文件都关掉。 */
  adopt(file: OpenFile, { at, imageBytes }: Layout): void {
    const others = new Set<OpenFile>(this.file ? [this.file] : []);
    for (const [id, place] of this.places) {
      if ('file' in place) others.add(place.file);
      const now = at.get(id);
      if (now !== undefined) this.places.set(id, { file, at: now });
      else if ('file' in place) this.places.delete(id); // 永久删除了的：没有带过来
    }
    for (const other of others) void other.close();
    this.file = file;
    this.imageBytes = imageBytes;
    this.closeIfEmpty();
  }

  /** 全部关掉（文件关闭时）。 */
  async close(): Promise<void> {
    const files = new Set([...this.places.values()].flatMap((place) => ('file' in place ? [place.file] : [])));
    if (this.file) files.add(this.file);
    this.places.clear();
    this.file = null;
    for (const file of files) await file.close();
  }

  /** 现在这一版文件有多大；没有开着就是 null。 */
  get fileSize(): number | null {
    return this.file?.size ?? null;
  }
}

function succeeds(p: Promise<unknown>): Promise<boolean> {
  return p.then(
    () => true,
    () => false,
  );
}

async function load(place: Place | undefined, image: ImageRecord): Promise<Buffer> {
  if (!place) throw new JournalPadError('NOT_FOUND', t().errors.imageNotFound);
  return 'path' in place ? readFile(place.path) : place.file.read(IMAGES_START + place.at, sealedLength(image));
}

function unseal(sealed: Buffer, image: ImageRecord): Buffer {
  const plain = openImage(sealed, Buffer.from(image.key, 'base64url'));
  if (plain.length !== image.size + (image.jpeg ?? 0)) throw new JournalPadError('CORRUPT', t().errors.authFailed);
  return plain;
}

/** 文件在，而且正好这么大。一时读不到（没有权限、磁盘出错）照样抛错：不能因此就当作它没了。 */
async function hasSize(path: string, size: number): Promise<boolean> {
  try {
    return (await stat(path)).size === size;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw err;
  }
}
