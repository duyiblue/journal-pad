/**
 * 应用级配置：界面语言、界面偏好、最近打开的文件、窗口大小。
 * 存在本机应用数据目录的 config.json 里，不加密，也不包含任何文章内容。
 */

import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { basename, dirname, extname } from 'node:path';
import { isLang, type Lang } from '../../shared/i18n';
import { COLUMN_LIMITS } from '../../shared/layout';
import { CITE_SHOWS, DEFAULT_PREFS, type CiteShow, type Prefs, type RecentFile, type SortKey } from '../../shared/types';
import { writeFileAtomic } from '../storage/atomic';
import { logError } from './log';

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  maximized?: boolean;
}

interface ConfigData {
  /** 界面语言；null 表示这台电脑上还没选过。 */
  language: Lang | null;
  prefs: Prefs;
  recent: RecentFile[];
  window: WindowBounds | null;
}

const MAX_RECENT = 12;
const SORT_KEYS: SortKey[] = ['inherent', 'created', 'edited', 'title', 'words'];

function clamp(v: unknown, min: number, max: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

export function sanitizePrefs(raw: unknown, base: Prefs = DEFAULT_PREFS): Prefs {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  return {
    defaultFontFamily:
      typeof r.defaultFontFamily === 'string' && r.defaultFontFamily.length <= 300
        ? r.defaultFontFamily
        : base.defaultFontFamily,
    defaultFontSize: clamp(r.defaultFontSize, 6, 72, base.defaultFontSize),
    zoom: Math.round(clamp(r.zoom, 50, 300, base.zoom)),
    sortKey: SORT_KEYS.includes(r.sortKey as SortKey) ? (r.sortKey as SortKey) : base.sortKey,
    sortDesc: typeof r.sortDesc === 'boolean' ? r.sortDesc : base.sortDesc,
    // 这两项是“想要的宽度”；窗口窄的时候实际显示多宽，由样式表决定（app.css 的 .workspace）。
    sidebarWidth: Math.round(clamp(r.sidebarWidth, COLUMN_LIMITS.sidebar.min, COLUMN_LIMITS.sidebar.max, base.sidebarWidth)),
    listWidth: Math.round(clamp(r.listWidth, COLUMN_LIMITS.list.min, COLUMN_LIMITS.list.max, base.listWidth)),
    showExcerpt: typeof r.showExcerpt === 'boolean' ? r.showExcerpt : base.showExcerpt,
    citeShow: CITE_SHOWS.includes(r.citeShow as CiteShow) ? (r.citeShow as CiteShow) : base.citeShow,
    citeParen: typeof r.citeParen === 'boolean' ? r.citeParen : base.citeParen,
    showNotes: typeof r.showNotes === 'boolean' ? r.showNotes : base.showNotes,
  };
}

function sanitizeRecent(raw: unknown): RecentFile[] {
  if (!Array.isArray(raw)) return [];
  const out: RecentFile[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const { path, openedAt } = item as Record<string, unknown>;
    if (typeof path !== 'string' || !path || path.length > 4096) continue;
    if (out.some((x) => x.path === path)) continue;
    out.push({
      path,
      name: basename(path, extname(path)),
      openedAt: typeof openedAt === 'number' && Number.isFinite(openedAt) ? openedAt : 0,
    });
    if (out.length >= MAX_RECENT) break;
  }
  return out;
}

function sanitizeBounds(raw: unknown): WindowBounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.width !== 'number' || typeof r.height !== 'number') return null;
  const b: WindowBounds = {
    width: Math.round(clamp(r.width, 880, 10000, 1280)),
    height: Math.round(clamp(r.height, 560, 10000, 820)),
  };
  if (typeof r.x === 'number' && typeof r.y === 'number' && Number.isFinite(r.x) && Number.isFinite(r.y)) {
    b.x = Math.round(r.x);
    b.y = Math.round(r.y);
  }
  if (r.maximized === true) b.maximized = true;
  return b;
}

export class AppConfig {
  private data: ConfigData = { language: null, prefs: { ...DEFAULT_PREFS }, recent: [], window: null };
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      this.data = {
        language: isLang(raw.language) ? raw.language : null,
        prefs: sanitizePrefs(raw.prefs),
        recent: sanitizeRecent(raw.recent),
        window: sanitizeBounds(raw.window),
      };
    } catch {
      /* 第一次运行，或配置损坏：用默认值 */
    }
  }

  get language(): Lang | null {
    return this.data.language;
  }

  setLanguage(lang: Lang): void {
    this.data.language = lang;
    this.scheduleWrite();
  }

  get prefs(): Prefs {
    return { ...this.data.prefs };
  }

  setPrefs(patch: unknown): Prefs {
    const merged = { ...this.data.prefs, ...(patch && typeof patch === 'object' ? patch : {}) };
    this.data.prefs = sanitizePrefs(merged, this.data.prefs);
    this.scheduleWrite();
    return this.prefs;
  }

  get recent(): RecentFile[] {
    return this.data.recent.map((r) => ({ ...r }));
  }

  addRecent(path: string, now: number): void {
    const entry: RecentFile = { path, name: basename(path, extname(path)), openedAt: now };
    this.data.recent = [entry, ...this.data.recent.filter((r) => r.path !== path)].slice(0, MAX_RECENT);
    this.scheduleWrite();
  }

  removeRecent(path: string): RecentFile[] {
    this.data.recent = this.data.recent.filter((r) => r.path !== path);
    this.scheduleWrite();
    return this.recent;
  }

  clearRecent(): void {
    this.data.recent = [];
    this.scheduleWrite();
  }

  get windowBounds(): WindowBounds | null {
    return this.data.window ? { ...this.data.window } : null;
  }

  setWindowBounds(b: WindowBounds): void {
    this.data.window = sanitizeBounds(b);
    this.scheduleWrite();
  }

  private scheduleWrite(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, 300);
  }

  flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const body = Buffer.from(JSON.stringify(this.data, null, 2), 'utf8');
    this.writing = this.writing
      .then(async () => {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFileAtomic(this.file, body, { verify: false, sync: false });
      })
      .catch((err) => logError('config.write', err));
    return this.writing;
  }
}
