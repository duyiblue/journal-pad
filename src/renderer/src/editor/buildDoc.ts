/** 把 JSON 变成文档节点；遇到不认识的内容时尽量保住文字。 */

import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import { DEFAULT_ALIGN, docToLines } from '../../../shared/text';
import type { DocJson } from '../../../shared/types';

function sanitizeJson(schema: Schema, node: DocJson): DocJson[] {
  const type = schema.nodes[node.type];
  const children = Array.isArray(node.content) ? node.content.flatMap((c) => sanitizeJson(schema, c)) : undefined;
  if (!type) {
    // 不认识的节点：行内的丢掉，块级的把其中的文字保留为普通段落。
    if (!children) return [];
    return children;
  }
  const out: DocJson = { type: node.type };
  if (node.attrs) out.attrs = node.attrs;
  if (typeof node.text === 'string') out.text = node.text;
  if (children) out.content = children;
  if (Array.isArray(node.marks)) {
    const marks = node.marks.filter((m) => m && schema.marks[m.type]);
    if (marks.length) out.marks = marks;
  }
  return [out];
}

export function buildDoc(schema: Schema, json: DocJson): { node: PMNode; exact: boolean } {
  try {
    const node = schema.nodeFromJSON(json);
    node.check();
    return { node, exact: true };
  } catch {
    /* 继续尝试修复 */
  }
  try {
    const cleaned = sanitizeJson(schema, json)[0];
    if (cleaned) {
      const node = schema.nodeFromJSON(cleaned);
      node.check();
      return { node, exact: false };
    }
  } catch {
    /* 继续 */
  }
  const lines = docToLines(json);
  const paragraphs = (lines.length ? lines : ['']).map((line) => {
    const text = line.split('\n').join(' ');
    return schema.node('paragraph', { textAlign: DEFAULT_ALIGN }, text ? [schema.text(text)] : []);
  });
  return { node: schema.node('doc', null, paragraphs), exact: false };
}
