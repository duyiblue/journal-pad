/**
 * 给 PDF 加密码（src/main/encryptPdf.ts）。加密得对不对，由 macOS 自带的 PDFKit 说了算：它打得开，里面的字、标题、目录一样，才算对。
 * 真的导出、真的由 Chromium 打印的 PDF 见 tests/e2e/export.e2e.ts。
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptPdf } from '../../src/main/encryptPdf';
import { readPdf } from '../pdfkit';

const PLACEHOLDER = '(\\\\ \\(a\\) \\101\\n)';

/** 照 Chromium 的写法拼一份 PDF：一页字，一条目录，一个标题。objects：每个对象里写什么，从 1 号数起；null 是空着的号码。 */
function makePdf(objects: (string | null)[], trailer = `/Size ${objects.length + 1}\n/Root 1 0 R\n/Info 2 0 R`): Buffer {
  let body = '%PDF-1.4\n%\xd3\xeb\xe9\xe1\n';
  const table = ['0000000000 65535 f '];
  for (const [i, object] of objects.entries()) {
    table.push(object === null ? '0000000000 65535 f ' : `${String(body.length).padStart(10, '0')} 00000 n `);
    if (object !== null) body += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const start = body.length;
  return Buffer.from(`${body}xref\n0 ${table.length}\n${table.join('\n')}\ntrailer\n<<${trailer}>>\nstartxref\n${start}\n%%EOF\n`, 'latin1');
}

/** 流里故意有像是另一个对象开头、结尾的字节。 */
const PAGE = 'BT /F1 24 Tf 72 700 Td (Quiet words) Tj ET\n% endstream endobj stream\n% 9 0 obj <</Length 3>> (';
const OBJECTS = [
  '<</Type /Catalog\n/Pages 3 0 R\n/Outlines 7 0 R>>',
  `<</Title <FEFF6D778FB9>\n/Creator ${PLACEHOLDER}\n/Producer ()>>`,
  '<</Type /Pages\n/Kids [4 0 R]\n/Count 1>>',
  '<</Type /Page\n/Parent 3 0 R\n/MediaBox [0 0 595 842]\n/Resources <</Font <</F1 6 0 R>>>>\n/Contents 5 0 R>>',
  `<</Length ${PAGE.length}>> stream\n${PAGE}\nendstream`,
  '<</Type /Font\n/Subtype /Type1\n/BaseFont /Helvetica>>',
  '<</Type /Outlines\n/First 9 0 R\n/Last 9 0 R\n/Count 1>>',
  null,
  '<</Title (A \\(small\\) stream)\n/Parent 7 0 R\n/Dest [4 0 R /Fit]>>',
];

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'jp-pdf-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function save(pdf: Buffer): string {
  const path = join(dir, 'a.pdf');
  writeFileSync(path, pdf);
  return path;
}

describe.skipIf(process.platform !== 'darwin')('加密之后，用系统的 PDFKit 打开', () => {
  it('密码对才打得开；里面的字、标题、目录和原来一样', () => {
    const plain = readPdf(save(makePdf(OBJECTS)));
    expect(plain).toMatchObject({ locked: false, opened: true, title: '海边', outline: ['A (small) stream'], text: 'Quiet words' });
    const path = save(encryptPdf(makePdf(OBJECTS), '我的密码 123'));
    expect(readPdf(path, '我的密码 123')).toEqual({ ...plain, locked: true });
    for (const wrong of ['', '我的密码 124', 'x']) expect(readPdf(path, wrong)).toMatchObject({ locked: true, opened: false });
  });

  it('带重音的字母、全角的字和标点、很长的密码，都打得开', () => {
    for (const password of ['päss wörd', '密码，１２３！', '①Å 한글', '很长的密码'.repeat(20)]) {
      expect(readPdf(save(encryptPdf(makePdf(OBJECTS), password)), password).text, password).toBe('Quiet words');
    }
  });
});

it('加密之后，原来的字一处都不剩；同一份 PDF 每次加密出来的都不一样', () => {
  const pdf = makePdf(OBJECTS);
  const [a, b] = [encryptPdf(pdf, 'secret'), encryptPdf(pdf, 'secret')];
  for (const secret of ['Quiet', 'FEFF6D778FB9', 'feff6d778fb9', 'small', '\\101', 'secret']) expect(a.includes(secret), secret).toBe(false);
  expect(a.includes('/BaseFont /Helvetica')).toBe(true); // 名字、数字不是内容，标准规定照原样留着
  expect(a.equals(b)).toBe(false);
});

it('结构和 Chromium 打印出来的不一样：宁可报错，也不留下没加密的', () => {
  const bad = {
    后来改过的: makePdf(OBJECTS, '/Size 10\n/Root 1 0 R\n/Prev 18'),
    已经加密的: encryptPdf(makePdf(OBJECTS), 'secret'),
    流的长度写在别处的: makePdf(OBJECTS.map((o) => o && o.replace(/\/Length \d+/, '/Length 6 0 R'))),
    流的长度不对的: makePdf(OBJECTS.map((o) => o && o.replace(/\/Length \d+/, '/Length 5'))),
    对象的位置不对的: Buffer.from(makePdf(OBJECTS).toString('latin1').replace(/(\d{10}) 00000 n/, '0000000003 00000 n'), 'latin1'),
    没有对象表的: Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\nstartxref\n9\n%%EOF\n'),
    空的: Buffer.alloc(0),
  };
  for (const [name, pdf] of Object.entries(bad)) expect(() => encryptPdf(pdf, 'secret'), name).toThrow('unexpected PDF');
});
