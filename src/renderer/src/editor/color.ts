/**
 * 字的颜色和底色：两个标记，textColor 是字的颜色，highlight 是衬在字后面的底色。没有标记就是默认的：黑字，没有底色。
 *
 *   - 每种典型的颜色各一个（COLORS），不分深浅，也不能自己调。
 *   - 文档里存的是颜色的名字，不是色值：深色界面里，同一种颜色的字要亮一些、底要暗一些才看得清，由样式表按同一条规则去变
 *     （app.css 的 .jp-color、.jp-highlight）。
 *   - 元素上另外写着它在白纸上的色值，是给别的软件看的：文字复制到 Word、邮件里，颜色跟着过去。
 *   - 带着格式粘贴进来的颜色，换成这几种里最接近的一种（nearestColor）。
 */

import { Mark } from '@tiptap/core';

/** 每种颜色：字用的（在白纸上看得清），底用的（往纸的颜色里掺一点，见 WASH）。菜单上照这个顺序排。 */
export const COLORS = {
  red: { textColor: '#c9372c', highlight: '#ff5240' },
  orange: { textColor: '#c25a00', highlight: '#ff961e' },
  yellow: { textColor: '#9c7700', highlight: '#ffd600' },
  green: { textColor: '#2e7d3c', highlight: '#46be3c' },
  blue: { textColor: '#2864c7', highlight: '#3c8cff' },
  purple: { textColor: '#7d44b8', highlight: '#965af0' },
  gray: { textColor: '#77746c', highlight: '#807c74' },
} as const;

export type ColorName = keyof typeof COLORS;
export type ColorMark = 'textColor' | 'highlight';

export const COLOR_NAMES = Object.keys(COLORS) as ColorName[];

/** 底色掺多少。和 app.css 的 .jp-highlight 里写的是同一个数。 */
const WASH = 0.3;

/** 底色在白纸上是什么样：写给别的软件看的。页面上的由样式表来掺。 */
const onWhite = (hex: string): string =>
  `rgb(${[1, 3, 5].map((i) => Math.round(255 - (255 - parseInt(hex.slice(i, i + 2), 16)) * WASH)).join(', ')})`;

// ---------------------------------------------------------------------------
// 带着格式粘贴进来的颜色
// ---------------------------------------------------------------------------

/** 色相环上，到多少度为止算哪一种。 */
const HUES: readonly (readonly [number, ColorName])[] = [
  [15, 'red'],
  [42, 'orange'],
  [68, 'yellow'],
  [170, 'green'],
  [255, 'blue'],
  [330, 'purple'],
  [360, 'red'],
];

/**
 * 红绿蓝是这么多的一个颜色，最接近哪一种。null 是不算颜色，按默认的来：网页上每个字都写着自己的颜色和底色，
 * 绝大多数是近黑的字、白的底；深色的网页正好反过来。
 */
export function nearestColor(mark: ColorMark, r: number, g: number, b: number): ColorName | null {
  const paper = mark === 'highlight';
  const max = Math.max(r, g, b);
  const spread = max - Math.min(r, g, b);
  // 黑、白、灰。底色本来就浅，带一点点颜色也算
  if (spread < (paper ? 16 : 50)) return (paper ? max > 140 && max < 238 : max > 90 && max < 200) ? 'gray' : null;
  if (max < 90) return null; // 深得几乎是黑的
  const sixth = max === r ? (g - b) / spread : max === g ? 2 + (b - r) / spread : 4 + (r - g) / spread;
  const hue = (sixth * 60 + 360) % 360;
  return HUES.find(([end]) => hue < end)![1];
}

let dot: OffscreenCanvasRenderingContext2D | null = null;

/** CSS 里写的一个颜色（red、#c00、rgb(…)、半透明的……），盖在白纸上是多少。认不出来的写法就是白的。 */
function onPaper(css: string): Uint8ClampedArray {
  dot ??= new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
  for (const color of ['#fff', css]) {
    dot.fillStyle = color;
    dot.fillRect(0, 0, 1, 1);
  }
  return dot.getImageData(0, 0, 1, 1).data;
}

// ---------------------------------------------------------------------------
// 标记
// ---------------------------------------------------------------------------

function colorMark(name: ColorMark, css: 'color' | 'background-color', className: string): Mark {
  return Mark.create({
    name,
    // 套在加粗、下划线这些的外面：下划线、删除线的颜色跟着字走。字体、字号还在它外面，底色才和字一样高
    priority: 101,

    addAttributes() {
      return { color: { isRequired: true, validate: 'string', rendered: false } };
    },

    parseHTML() {
      return [
        // 网页上的链接，粘贴进来只有字（见 link.ts）：它的颜色是链接的样子，留着的话，看着像链接，却点不开
        {
          tag: 'a:not([data-jp-link])',
          getAttrs: (link) => {
            for (const el of [link, ...link.querySelectorAll<HTMLElement>('[style]')]) el.style.removeProperty(css);
            return false;
          },
        },
        {
          style: css,
          getAttrs: (value) => {
            const [r, g, b] = onPaper(value);
            const color = nearestColor(name, r!, g!, b!);
            return color ? { color } : false;
          },
        },
        // 外层写着红的、里层又写着黑的：里层是默认的
        { style: css, clearMark: (mark) => mark.type.name === name },
      ];
    },

    // 字的外面再套一层：底色画在外层，里层的字叠在所有的底色上面（见 app.css）
    renderHTML({ mark }) {
      const value = COLORS[mark.attrs.color as ColorName]?.[name];
      const look = value ? { class: className, style: `--c: ${value}; ${css}: ${name === 'highlight' ? onWhite(value) : value}` } : {};
      return name === 'highlight' ? ['span', look, ['span', 0]] : ['span', look, 0];
    },
  });
}

export const TextColor = colorMark('textColor', 'color', 'jp-color');
export const Highlight = colorMark('highlight', 'background-color', 'jp-highlight');
