/**
 * 用一份完全独立的 Python 实现（tools/decrypt.py，只照着格式文档写）来解密软件写出的文件，
 * 交叉验证“磁盘上的格式 = 文档里写的格式”。
 * 机器上没有 Python 或 cryptography 包时自动跳过。
 */

import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FileSession } from '../../src/main/fileSession';
import { doc, makeTempEnv, type TempEnv } from './helpers';

const TOOL = join(__dirname, '..', '..', 'tools', 'decrypt.py');

function findPython(): string | null {
  for (const bin of ['python3', 'python']) {
    const r = spawnSync(bin, ['-c', 'import cryptography, hashlib; hashlib.scrypt'], { stdio: 'ignore' });
    if (r.status === 0) return bin;
  }
  return null;
}

const python = findPython();

describe.skipIf(!python)('与独立的 Python 解密实现互通', () => {
  let t: TempEnv;
  beforeAll(async () => {
    t = await makeTempEnv();
  });
  afterAll(async () => {
    await t.cleanup();
  });

  it('Python 能解开文件，并得到完全一致的内容', async () => {
    const password = 'pässwörd-密码-🔑';
    const s = await FileSession.create(t.file(), password, t.env);
    const diary = s.vault.addCategory('日记', t.clock.now).id;
    const school = s.vault.addTag('学校', t.clock.now).id;
    const long = doc('第一段：' + '很长的中文内容，用来触发压缩。'.repeat(40), 'English paragraph too.', '');
    const a = s.vault.createArticle(
      { categoryId: diary, title: '第一篇', doc: long, tagIds: [school], inherent: '2026-12-01T08:00:00' },
      t.clock.now,
    ).id;
    const b = s.vault.createArticle({ categoryId: diary, title: '短', doc: doc('短') }, t.clock.now).id;
    await s.save();
    s.vault.updateArticle(a, { doc: doc('改过之后的版本') }, t.clock.now + 1000);
    s.vault.trash([b], t.clock.now + 2000);
    await s.save();
    await s.close('discard');

    const out = execFileSync(python!, [TOOL, t.file(), '--json', '-'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: password },
      maxBuffer: 64 * 1024 * 1024,
    }).toString('utf8');
    const db = JSON.parse(out) as {
      categories: { id: string; name: string }[];
      tags: { name: string }[];
      articles: {
        id: string;
        title: string;
        inherent: string;
        deleted: number | null;
        doc: unknown;
        versions: { doc: unknown }[];
      }[];
    };
    expect(db.categories.map((c) => c.name)).toEqual(['日记']);
    expect(db.tags.map((x) => x.name)).toEqual(['学校']);
    const pa = db.articles.find((x) => x.id === a)!;
    const pb = db.articles.find((x) => x.id === b)!;
    expect(pa.title).toBe('第一篇');
    expect(pa.inherent).toBe('2026-12-01T08:00:00');
    expect(pa.doc).toEqual(doc('改过之后的版本'));
    expect(pa.versions.length).toBe(1);
    expect(pa.versions[0]!.doc).toEqual(long);
    expect(pb.deleted).toBe(t.clock.now + 2000);
    expect(pb.doc).toEqual(doc('短'));

    const listing = execFileSync(python!, [TOOL, t.file(), '--list'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: password },
    }).toString('utf8');
    expect(listing).toContain('第一篇');
    expect(listing).toContain('[日记]');
  });

  it('密码错误时 Python 实现同样打不开', async () => {
    const r = spawnSync(python!, [TOOL, t.file(), '--list'], {
      env: { ...process.env, JOURNAL_PAD_PASSWORD: 'wrong password' },
    });
    expect(r.status).toBe(1);
    expect(r.stderr.toString('utf8')).toContain('密码不正确');
    expect(r.stdout.toString('utf8')).toBe('');
  });
});
