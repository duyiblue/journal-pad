/** 跨文章的精确检索。直接扫描每篇文章的标题和正文纯文本。 */

import { compileQuery, countMatches, findAll, firstMatch, makeSnippet } from '../shared/search';
import type { SearchHit, SearchRequest, SearchResponse } from '../shared/types';
import { contentText, type Vault } from './vault';

/** 单篇文章正文匹配数的统计上限（列表里显示“999+”）。 */
export const COUNT_CAP = 999;

export function searchVault(vault: Vault, req: SearchRequest): SearchResponse {
  const started = performance.now();
  const hits: SearchHit[] = [];
  const re = compileQuery(req.query, req.options);
  if (re) {
    for (const a of vault.states()) {
      if (a.deletedAt !== null && !req.includeTrash) continue;
      const titleRanges = findAll(a.title, re, 32);
      const text = contentText(a.content);
      const first = firstMatch(text, re);
      if (!first && titleRanges.length === 0) continue;
      hits.push({
        id: a.id,
        titleRanges,
        count: first ? countMatches(text, re, COUNT_CAP) : 0,
        snippet: first ? makeSnippet(text, first) : null,
      });
    }
  }
  return { query: req.query, hits, countCap: COUNT_CAP, elapsedMs: Math.round(performance.now() - started) };
}
