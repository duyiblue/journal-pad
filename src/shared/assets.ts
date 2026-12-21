/**
 * 文件里的二进制内容（目前只有图片）：每一份只存一次，按内容认——同一张图用多少次都只占一份地方。
 * 正文里的图片节点凭 id 找到它（节点的 src 属性）。主进程（存、取、算 id）和界面（认格式）共用这里的规则。
 */

import type { DocJson } from './types';

/** 一份内容在文件里的标识：字节 SHA-256 的前 16 字节，写成 base64url（22 个字符）。 */
export const ASSET_ID = /^[A-Za-z0-9_-]{22}$/;

export function isAssetId(value: unknown): value is string {
  return typeof value === 'string' && ASSET_ID.test(value);
}

/** 正文里用到的那些内容（id，去重，按出现的先后）。 */
export function docAssets(doc: DocJson): string[] {
  const out = new Set<string>();
  const walk = (node: DocJson): void => {
    if (node.type === 'image' && isAssetId(node.attrs?.src)) out.add(node.attrs.src as string);
    if (Array.isArray(node.content)) for (const child of node.content) if (child && typeof child === 'object') walk(child);
  };
  walk(doc);
  return [...out];
}

/** 文件里的内容一共到这么多字节，状态栏开始提醒：文件越大，保存越慢。 */
export const ASSET_WARN_BYTES = 1024 * 1024 * 1024;
/**
 * 文件里的内容一共最多这么多字节。整个文件是一次读进内存、一次解密的，超过 2 GiB 就打不开了（见 storage/container.ts）；
 * 这里给文字和历史版本留出余地。
 */
export const ASSET_LIMIT_BYTES = 1792 * 1024 * 1024;

// ---------------------------------------------------------------------------
// 图片
// ---------------------------------------------------------------------------

/** 能直接存进文件的图片格式：都是浏览器自己就能显示的，存进去的就是原来的字节。 */
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'] as const;
export type ImageType = (typeof IMAGE_TYPES)[number];

export function isImageType(value: unknown): value is ImageType {
  return (IMAGE_TYPES as readonly unknown[]).includes(value);
}

/** 存出去（“图片另存为…”）时用的扩展名。 */
export const IMAGE_EXTENSIONS: Record<ImageType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
};

/** 单张图片最多这么多字节。 */
export const MAX_IMAGE_BYTES = 50 * 1024 * 1024;

/** 一张存进了文件的图片：界面拿它来插入图片节点。 */
export interface ImageInfo {
  id: string;
  type: ImageType;
}

function startsWith(bytes: Uint8Array, at: number, sig: readonly number[]): boolean {
  return bytes.length >= at + sig.length && sig.every((b, i) => bytes[at + i] === b);
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  let s = '';
  for (let i = at; i < at + length && i < bytes.length; i++) s += String.fromCharCode(bytes[i]!);
  return s;
}

/** ISO BMFF（AVIF、HEIC 用的容器）开头那个 ftyp 盒子里列出的品牌。 */
function brands(bytes: Uint8Array): string[] {
  if (bytes.length < 16 || ascii(bytes, 4, 4) !== 'ftyp') return [];
  const size = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  const end = Math.min(size, bytes.length, 256);
  const out = [ascii(bytes, 8, 4)];
  for (let at = 16; at + 4 <= end; at += 4) out.push(ascii(bytes, at, 4));
  return out;
}

const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'hevm', 'hevs', 'mif1', 'msf1']);

/**
 * 凭开头的几个字节认出图片的格式。heic：iPhone 拍的照片，浏览器显示不了，要先转成 JPEG；
 * null：不是能用的图片。
 */
export function sniffImage(bytes: Uint8Array): ImageType | 'heic' | null {
  if (startsWith(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  const head = ascii(bytes, 0, 6);
  if (head === 'GIF87a' || head === 'GIF89a') return 'image/gif';
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'image/webp';
  const list = brands(bytes);
  if (list.includes('avif') || list.includes('avis')) return 'image/avif';
  if (list.some((b) => HEIC_BRANDS.has(b))) return 'heic';
  return null;
}
