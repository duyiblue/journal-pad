/** 导出成别的软件也能打开的文件：PDF，或者纯文字。这里是主进程（main/app/export.ts）和导出用的页面（renderer/src/exportPage.ts）之间的约定。 */

import type { Lang } from './i18n';
import type { ArticleMeta, DocJson, Note } from './types';

export type ExportFormat = 'pdf' | 'txt';

/** 用户在“导出”对话框里定下来的。 */
export interface ExportRequest {
  /** 导出哪些文章，按这个顺序。 */
  ids: string[];
  format: ExportFormat;
  /** 导出的 PDF 用这个文件的密码加密。纯文字不能加密。 */
  encrypt: boolean;
  /** 这个文件的密码。不加密的也要：打对了才导出。 */
  password: string;
}

/** 要导出的一篇文章。 */
export interface ExportEntry extends Pick<ArticleMeta, 'title' | 'inherent' | 'stars'> {
  category: string;
  tags: string[];
  doc: DocJson;
  notes: Note[];
}

/** 导出用的页面会做的几件事，由主进程一件一件叫它做。 */
export interface ExportPage {
  /** font、size：正文默认的字体、字号。articles：文件里每篇文章的标题和日期，引用显示的就是它们。 */
  start(setup: { lang: Lang; title: string; font: string; size: number; articles: Record<string, Pick<ArticleMeta, 'title' | 'inherent'>> }): void;
  /** 一篇文章写成纯文字。 */
  text(entry: ExportEntry): string;
  /** 一篇文章排到页面最后，返回它用到的图片（id）。 */
  add(entry: ExportEntry): string[];
  /** 交给页面一张图片，画到用着它的每一处。 */
  image(id: string, type: string, base64: string): Promise<void>;
  /** 等字体都读进来。之后就可以打印了。 */
  ready(): Promise<void>;
}
