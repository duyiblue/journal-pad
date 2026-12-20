/**
 * 字体与字号的可选项。
 *
 * 字体有两种来历：
 * - 自带的（BUNDLED_FONTS）：字体文件在应用里，每台电脑上都有、都长得一样；
 * - 本机的（LOCAL_FONTS，以及“本机全部字体”）：这台电脑上装着才有。常用中文字体在 macOS 和 Windows 上名字不同
 *   （圆体：Yuanti SC / YouYuan），所以写进文档的是一组候选字体，换一台电脑也能显示成相近的字体。
 *
 * 文档里存的总是一个 font-family 值（一组候选字体名），不存字体本身。
 * 中文字体在菜单里的名字随界面语言（见 i18n 的 fonts）；西文字体就叫它本来的名字。
 */

import { catalog, LANGS, t, type Messages, type NamedSize } from '../../../shared/i18n';

/** i18n 的 fonts 里，中文字体的名字那几项。 */
type CjkFontName = 'song' | 'hei' | 'pingfang' | 'yahei' | 'kai' | 'fangsong' | 'yuan' | 'xingkai' | 'lishu';

export interface FontChoice {
  /** 菜单里显示的名字：中文字体是 i18n 里的一项（随界面语言），西文字体是名字本身。 */
  name: { key: CjkFontName } | { text: string };
  /** 写进文档的 font-family 值。 */
  value: string;
}

/**
 * 自带的字体。字体文件见 styles/fonts.ts：宋体是思源宋体，黑体是思源黑体，楷体是霞鹜文楷，仿宋是朱雀仿宋。
 * 中文那四款的值里，排在后面的本机字体只在自带的那一款里没有某个字时才用到。
 *
 * Times New Roman 和 Arial 不能随软件分发，所以反过来：本机有就用本机的，没有才用自带的、字宽相同的那一款（Tinos、Arimo）。
 * 三款西文字体里都没有汉字：用了它们的文字里的汉字，落到自带的宋体或黑体上，同样每台电脑一样。
 */
export const BUNDLED_FONTS: FontChoice[] = [
  { name: { key: 'song' }, value: '"Noto Serif SC", "Songti SC", SimSun, serif' },
  { name: { key: 'hei' }, value: '"Noto Sans SC", "Heiti SC", SimHei, sans-serif' },
  { name: { key: 'kai' }, value: '"LXGW WenKai", "Kaiti SC", KaiTi, serif' },
  { name: { key: 'fangsong' }, value: '"Zhuque Fangsong", STFangsong, FangSong, serif' },
  { name: { text: 'Times New Roman' }, value: '"Times New Roman", Tinos, "Noto Serif SC", serif' },
  { name: { text: 'Arial' }, value: 'Arial, Arimo, "Noto Sans SC", sans-serif' },
  { name: { text: 'Source Code Pro' }, value: '"Source Code Pro", "Noto Sans SC", monospace' },
];

/** 本机的常用字体，连同用来判断这台电脑上有没有它的字体名（任一存在即可）。 */
export const LOCAL_FONTS: (FontChoice & { probes: string[] })[] = [
  { name: { key: 'pingfang' }, value: '"PingFang SC", sans-serif', probes: ['PingFang SC'] },
  { name: { key: 'yahei' }, value: '"Microsoft YaHei", sans-serif', probes: ['Microsoft YaHei'] },
  { name: { key: 'yuan' }, value: '"Yuanti SC", YouYuan, sans-serif', probes: ['Yuanti SC', 'YouYuan'] },
  { name: { key: 'xingkai' }, value: '"Xingkai SC", STXingkai, cursive', probes: ['Xingkai SC', 'STXingkai'] },
  { name: { key: 'lishu' }, value: '"Baoli SC", LiSu, STLiti, serif', probes: ['Baoli SC', 'LiSu', 'STLiti'] },
  { name: { text: 'Helvetica Neue' }, value: '"Helvetica Neue", Helvetica, sans-serif', probes: ['Helvetica Neue'] },
  { name: { text: 'Georgia' }, value: 'Georgia, serif', probes: ['Georgia'] },
  { name: { text: 'Palatino' }, value: 'Palatino, "Palatino Linotype", serif', probes: ['Palatino', 'Palatino Linotype'] },
  { name: { text: 'Verdana' }, value: 'Verdana, sans-serif', probes: ['Verdana'] },
  { name: { text: 'Courier New' }, value: '"Courier New", Courier, monospace', probes: ['Courier New'] },
  { name: { text: 'Menlo' }, value: 'Menlo, Consolas, monospace', probes: ['Menlo', 'Consolas'] },
];

/** 菜单里显示的名字（当前界面语言）。 */
export function choiceLabel(f: FontChoice, messages: Messages = t()): string {
  return 'key' in f.name ? messages.fonts[f.name.key] : f.name.text;
}

