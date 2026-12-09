/**
 * 字体与字号的可选项。
 *
 * 常用中文字体在 macOS 和 Windows 上名字不同（宋体：Songti SC / SimSun），
 * 所以文档里存的是一组候选字体（font-family 栈），换一台电脑也能显示成相近的字体。
 */

export interface FontChoice {
  /** 菜单里显示的名字。 */
  label: string;
  /** 写进文档的 font-family 值。 */
  value: string;
  /** 用来判断本机是否装有这种字体的字体名（任一存在即可）。 */
  probes: string[];
}

export const CURATED_FONTS: FontChoice[] = [
  { label: '宋体', value: '"Songti SC", SimSun, "Noto Serif CJK SC", serif', probes: ['Songti SC', 'SimSun', 'Noto Serif CJK SC'] },
  { label: '黑体', value: '"Heiti SC", SimHei, "Noto Sans CJK SC", sans-serif', probes: ['Heiti SC', 'SimHei', 'Noto Sans CJK SC'] },
  { label: '苹方', value: '"PingFang SC", sans-serif', probes: ['PingFang SC'] },
  { label: '微软雅黑', value: '"Microsoft YaHei", sans-serif', probes: ['Microsoft YaHei'] },
  { label: '楷体', value: '"Kaiti SC", KaiTi, STKaiti, serif', probes: ['Kaiti SC', 'KaiTi', 'STKaiti'] },
  { label: '仿宋', value: 'STFangsong, FangSong, serif', probes: ['STFangsong', 'FangSong'] },
  { label: '圆体', value: '"Yuanti SC", YouYuan, sans-serif', probes: ['Yuanti SC', 'YouYuan'] },
  { label: '行楷', value: '"Xingkai SC", STXingkai, cursive', probes: ['Xingkai SC', 'STXingkai'] },
  { label: '隶书', value: '"Baoli SC", LiSu, STLiti, serif', probes: ['Baoli SC', 'LiSu', 'STLiti'] },
  { label: 'Arial', value: 'Arial, sans-serif', probes: ['Arial'] },
  { label: 'Helvetica Neue', value: '"Helvetica Neue", Helvetica, sans-serif', probes: ['Helvetica Neue'] },
  { label: 'Times New Roman', value: '"Times New Roman", Times, serif', probes: ['Times New Roman'] },
  { label: 'Georgia', value: 'Georgia, serif', probes: ['Georgia'] },
  { label: 'Palatino', value: 'Palatino, "Palatino Linotype", serif', probes: ['Palatino', 'Palatino Linotype'] },
  { label: 'Verdana', value: 'Verdana, sans-serif', probes: ['Verdana'] },
  { label: 'Courier New', value: '"Courier New", Courier, monospace', probes: ['Courier New'] },
  { label: 'Menlo', value: 'Menlo, Consolas, monospace', probes: ['Menlo', 'Consolas'] },
];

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

let curatedCache: FontChoice[] | null = null;

/** 常用字体里本机实际装有的那些。 */
export function availableCuratedFonts(): FontChoice[] {
  curatedCache ??= CURATED_FONTS.filter((f) => f.probes.some(isFontAvailable));
  return curatedCache;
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
  if (!value) return '默认字体';
  const hit = CURATED_FONTS.find((f) => f.value === value);
  if (hit) return hit.label;
  const first = value.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
  const byProbe = CURATED_FONTS.find((f) => f.probes.some((p) => p.toLowerCase() === first.toLowerCase()));
  return byProbe ? byProbe.label : first || '默认字体';
}

// ---------------------------------------------------------------------------
// 字号
// ---------------------------------------------------------------------------

export interface SizeChoice {
  label: string;
  pt: number;
}

export const NAMED_SIZES: SizeChoice[] = [
  { label: '初号', pt: 42 },
  { label: '小初', pt: 36 },
  { label: '一号', pt: 26 },
  { label: '小一', pt: 24 },
  { label: '二号', pt: 22 },
  { label: '小二', pt: 18 },
  { label: '三号', pt: 16 },
  { label: '小三', pt: 15 },
  { label: '四号', pt: 14 },
  { label: '小四', pt: 12 },
  { label: '五号', pt: 10.5 },
  { label: '小五', pt: 9 },
  { label: '六号', pt: 7.5 },
];

export const NUMERIC_SIZES: number[] = [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72];

export function sizeLabel(pt: number): string {
  return NAMED_SIZES.find((s) => s.pt === pt)?.label ?? String(pt);
}

/** 解析用户在字号框里输入的内容：可以是数字，也可以是“小四”这样的名字。 */
export function parseSizeInput(input: string): number | null {
  const t = input.trim();
  if (!t) return null;
  const named = NAMED_SIZES.find((s) => s.label === t);
  if (named) return named.pt;
  const n = Number(t.replace(/(pt|磅)$/i, ''));
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n * 2) / 2;
  return rounded >= 5 && rounded <= 144 ? rounded : null;
}
