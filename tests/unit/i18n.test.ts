/**
 * 界面语言：两套文案逐项对应、英文里没有混进中文、带参数的文案两边都能正常生成；
 * 源码里没有漏在文案表外面的中文；换语言之后，错误信息、日期、兜底建的类别名都跟着变；选择记在本机配置里。
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { parseAst } from 'rolldown/parseAst';
import { afterEach, describe, expect, it } from 'vitest';
import { AppConfig } from '../../src/main/app/config';
import { Vault } from '../../src/main/vault';
import { APP_NAME } from '../../src/shared/brand';
import { describeFsError, JournalPadError, toErrorInfo } from '../../src/shared/errors';
import {
  catalog,
  getLang,
  guessLang,
  isLang,
  LANGS,
  languageMenuLabel,
  onLangChange,
  setLang,
  t,
  type HelpSection,
  type Lang,
} from '../../src/shared/i18n';
import { formatStamp, formatStampDate, stampWeekday } from '../../src/shared/time';
import { doc, payloadOf, vaultOf } from './helpers';

const ROOT = join(__dirname, '..', '..');
const T0 = Date.UTC(2026, 11, 8, 12, 0, 0);

afterEach(() => setLang('zh')); // 测试默认用中文（其他测试按中文断言）

/** 汉字、中日文标点、全角字符。（“”‘’…—› 这些是通用标点，英文里也用。） */
function hasCjk(s: string): boolean {
  for (const ch of s) {
    const cp = ch.codePointAt(0)!;
    if (
      (cp >= 0x2e80 && cp <= 0x2fdf) ||
      (cp >= 0x3000 && cp <= 0x303f) ||
      (cp >= 0x3040 && cp <= 0x30ff) ||
      (cp >= 0x3400 && cp <= 0x4dbf) ||
      (cp >= 0x4e00 && cp <= 0x9fff) ||
      (cp >= 0xf900 && cp <= 0xfaff) ||
      (cp >= 0xfe30 && cp <= 0xfe4f) ||
      (cp >= 0xff01 && cp <= 0xff60) ||
      (cp >= 0x20000 && cp <= 0x3ffff)
    ) {
      return true;
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// 两套文案
// ---------------------------------------------------------------------------

type Leaf = { path: string; value: unknown };

function leaves(obj: unknown, path = ''): Leaf[] {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    return Object.entries(obj).flatMap(([k, v]) => leaves(v, path ? `${path}.${k}` : k));
  }
  return [{ path, value: obj }];
}

/** 参数里放这样的记号，检查它在两种语言的结果里都出现（翻译时没把参数弄丢）。 */
const A = '⟨a⟩';
const B = '⟨b⟩';
const C = '⟨c⟩';

/**
 * 参数不全是字符串的文案，在这里给几组像样的参数（复数、真假两种情况都走一遍）。
 * 没列在这里的，按“每个参数都是字符串”去调用；新加了带数字、枚举参数的文案，测试会提示把它补到这里。
 */
const SAMPLES: Record<string, unknown[][]> = {
  'time.date': [
    [2026, 12, 8, A],
    [2026, 1, 31, null],
  ],
  'time.yearMonth': [[2026, 12]],
  'time.year': [[2026]],
  'time.month': [[1], [12]],
  'time.monthShort': [[1], [12]],
  'common.words': [[0], [1], [12345]],
  'common.bytes': [[3 * 1024 * 1024], [1.5 * 1024 ** 3]],
  'figure.tableSize': [[1, 1], [3, 4]],
  'chat.insert': [[1], [3]],
  'errors.passwordTooShort': [[6]],
  'errors.imageTooLarge': [[50 * 1024 * 1024]],
  'errors.nameInvalid': [['category'], ['tag']],
  'errors.nameEmpty': [['category'], ['tag']],
  'errors.nameTooLong': [
    ['category', 60],
    ['tag', 60],
  ],
  'errors.nameTaken': [['category'], ['tag']],
  'actions.unsyncedWhich': [
    [A, 1],
    [A, 2],
    [A, 5],
  ],
  'actions.recoverySkipped': [[1], [3]],
  'export.count': [[1], [3]],
  'export.done': [
    [1, A],
    [3, A],
  ],
  'export.tags': [[[A]], [[A, B]]],
  'actions.emptyTrashQuestion': [[1], [3]],
  'actions.deleteTagDetail': [[0], [1], [4]],
  'actions.replaced': [[1], [12]],
  'list.hits': [
    [1, false],
    [7, false],
    [999, true],
  ],
  'list.found': [
    [1, 0, 0],
    [1, 1, 0],
    [3, 12, 1],
    [3, 0, 5],
  ],
  'list.notes': [[1], [3]],
  'note.count': [[1], [3]],
  'note.later': [
    [0, 0, 0],
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
    [3, 11, 0],
  ],
  'stats.notes': [
    [1, 1],
    [3, 1234],
  ],
  'list.count': [[0], [1], [2]],
  'list.trashCount': [[1], [2]],
  'list.total': [[1], [12345]],
  'editor.inTrash': [[A], [null]],
  'cite.styleTitle': [[0], [1], [3]],
  'cite.entryName': [
    [A, B],
    ['', B],
  ],
  'fonts.allSystem': [[310]],
  'fonts.points': [[12]],
  'fonts.namedPoints': [[A, 12]],
  'status.stuckElsewhere': [[1], [2]],
  'status.words': [
    [0, 0],
    [1, 0],
    [12345, 0],
    [12345, 12],
  ],
  'status.chars': [
    [1, 0],
    [56789, 34],
  ],
  'status.modifiedTimes': [[3]],
  'password.atLeast': [[6]],
  'password.changeNote': [[true], [false]],
  'recovery.summary': [
    [1, false, A],
    [3, true, A],
    [0, true, A],
  ],
  'recovery.olderBase': [[A], [null]],
  'manage.categoriesTab': [[4]],
  'manage.tagsTab': [[4]],
  'manage.hint': [['category'], ['tag']],
  'manage.count': [[0], [1], [5]],
  'deleteCategory.explain': [[1], [6]],
  'history.words': [
    [1, null],
    [1234, 0],
    [1234, 56],
    [1234, -56],
  ],
  'stats.dateSummary': [
    [1, 1],
    [3, 1234],
  ],
  'stats.writingSummary': [
    [1, 0],
    [1234, 56],
  ],
  'about.saveCount': [[1], [12]],
  'about.stats': [
    [1, 1, 0],
    [12, 34567, 3],
  ],
  'help.sections': [
    [{ mod: '⌘', mac: true, backups: A, ext: 'jp' }],
    [{ mod: 'Ctrl+', mac: false, backups: A, ext: 'jp' }],
  ],
};

/** 文案函数的结果摊平成字符串（“使用说明”返回的是一组小节）。 */
function texts(out: unknown): string[] {
  if (typeof out === 'string') return [out];
  return (out as HelpSection[]).flatMap((s) => [s.heading, ...(s.items ?? []), ...(s.keys ?? []).flat()]);
}

/** 按 Rich 的标记约定检查：**、[[ ]]、` 都成对。 */
function markupProblem(s: string): string | null {
  if ((s.split('**').length - 1) % 2 !== 0) return '** 不成对';
  if (s.split('[[').length !== s.split(']]').length) return '[[ ]] 不成对';
  if ((s.split('`').length - 1) % 2 !== 0) return '` 不成对';
  return null;
}

describe('两套文案', () => {
  const zh = leaves(catalog('zh'));
  const en = leaves(catalog('en'));

  it('逐项对应：同样的条目、同样的种类、函数参数个数一样', () => {
    expect(en.map((l) => l.path)).toEqual(zh.map((l) => l.path));
    for (const [i, z] of zh.entries()) {
      const e = en[i]!;
      const kind = (v: unknown): string => (Array.isArray(v) ? 'array' : typeof v);
      expect(kind(e.value), z.path).toBe(kind(z.value));
      if (typeof z.value === 'function') expect((e.value as () => unknown).length, z.path).toBe((z.value as () => unknown).length);
    }
    for (const lang of LANGS) expect(catalog(lang).time.weekdays).toHaveLength(7);
  });

  it('每一条都有字，标记都成对；英文里没有中文（软件的中文名除外）', () => {
    for (const lang of LANGS) {
      for (const { path, value } of leaves(catalog(lang))) {
        const strings = typeof value === 'string' ? [value] : Array.isArray(value) ? value.flatMap((x) => (typeof x === 'string' ? [x] : [])) : [];
        for (const s of strings) {
          expect(s.trim(), `${lang}:${path}`).not.toBe('');
          expect(markupProblem(s), `${lang}:${path}`).toBeNull();
          if (lang === 'en') expect(hasCjk(s.replaceAll(APP_NAME, '')), `en:${path}「${s}」`).toBe(false);
        }
      }
    }
  });

  it('带参数的文案：两种语言都能正常生成，传进去的名字、时间都在结果里', () => {
    const fns = zh.filter((l) => typeof l.value === 'function');
    expect(fns.length).toBeGreaterThan(50);
    for (const { path } of fns) {
      const pick = (lang: Lang): ((...args: unknown[]) => unknown) =>
        leaves(catalog(lang)).find((l) => l.path === path)!.value as (...args: unknown[]) => unknown;
      const arity = pick('zh').length;
      const samples = SAMPLES[path] ?? [[A, B, C].slice(0, arity)];
      for (const args of samples) {
        const outs = Object.fromEntries(LANGS.map((lang) => [lang, texts(pick(lang)(...args))])) as Record<Lang, string[]>;
        for (const lang of LANGS) {
          const all = outs[lang].join('\n');
          const where = `${lang}:${path}(${JSON.stringify(args)})`;
          expect(all.trim(), where).not.toBe('');
          expect(all, `${where}：参数不是字符串的话，请在 SAMPLES 里给它补上合适的参数`).not.toMatch(/undefined|NaN|\[object |\bnull\b/);
          for (const s of outs[lang]) expect(markupProblem(s), where).toBeNull();
          if (lang === 'en') expect(hasCjk(all.replaceAll(APP_NAME, '')), `${where}「${all}」`).toBe(false);
        }
        // 参数里的记号：中文用到了，英文也必须用到（反过来也一样）
        for (const mark of [A, B, C]) {
          const used = LANGS.map((lang) => outs[lang].join('\n').includes(mark));
          expect(new Set(used).size, `${path}(${JSON.stringify(args)}) 里的 ${mark}`).toBe(1);
        }
      }
    }
  });

  it('“使用说明”两种语言的结构一样：同样的小节，每节同样多的条目', () => {
    const shape = (lang: Lang): string[] =>
      catalog(lang)
        .help.sections({ mod: '⌘', mac: true, backups: '~/b', ext: 'jp' })
        .map((s) => `${s.items?.length ?? 0}/${s.keys?.length ?? 0}`);
    expect(shape('en')).toEqual(shape('zh'));
  });

  it('菜单里“语言”一项带着另一种语言的写法；语言名用各自的文字', () => {
    setLang('zh');
    expect(languageMenuLabel()).toBe('语言（Language）');
    setLang('en');
    expect(languageMenuLabel()).toBe('Language (语言)');
    expect(catalog('zh').language.name).toBe('中文');
    expect(catalog('en').language.name).toBe('English');
  });
});

// ---------------------------------------------------------------------------
// 源码里不能有漏在文案表外面的中文
// ---------------------------------------------------------------------------

/** 允许出现在文案表外面的中文：都不是界面文字。 */
const ALLOWED: Record<string, string[]> = {
  // 软件的中文名本身（文案表从这里取）
  'src/shared/brand.ts': [APP_NAME],
  // 判断本机有没有某种字体时拿来量宽度的样本字
  'src/renderer/src/editor/fonts.ts': ['mmmmmmmmmlli0Og 汉字永東あ'],
};

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.tsx?$/.test(name) && !name.endsWith('.d.ts') ? [p] : [];
  });
}

