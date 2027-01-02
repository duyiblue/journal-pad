/**
 * 图片：物体的一种主体（物体共同的规则见 figure.ts）。
 *
 * 节点里只记着图片在文件里的 id（src）和它原来有多大（像素，用来在图片读进来之前就占好地方）；
 * 图片本身存在文件里（主进程的 Vault），显示时现取（images.ts）。文件里找不到这张图时，显示“图片缺失”。
 *
 * 复制出去的图片在剪贴板里只是一个 id：粘贴回这个窗口时凭 id 找回图片；粘贴到别的窗口、别的文件里认不出来，
 * 图片不会跟过去（见 images.ts 的 carryImage / claimImage）。
 */

import { Node } from '@tiptap/core';
import type { Node as PMNode, Slice } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView, NodeView, ViewMutationRecord } from '@tiptap/pm/view';
import { isAssetId } from '../../../shared/assets';
import { t } from '../../../shared/i18n';
import { hasContent } from '../../../shared/text';
import type { DocJson } from '../../../shared/types';
import { addResizeHandles, figurePosOf, onFigureControl } from './figure';
import { acquireImage, carryImage, claimImage, dropLostImages } from './images';

/** 粘贴、拖进正文的图片文件交给谁（由 EditorController 提供）。at：放在哪儿（拖进来的放在松开鼠标的地方），省略就是光标处。 */
export interface ImageHost {
  insertFiles(files: File[], at?: number): void;
}

/** 页面上现在画着的图片（换界面语言时，“图片缺失”几个字要跟着换）。 */
const live = new Set<ImageView>();

export function relabelImages(): void {
  for (const view of live) view.relabel();
}

/** 存过盘了：文件里已经没有的图片，正显示着的当场改成“图片缺失”（见 images.ts 的 dropLostImages）。 */
export async function recheckImages(): Promise<void> {
  const lost = new Set(await dropLostImages());
  for (const view of live) if (lost.has(view.src)) view.reload();
}

class ImageView implements NodeView {
  readonly dom: HTMLElement;
  private readonly img: HTMLImageElement;
  private readonly label: HTMLElement;
  private held: ReturnType<typeof acquireImage> | null = null;
  private observer: IntersectionObserver | null = null;
  private readonly stopResize: () => void;
  private destroyed = false;

  constructor(
    private node: PMNode,
    view: EditorView,
    getPos: () => number | undefined,
  ) {
    this.dom = document.createElement('div');
    this.dom.className = 'jp-image';
    this.dom.contentEditable = 'false';
    this.img = document.createElement('img');
    this.img.alt = '';
    this.img.draggable = false;
    this.label = document.createElement('span');
    this.label.className = 'jp-image-missing';
    this.dom.append(this.img, this.label);
    this.stopResize = addResizeHandles(view, this.dom, figurePosOf(view, getPos));
    this.size();
    this.relabel();
    live.add(this);
    // 挂到页面上之后再看：滚到附近才去取图片，一篇文章里图片很多时不必一打开就全读进来。
    requestAnimationFrame(() => this.watch());
  }

