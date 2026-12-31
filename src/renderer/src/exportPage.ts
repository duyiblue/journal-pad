/**
 * 导出用的页面：把一篇篇文章排好，等主进程打印成 PDF；或者写成纯文字交回去。它在一个不显示的窗口里（见 main/app/export.ts）。
 *
 * 正文用编辑器来画——文档模型、样式表都是同一套，所以软件里是什么样，PDF 里就是什么样，以后正文里多了别的东西也不用在这里另写一遍。
 * 编辑器只有一个：放进一篇，把它画出来的样子拷一份留下，再放下一篇。
 */

import { Editor } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { ExportPage } from '../../shared/export';
import { setLang } from '../../shared/i18n';
import { openable } from '../../shared/link';
import { createExtensions } from './editor/extensions';
import { SYSTEM_FONT_STACK } from './editor/fonts';
import { noteLabel, notesIn, quoteOf, type NoteGroup } from './editor/notes';
import { aboutOf, entryText, headingOf, openEntry, writtenAt } from './exportText';
import { applyDocumentLang } from './i18n';
import './styles/app.css';
import './styles/export.css';
import './styles/fonts';

/** 图片最多留这么宽（像素）：正文那一栏在纸上宽 17 厘米，这样是每英寸 240 个点，再多就只是让文件变大。 */
const IMAGE_WIDTH = 1600;

let articles: Parameters<ExportPage['start']>[0]['articles'] = {};
/** 排好的一篇篇文章。全部排完才放到页面上：早放上去，每加一篇，前面的都要跟着重排一遍。 */
const entries = document.createDocumentFragment();
/** 正在放进编辑器的这一篇，夹在正文里的批注（一组一个元素）。 */
const noteBoxes = new Map<string, HTMLElement>();

const editor = new Editor({
  element: document.createElement('div'),
  extensions: createExtensions({
    cite: { lookup: (id) => (articles[id] ? { ...articles[id], trashed: false } : null) },
    links: { open: () => undefined },
    notes: { element: (key) => noteBoxes.get(key)! },
  }),
  editable: false,
  injectCSS: false,
  editorProps: { attributes: { class: 'jp-doc' } },
});

function el(tag: string, className: string, ...children: (string | Node)[]): HTMLElement {
  const element = document.createElement(tag);
  element.className = className;
  element.append(...children);
  return element;
}

/** 一组批注，和软件里画的一样（见 components/Notes.tsx），只是没有按钮。 */
function notesBox(group: NoteGroup, groups: readonly NoteGroup[]): HTMLElement {
  const label = noteLabel(group.kind, quoteOf(group, groups));
  const notes = group.notes.map((note) => el('article', 'jp-note', el('header', 'jp-note-head', el('time', '', writtenAt(note))), el('div', 'jp-note-text', note.text)));
  return el('div', 'jp-notes', ...(label ? [el('div', 'jp-note-label', label)] : []), ...notes);
}

function imagesIn(doc: PMNode): string[] {
  const ids: string[] = [];
  doc.descendants((node) => void (node.type.name === 'image' && ids.push(String(node.attrs.src))));
  return ids;
}

/** 太大的图片缩小一点；PDF 里只放 JPEG 和 PNG，别的格式也在这里换成 JPEG。 */
async function forPaper(blob: Blob): Promise<Blob> {
  const image = await createImageBitmap(blob);
  const scale = Math.min(1, IMAGE_WIDTH / image.width);
  if (scale === 1 && /jpeg|png/.test(blob.type)) return blob;
  const canvas = new OffscreenCanvas(Math.round(image.width * scale), Math.round(image.height * scale));
  const paper = canvas.getContext('2d')!;
  paper.fillStyle = '#fff';
  paper.fillRect(0, 0, canvas.width, canvas.height);
  paper.imageSmoothingQuality = 'high';
  paper.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
}

const page: ExportPage = {
  start(setup) {
    articles = setup.articles;
    setLang(setup.lang);
    applyDocumentLang(setup.lang);
    document.title = setup.title;
    document.body.style.setProperty('--doc-font', setup.font || SYSTEM_FONT_STACK);
    document.body.style.setProperty('--doc-size', `${setup.size}pt`);
  },

  text: (entry) => entryText(entry, openEntry(editor, entry)),

  add(entry) {
    const state = openEntry(editor, entry);
    const { groups } = notesIn(state);
    const images = imagesIn(state.doc);
    noteBoxes.clear();
    for (const group of groups) noteBoxes.set(group.key, notesBox(group, groups));
    editor.view.updateState(state);
    const body = editor.view.dom.cloneNode(true) as HTMLElement;
    body.querySelectorAll<HTMLElement>('.jp-image').forEach((box, i) => {
      box.dataset.src = images[i]!;
      box.classList.add('missing'); // 等主进程把图片交过来；一直没有的，就是真的缺了
    });
    // 编辑器里的链接是 <span>（见 editor/link.ts）；换成真的链接，在 PDF 里才点得开
    for (const span of body.querySelectorAll<HTMLElement>('.jp-link')) {
      const link = document.createElement('a');
      link.className = span.className;
      link.href = openable(span.dataset.jpLink!) ?? '';
      link.append(...span.childNodes);
      span.replaceWith(link);
    }
    // 正文之后的批注：先是批最后一段的；隔一道线，是批整篇的，和批的那段话已经不在正文里的
    const after = (passage: boolean): HTMLElement[] =>
      groups.filter((group) => !group.inside && (group.kind === 'passage') === passage).map((group) => noteBoxes.get(group.key)!);
    const section = el('section', 'entry', el('h1', '', headingOf(entry)), el('p', 'entry-about', aboutOf(entry)), body, ...after(true));
    if (after(false).length > 0) section.append(el('div', 'notes-end', ...after(false)));
    entries.append(section);
    return images;
  },

  async image(id, type, base64) {
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const url = URL.createObjectURL(await forPaper(new Blob([bytes], { type })));
    for (const box of entries.querySelectorAll(`[data-src="${CSS.escape(id)}"]`)) {
      box.classList.remove('missing');
      const img = box.querySelector('img')!;
      img.src = url;
      await img.decode();
    }
  },

  async ready() {
    document.body.append(entries);
    // 自带的中文字体切成了一百来片，排版时用到哪一片才读哪一片
    do {
      document.body.getBoundingClientRect();
      await document.fonts.ready;
    } while (document.fonts.status === 'loading');
  },
};

Object.assign(window, { exportPage: page });