/** 筛选字体时，输入的字只要出现在它任何一种语言的名字、或者字体本身的名字里，就算找到。 */
export function choiceMatches(f: FontChoice, needle: string): boolean {
  const names = [...LANGS.map((lang) => choiceLabel(f, catalog(lang))), f.value];
  return names.some((n) => n.toLowerCase().includes(needle));
}

/** 界面与正文的默认字体。 */
export const SYSTEM_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", "Noto Sans CJK SC", sans-serif';

let canvas: HTMLCanvasElement | null = null;
const availability = new Map<string, boolean>();

/** 通过比较文字宽度判断本机有没有某个字体。 */
export function isFontAvailable(family: string): boolean {
  const cached = availability.get(family);
  if (cached !== undefined) return cached;
  let found = false;
  try {
    canvas ??= document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (ctx) {
      const sample = 'mmmmmmmmmlli0Og 汉字永東あ';
      for (const base of ['monospace', 'serif', 'sans-serif']) {
        ctx.font = `72px ${base}`;
        const plain = ctx.measureText(sample).width;
        ctx.font = `72px "${family}", ${base}`;
        if (ctx.measureText(sample).width !== plain) {
          found = true;
          break;
        }
      }
    }
  } catch {
    found = false;
  }
  availability.set(family, found);
  return found;
}

let localCache: FontChoice[] | null = null;

/** 本机的常用字体里，这台电脑上实际装有的那些。 */
export function availableLocalFonts(): FontChoice[] {
  localCache ??= LOCAL_FONTS.filter((f) => f.probes.some(isFontAvailable));
  return localCache;
}

let systemCache: string[] | null = null;
let systemPending: Promise<string[]> | null = null;

/**
 * 本机安装的全部字体族名。第一次读取要花将近一秒（系统在枚举字体），
 * 所以进入工作区后会在后台预先读一次；之后都是立即返回。
 * 取不到时返回空数组，界面只显示常用字体即可。
 */
export function listSystemFonts(): Promise<string[]> {
  if (systemCache) return Promise.resolve(systemCache);
  systemPending ??= (async () => {
    try {
      const query = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> }).queryLocalFonts;
      if (typeof query !== 'function') return [];
      const fonts = await query.call(window);
      const families = [...new Set(fonts.map((f) => f.family).filter((n) => n && !n.startsWith('.')))];
      families.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
      if (families.length > 0) systemCache = families;
      return families;
    } catch {
      return [];
    } finally {
      systemPending = null;
    }
  })();
  return systemPending;
}

/** 把一个字体族名变成可写进文档的 font-family 值。 */
export function familyToValue(family: string): string {
  const name = family.replace(/["\\]/g, '').trim();
  return /^[A-Za-z][A-Za-z0-9-]*$/.test(name) ? `${name}, sans-serif` : `"${name}", sans-serif`;
}

/** 文档里存的 font-family 值 → 菜单里显示的名字。 */
export function fontLabel(value: string | null): string {
  if (!value) return t().fonts.default;
  const hit = [...BUNDLED_FONTS, ...LOCAL_FONTS].find((f) => f.value === value);
  if (hit) return choiceLabel(hit);
  const first = value.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
  const byProbe = LOCAL_FONTS.find((f) => f.probes.some((p) => p.toLowerCase() === first.toLowerCase()));
  return byProbe ? choiceLabel(byProbe) : first || t().fonts.default;
}

// ---------------------------------------------------------------------------
// 字号
// ---------------------------------------------------------------------------

/**
 * 有名字的字号（中文界面里的“初号”“小四”……，和 Word 一致）。英文界面没有这一套，只用磅值。
 */
export function namedSizes(): NamedSize[] {
  return t().fonts.namedSizes;
}

export const NUMERIC_SIZES: number[] = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

export function sizeLabel(pt: number): string {
  return namedSizes().find((s) => s.pt === pt)?.label ?? String(pt);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 字号框里可以带的单位（各种语言的写法都认：pt、磅）。 */
const UNIT_SUFFIX = new RegExp(`(?:${LANGS.map((lang) => escapeRegExp(catalog(lang).fonts.pointUnit)).join('|')})$`, 'i');

/** 解析用户在字号框里输入的内容：可以是数字，也可以是“小四”这样的名字（哪种界面语言下都认）。 */
export function parseSizeInput(input: string): number | null {
  const text = input.trim();
  if (!text) return null;
  const named = LANGS.flatMap((lang) => catalog(lang).fonts.namedSizes).find((s) => s.label === text);
  if (named) return named.pt;
  const n = Number(text.replace(UNIT_SUFFIX, '').trim());
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 2) / 2;
  return rounded >= 5 && rounded <= 144 ? rounded : null;
}
