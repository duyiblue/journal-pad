/**
 * 给一份 PDF 加上打开密码（导出时用，见 app/export.ts）。做法是 PDF 标准（ISO 32000-2）里最强的那一种：AES-256，
 * “预览”、Acrobat、各种浏览器都认。
 *
 * 只认 Chromium 打印出来的那种结构：一个个对象从头排到尾，后面是一张表，写着每个对象从哪儿开始（xref）。
 * 照着抄一遍，每个对象里的字符串和流都换成密文，最后加上一个对象，写明怎样解密。结构对不上就抛错：宁可不导出，也不能漏掉一处没加密。
 *
 * 密码换算成密钥的算法是标准规定的，算一遍不到一毫秒；.jp 文件的 scrypt 要半秒。所以密码太短的话，PDF 比 .jp 文件好猜得多。
 */

import { createCipheriv, createHash, randomBytes } from 'node:crypto';

function aes(mode: '128-cbc' | '256-cbc' | '256-ecb', key: Buffer, iv: Buffer | null, data: Buffer, pad = false): Buffer {
  const cipher = createCipheriv(`aes-${mode}`, key, iv).setAutoPadding(pad);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

/** 标准里的算法 2.B：由密码和盐算出 32 字节。至少 64 轮；之后看密文的最后一个字节，决定还要不要接着算。 */
function hash(password: Buffer, salt: Buffer, user: Buffer): Buffer {
  let k = createHash('sha256').update(password).update(salt).update(user).digest();
  for (let round = 0, last = 0; round < 64 || last > round - 32; round++) {
    const block = Buffer.concat([password, k, user]);
    const e = aes('128-cbc', k.subarray(0, 16), k.subarray(16, 32), Buffer.concat(Array<Buffer>(64).fill(block)));
    k = createHash(['sha256', 'sha384', 'sha512'][e.subarray(0, 16).reduce((a, b) => a + b, 0) % 3]!).update(e).digest();
    last = e.at(-1)!;
  }
  return k.subarray(0, 32);
}

/** 用一个密码把文件的密钥锁起来：头一项用来认密码，第二项是锁着的密钥。 */
function lock(key: Buffer, password: string, user: Buffer = Buffer.alloc(0)): [check: Buffer, locked: Buffer] {
  const pw = Buffer.from(password, 'utf8').subarray(0, 127);
  const [checkSalt, keySalt] = [randomBytes(8), randomBytes(8)];
  return [Buffer.concat([hash(pw, checkSalt, user), checkSalt, keySalt]), aes('256-cbc', hash(pw, keySalt, user), Buffer.alloc(16), key)];
}

const hex = (bytes: Buffer): string => `<${bytes.toString('hex')}>`;

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

/** 一个字符串原来的字节：(…) 里带着反斜杠转义，<…> 里是十六进制。 */
function stringBytes(token: string): Buffer {
  if (token[0] === '<') return Buffer.from(token.slice(1, -1).replace(/\s/g, ''), 'hex');
  const text = token.slice(1, -1).replace(/\\([0-7]{1,3}|[^])/g, (_, c: string) => (/[0-7]/.test(c) ? String.fromCharCode(parseInt(c, 8)) : (ESCAPES[c] ?? c)));
  return Buffer.from(text, 'latin1');
}

export function encryptPdf(pdf: Buffer, password: string): Buffer {
  const tail = /^xref\n0 (\d+)\n((?:\d{10} \d{5} [nf][ \r]\n)+)trailer\n<<([^]*)>>\nstartxref\n(\d+)\n%%EOF\s*$/.exec(
    pdf.subarray(pdf.lastIndexOf('xref\n0 ')).toString('latin1'),
  );
  const table = tail?.[2]!.split('\n').filter(Boolean) ?? [];
  if (!tail || table.length !== Number(tail[1]) || /\/(Prev|XRefStm|Encrypt)\b/.test(tail[3]!)) throw new Error('unexpected PDF structure');
  const end = Number(tail[4]);

  const key = randomBytes(32);
  const seal = (data: Buffer): Buffer => {
    const iv = randomBytes(16);
    return Buffer.concat([iv, aes('256-cbc', key, iv, data, true)]);
  };
  // 打进去的密码，各种阅读器换算成字节的办法不一样：Chrome 照原样，macOS 的“预览”先规整一遍（é 拆成 e 和重音符，全角换成半角）。
  // 一份 PDF 正好可以有两个密码（本来是给作者和读者各一个）：两种写法各锁一把，哪种都打得开。英文字母、数字、汉字两种写法一样
  const [u, ue] = lock(key, password.normalize('NFKD'));
  const [o, oe] = lock(key, password.normalize('NFC'), u);
  const allowed = Buffer.from([0xfc, 0xff, 0xff, 0xff]); // 打开之后什么都能做（复制、打印……）；写成数是 -4
  const perms = aes('256-ecb', key, null, Buffer.concat([allowed, Buffer.alloc(4, 0xff), Buffer.from('Tadb'), randomBytes(4)]));

  const out: Buffer[] = [];
  let at = 0;
  const put = (part: Buffer | string): void => {
    const bytes = typeof part === 'string' ? Buffer.from(part, 'latin1') : part;
    out.push(bytes);
    at += bytes.length;
  };
  /** 对象里流以外的部分：字符串换成密文，别的照抄。 */
  const sealStrings = (text: string): string =>
    text.replace(/<<|\((?:[^\\()]|\\[^])*\)|<[0-9A-Fa-f\s]*>/g, (token) => (token === '<<' ? token : hex(seal(stringBytes(token)))));

  /** 每个对象从哪儿开始；空着的号码是 null。一个对象到下一个开始的地方为止。 */
  const starts = table.map((line) => (line[17] === 'n' ? Number(line.slice(0, 10)) : null));
  const sorted = [...starts.filter((start) => start !== null), end].sort((a, b) => a - b);
  const ends = new Map(sorted.map((start, i) => [start, sorted[i + 1]]));
  const moved: (number | null)[] = [];
  put('%PDF-2.0\n%');
  put(Buffer.from([0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // 几个不是文字的字节：告诉别的程序这不是文本文件
  for (const [i, start] of starts.entries()) {
    moved.push(start === null ? null : at);
    if (start === null) continue;
    const object = pdf.subarray(start, ends.get(start));
    const head = object.indexOf('stream\n');
    const dict = object.subarray(0, head === -1 ? object.length : head).toString('latin1');
    if (!dict.startsWith(`${i} 0 obj\n`)) throw new Error('unexpected PDF object');
    if (head === -1) {
      put(sealStrings(dict));
      continue;
    }
    const length = Number(/\/Length (\d+)(?! \d+ R)/.exec(dict)?.[1]);
    const from = head + 'stream\n'.length;
    if (!/^\s*endstream\s+endobj\s*$/.test(object.subarray(from + length).toString('latin1'))) throw new Error('unexpected PDF stream');
    const data = seal(object.subarray(from, from + length));
    put(sealStrings(dict.replace(/\/Length \d+/, `/Length ${data.length}`)));
    put('stream\n');
    put(data);
    put('\nendstream\nendobj\n');
  }

  const n = starts.length;
  moved.push(at);
  put(`${n} 0 obj\n<</Filter /Standard /V 5 /R 6 /Length 256 /P -4 /U ${hex(u)} /UE ${hex(ue)} /O ${hex(o)} /OE ${hex(oe)} /Perms ${hex(perms)}\n`);
  put('/CF <</StdCF <</CFM /AESV3 /AuthEvent /DocOpen /Length 32>>>> /StmF /StdCF /StrF /StdCF>>\nendobj\n');
  const xref = at;
  const id = hex(randomBytes(16));
  put(`xref\n0 ${n + 1}\n`);
  put(moved.map((offset) => (offset === null ? '0000000000 65535 f \n' : `${String(offset).padStart(10, '0')} 00000 n \n`)).join(''));
  put(`trailer\n<<${tail[3]!.replace(/\/Size \d+/, `/Size ${n + 1}`)}\n/Encrypt ${n} 0 R\n/ID [${id}${id}]>>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(out);
}