  private watch(): void {
    if (this.destroyed || this.held) return;
    if (typeof IntersectionObserver === 'undefined') return this.load();
    const root = this.dom.closest('.editor-scroll, .history-doc');
    this.observer = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && this.load(), { root, rootMargin: '1500px 0px' });
    this.observer.observe(this.dom);
  }

  get src(): string {
    return String(this.node.attrs.src);
  }

  private load(): void {
    if (this.destroyed || this.held) return;
    this.observer?.disconnect();
    const held = (this.held = acquireImage(this.src));
    void held.url.then((url) => {
      if (this.held !== held) return;
      this.dom.classList.toggle('missing', url === null);
      if (url) this.img.src = url;
    });
  }

  /** 已经取来的那一张不作数了（换了一张，或者文件里没有它了）：重新取。 */
  reload(): void {
    this.held?.release();
    this.held = null;
    this.img.removeAttribute('src');
    this.load();
  }

  /** 图片读进来之前就按它的大小占好地方（宽度不超过正文那一栏，高度按比例）。 */
  private size(): void {
    const w = Number(this.node.attrs.width) > 0 ? Number(this.node.attrs.width) : 400;
    const h = Number(this.node.attrs.height) > 0 ? Number(this.node.attrs.height) : 300;
    this.dom.style.setProperty('--img-width', `${w}px`);
    this.dom.style.setProperty('--img-ratio', `${w} / ${h}`);
  }

  relabel(): void {
    this.label.textContent = t().figure.missing;
  }

  update(node: PMNode): boolean {
    if (node.type !== this.node.type) return false;
    const changed = node.attrs.src !== this.node.attrs.src;
    this.node = node;
    this.size();
    if (changed) this.reload();
    return true;
  }

  stopEvent(event: Event): boolean {
    return onFigureControl(event);
  }

  ignoreMutation(m: ViewMutationRecord): boolean {
    return m.type !== 'selection';
  }

  destroy(): void {
    this.destroyed = true;
    this.stopResize();
    this.observer?.disconnect();
    this.held?.release();
    this.held = null;
    live.delete(this);
  }
}

/** 剪贴板里只有图片文件（截图、复制的一张图片）时，是这些文件；还有文字的，粘贴的是文字，就是空的。 */
export function onlyFiles({ clipboardData }: ClipboardEvent, slice: Slice): File[] {
  const files = [...(clipboardData?.files ?? [])];
  return files.length && !hasContent({ type: 'doc', content: (slice.content.toJSON() as DocJson[] | null) ?? [] }) ? files : [];
}

/** 粘贴、拖进来的图片文件。 */
function filePlugin(host: ImageHost): Plugin {
  return new Plugin({
    key: new PluginKey('jpImageFiles'),
    props: {
      handlePaste(_view, event, slice) {
        const list = onlyFiles(event, slice);
        if (list.length) host.insertFiles(list);
        return list.length > 0;
      },
      handleDrop(view, event, _slice, moved) {
        const list = [...(event.dataTransfer?.files ?? [])];
        if (moved || !list.length) return false;
        host.insertFiles(list, view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos);
        return true;
      },
    },
  });
}

export function ImageNode(host?: ImageHost): Node {
  return Node.create({
    name: 'image',
    group: 'figureBody',
    atom: true,
    // 不能单独选中图片：点它选中的是整个物体（见 figure.ts）。
    selectable: false,

    addAttributes() {
      // 每一项都写明类型：从文件里读出来的哪一项不对，这篇文章就按“含有不认识的内容”只读打开（见 buildDoc.ts）。
      return {
        src: { default: '', validate: 'string', parseHTML: (el: HTMLElement) => el.getAttribute('data-jp-image') ?? '', renderHTML: () => ({}) },
        width: { default: 0, validate: 'number', parseHTML: (el: HTMLElement) => Number(el.getAttribute('width')) || 0 },
        height: { default: 0, validate: 'number', parseHTML: (el: HTMLElement) => Number(el.getAttribute('height')) || 0 },
      };
    },

    parseHTML() {
      return [{ tag: 'img[data-jp-image]', getAttrs: (el: HTMLElement) => (claimImage(el.getAttribute('data-jp-image')) ? null : false) }];
    },

    // 复制出去的样子：一个只带 id 的 <img>（别的软件里看不到图）；记下来，粘贴回这个窗口时认得出（见 images.ts）。
    renderHTML({ node, HTMLAttributes }) {
      const src = String(node.attrs.src);
      if (isAssetId(src)) carryImage(src);
      return ['img', { ...HTMLAttributes, 'data-jp-image': src, alt: '' }];
    },

    renderText: () => '',

    addNodeView() {
      return ({ node, view, getPos }) => new ImageView(node, view, getPos);
    },

    addProseMirrorPlugins() {
      return host ? [filePlugin(host)] : [];
    },
  });
}
