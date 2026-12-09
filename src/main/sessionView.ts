/**
 * 把一个打开着的文件（FileSession）整理成界面需要的数据形状。
 * 不依赖 Electron：主进程的 IPC 层用它，界面逻辑的测试台（tests/renderer）也用它。
 */

import type { ArticleMeta, SaveResult, SessionState } from '../shared/types';
import type { FileSession } from './fileSession';

export function stateOf(s: FileSession): SessionState {
  return {
    info: s.info(),
    categories: [...s.vault.categories],
    tags: [...s.vault.tags],
    articles: s.vault.listMetas(),
  };
}

export function metasOf(s: FileSession, ids: readonly string[]): ArticleMeta[] {
  return ids.filter((id) => s.vault.hasArticle(id)).map((id) => s.vault.getMeta(id));
}

/**
 * 保存之后回给界面的增量。正常情况下只有这次保存涉及的文章；
 * 如果保存时做过兜底修复（repairCount 变了），就把整份元数据重新发一遍。
 */
export function saveResultOf(s: FileSession, touched: readonly string[], repairsBefore: number): SaveResult {
  if (s.vault.repairCount === repairsBefore) return { info: s.info(), articles: metasOf(s, touched) };
  return {
    info: s.info(),
    articles: s.vault.listMetas(),
    categories: [...s.vault.categories],
    tags: [...s.vault.tags],
  };
}