describe('源码', () => {
  it('界面上的文字都在文案表里：src 里除了 i18n 目录，字符串和 JSX 文字里都没有中文', () => {
    const found: string[] = [];
    const files = sourceFiles(join(ROOT, 'src')).filter((p) => !p.includes(`${sep}i18n${sep}`));
    expect(files.length).toBeGreaterThan(40);
    for (const file of files) {
      const rel = relative(ROOT, file).split(sep).join('/');
      const code = readFileSync(file, 'utf8');
      const ast = parseAst(code, { lang: file.endsWith('.tsx') ? 'tsx' : 'ts' }, file);
      const check = (text: string, start: number): void => {
        if (!hasCjk(text) || ALLOWED[rel]?.includes(text)) return;
        const line = code.slice(0, start).split('\n').length;
        found.push(`${rel}:${line}  ${JSON.stringify(text.trim())}`);
      };
      const walk = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        if (Array.isArray(node)) {
          node.forEach(walk);
          return;
        }
        const n = node as { type?: string; value?: unknown; start?: number };
        if (n.type === 'Literal' && typeof n.value === 'string') check(n.value, n.start ?? 0);
        if (n.type === 'TemplateElement') check((n.value as { raw: string }).raw, n.start ?? 0);
        if (n.type === 'JSXText' && typeof n.value === 'string') check(n.value, n.start ?? 0);
        for (const v of Object.values(n)) walk(v);
      };
      walk(ast);
    }
    expect(found, '这些文字应该放进 src/shared/i18n 的 zh.ts / en.ts').toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 当前语言
// ---------------------------------------------------------------------------

describe('当前语言', () => {
  it('按系统偏好猜：取第一个认得的，都不认得就用英文', () => {
    expect(guessLang(['zh-Hans-CN', 'en-US'])).toBe('zh');
    expect(guessLang(['zh_TW'])).toBe('zh');
    expect(guessLang(['en-GB', 'zh-Hans'])).toBe('en');
    expect(guessLang(['ja-JP', 'zh-Hant-TW', 'en'])).toBe('zh');
    expect(guessLang(['fr-FR', 'de'])).toBe('en');
    expect(guessLang([])).toBe('en');
    expect(isLang('zh') && isLang('en')).toBe(true);
    expect(isLang('fr') || isLang('') || isLang(null)).toBe(false);
  });

  it('换语言时通知订阅者；换成同一种不通知；不认识的语言不理会', () => {
    let calls = 0;
    const off = onLangChange(() => calls++);
    setLang('en');
    setLang('en');
    expect(calls).toBe(1);
    expect(getLang()).toBe('en');
    expect(t().menu.save).toBe('Save');
    setLang('fr' as Lang);
    expect(getLang()).toBe('en');
    setLang('zh');
    expect(calls).toBe(2);
    off();
    setLang('en');
    expect(calls).toBe(2);
  });

  it('错误信息用抛出那一刻的语言', () => {
    const v = Vault.createEmpty(T0);
    const messageOf = (fn: () => unknown): string => {
      try {
        fn();
      } catch (err) {
        expect(err).toBeInstanceOf(JournalPadError);
        return (err as Error).message;
      }
      return '';
    };
    expect(messageOf(() => v.addCategory('  ', T0))).toBe('类别名称不能为空');
    setLang('en');
    expect(messageOf(() => v.addCategory('  ', T0))).toBe('The category name can’t be empty');
    expect(messageOf(() => v.getMeta('nope'))).toBe('Entry not found');
    expect(describeFsError('ENOSPC')).toBe('The disk is full');
    expect(toErrorInfo(new Error('x')).message).toBe('Internal error');
  });

  it('日期和星期按当前语言写', () => {
    expect(formatStampDate('2026-12-08T21:30:00')).toBe('2026年12月8日 周二');
    expect(formatStamp('2026-12-08T21:30:45')).toBe('2026年12月8日 周二 21:30');
    setLang('en');
    expect(formatStampDate('2026-12-08T21:30:00')).toBe('Tue, Dec 8, 2026');
    expect(formatStampDate('2026-12-08T21:30:00', false)).toBe('Dec 8, 2026');
    expect(formatStamp('2026-12-08T21:30:45', false)).toBe('Dec 8, 2026 21:30');
    expect(stampWeekday('2000-01-01T23:59:59')).toBe('Sat');
  });
});

// ---------------------------------------------------------------------------
// 跟语言有关的数据
// ---------------------------------------------------------------------------

describe('跟语言有关的数据', () => {
  /** 绕过校验把类别表换掉（模拟一个还没被发现的程序错误），保存时触发兜底修复。 */
  function breakCategories(v: Vault, keep: (name: string) => boolean): void {
    const inner = (v as unknown as { w: { categories: { name: string }[] } }).w;
    inner.categories = inner.categories.filter((c) => keep(c.name));
  }

  function saveAndReload(v: Vault, now: number): Vault {
    const prepared = v.prepareSave(now, 'test');
    const payload = payloadOf(prepared);
    prepared.commit();
    return vaultOf(payload);
  }

  it('保存时兜底建的类别用当前语言起名', () => {
    setLang('en');
    const v = Vault.createEmpty(T0);
    const a = v.createArticle({ categoryId: v.addCategory('Diary', T0).id, title: 'A', doc: doc('text') }, T0);
    breakCategories(v, () => false);
    const reopened = saveAndReload(v, T0 + 1);
    expect(reopened.categories.map((c) => c.name)).toEqual(['Recovered Entries']);
    expect(reopened.getMeta(a.id).categoryId).toBe(reopened.categories[0]!.id);
  });

  it('换了语言之后再修一次，沿用以前那个兜底类别，不再建第二个', () => {
    const v = Vault.createEmpty(T0);
    const diary = v.addCategory('日记', T0).id;
    const rescue = v.addCategory(catalog('zh').vault.rescueCategory, T0).id; // 以前在中文界面下修过一次
    const a = v.createArticle({ categoryId: diary, title: '甲', doc: doc('正文') }, T0);
    setLang('en');
    breakCategories(v, (name) => name !== '日记');
    const reopened = saveAndReload(v, T0 + 1);
    expect(reopened.categories.map((c) => c.id)).toEqual([rescue]);
    expect(reopened.getMeta(a.id).categoryId).toBe(rescue);
  });

  it('选定的语言记在本机配置里；配置里的值不认识就当没选过', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'journal-pad-lang-'));
    try {
      const file = join(dir, 'config.json');
      expect(new AppConfig(file).language).toBeNull(); // 第一次运行

      const config = new AppConfig(file);
      config.setLanguage('en');
      await config.flush();
      const saved = JSON.parse(await readFile(file, 'utf8')) as { language: string; prefs: object };
      expect(saved.language).toBe('en');
      expect(new AppConfig(file).language).toBe('en');

      await writeFile(file, JSON.stringify({ ...saved, language: 'fr' }));
      expect(new AppConfig(file).language).toBeNull();
      await writeFile(file, JSON.stringify({ language: 'zh' })); // 只有语言、没有别的设置也能读
      const partial = new AppConfig(file);
      expect(partial.language).toBe('zh');
      expect(partial.recent).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
