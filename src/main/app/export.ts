/**
 * 导出：把几篇文章排成一份 PDF，或者写成纯文字。
 *
 * 在一个从不显示的窗口里做（renderer/src/exportPage.ts）：文章一篇一篇交给它，它用编辑器排好，由 Chromium 打印成 PDF。做完就关掉。
 * 全程在内存里，不写临时文件。加密见 encryptPdf.ts，核对密码、选位置、写文件见 ipc.ts 的 exportArticles。
 */

import { BrowserWindow } from 'electron';
import type { ExportEntry, ExportFormat, ExportPage } from '../../shared/export';
import { getLang } from '../../shared/i18n';
import type { Prefs } from '../../shared/types';
import type { FileSession } from '../fileSession';
import { loadPage } from './windows';

/** 纯文字里，一篇和下一篇之间。 */
const BETWEEN = `\n\n\n${'='.repeat(40)}\n\n\n`;

function entryOf({ vault }: FileSession, id: string): ExportEntry {
  const { title, inherent, stars, categoryId, tagIds } = vault.getMeta(id);
  const category = vault.categories.find((c) => c.id === categoryId)!.name;
  const tags = vault.tags.filter((tag) => tagIds.includes(tag.id)).map((tag) => tag.name);
  return { title, inherent, stars, category, tags, doc: vault.getDoc(id), notes: vault.getNotes(id) };
}

/** title：PDF 自己的标题。 */
export async function renderArticles(session: FileSession, ids: readonly string[], format: ExportFormat, title: string, prefs: Prefs): Promise<Buffer> {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  const { webContents } = win;
  const call = <K extends keyof ExportPage>(step: K, ...args: Parameters<ExportPage[K]>): Promise<Awaited<ReturnType<ExportPage[K]>>> =>
    webContents.executeJavaScript(`exportPage.${step}(${args.map((arg) => JSON.stringify(arg)).join(', ')})`);
  try {
    await loadPage(win, 'export.html');
    const articles = Object.fromEntries(session.vault.listMetas().map(({ id, title, inherent }) => [id, { title, inherent }]));
    await call('start', { lang: getLang(), title, font: prefs.defaultFontFamily, size: prefs.defaultFontSize, articles });
    if (format === 'txt') {
      const texts: string[] = [];
      for (const id of ids) texts.push(await call('text', entryOf(session, id)));
      return Buffer.from(`${texts.join(BETWEEN)}\n`);
    }
    const images = new Set<string>();
    for (const id of ids) for (const image of await call('add', entryOf(session, id))) images.add(image);
    for (const id of images) {
      // 找不到的、读不出来的，页面上写着“图片缺失”，别的照样导出
      const image = await session.readImage(id).catch(() => null);
      if (image) await call('image', id, image.type, Buffer.from(image.bytes).toString('base64')).catch(() => undefined);
    }
    await call('ready');
    // 目录（书签）是从标题来的，要连同“带标签的 PDF”一起开才有
    return await webContents.printToPDF({ preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true, generateDocumentOutline: true });
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
