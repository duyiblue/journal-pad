/**
 * 普通输入框（标题、搜索框、查找框、对话框里的输入框……）的撤销 / 重做。
 *
 * 为什么不用浏览器自带的：浏览器内核的撤销栈是整个页面共用的一条。在标题框里多按一次撤销，
 * 它会接着去撤销别处的输入——比如正文里刚打的字（绕过编辑器自己的撤销历史，直接改页面），
 * 或者上一篇文章的标题（同一个输入框，换了一篇文章）。那样撤销出来的东西会被当成一次新的编辑存下去。
 *
 * 所以这里给每个输入框各记一小段自己的历史，撤销只在这个输入框之内进行；
 * App.tsx 会把输入框里的撤销 / 重做按键都接到这里，浏览器自带的那条栈不再被用到。
 */

export type Field = HTMLInputElement | HTMLTextAreaElement;

interface Hist {
  values: string[];
  index: number;
  lastAt: number;
}

/** 连续输入并成一步的时间间隔。 */
const MERGE_MS = 700;
const MAX_STEPS = 200;
const TEXT_TYPES = new Set(['text', 'search', 'password']);

const hists = new WeakMap<Field, Hist>();
let applying = false;

/** 是不是我们管撤销的那种输入框（日期选择、复选框之类不算）。 */
export function isTextField(el: unknown): el is Field {
  if (typeof HTMLTextAreaElement !== 'undefined' && el instanceof HTMLTextAreaElement) return true;
  return typeof HTMLInputElement !== 'undefined' && el instanceof HTMLInputElement && TEXT_TYPES.has(el.type);
}

/** 输入焦点是不是在普通的输入框里（标题、搜索框、批注、类别下拉……），而不在正文里。 */
export function inNativeField(): boolean {
  const el = document.activeElement;
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** 光标是不是在标题里、在正写着的批注里。它们和正文是分开的：光标在那儿时，工具栏、“插入”菜单都不碰正文。 */
export function inTitleOrNote(): boolean {
  return document.activeElement?.matches('.title-input, .jp-note-input') ?? false;
}

/** 取这个输入框的历史；如果它的内容被程序改过（换了一篇文章、清空了搜索……），从现在的内容重新记起。 */
function ensure(el: Field): Hist {
  let h = hists.get(el);
  if (!h || h.values[h.index] !== el.value) {
    h = { values: [el.value], index: 0, lastAt: 0 };
    hists.set(el, h);
  }
  return h;
}

function record(el: Field): void {
  if (applying) return;
  const h = hists.get(el);
  const value = el.value;
  if (!h) {
    hists.set(el, { values: [value], index: 0, lastAt: Date.now() });
    return;
  }
  if (h.values[h.index] === value) return;
  h.values.length = h.index + 1; // 新的输入让“重做”的那一支作废
  const now = Date.now();
  // 连着打的字并成一步；但最初的那个值永远单独留着，保证能一路撤销回去。
  if (h.index > 0 && now - h.lastAt < MERGE_MS) h.values[h.index] = value;
  else {
    h.values.push(value);
    h.index++;
    if (h.values.length > MAX_STEPS) {
      h.values.shift();
      h.index--;
    }
  }
  h.lastAt = now;
}

/** 把值写进输入框，并让界面框架（它在监听 input 事件）知道值变了。 */
export function setFieldValue(el: Field, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  applying = true;
  try {
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    applying = false;
  }
}

/** 在这个输入框里撤销或重做一步。返回是否真的改了内容。 */
export function fieldUndo(el: unknown, dir: 'undo' | 'redo'): boolean {
  if (!isTextField(el) || el.disabled || el.readOnly) return false;
  const h = ensure(el);
  const next = h.index + (dir === 'undo' ? -1 : 1);
  if (next < 0 || next >= h.values.length) return false;
  h.index = next;
  h.lastAt = 0; // 接下来的输入另起一步
  setFieldValue(el, h.values[next]!);
  return true;
}

/** 这个输入框现在显示的是另一样东西了（例如换了一篇文章）：之前的历史作废。 */
export function resetFieldHistory(el: Field | null): void {
  if (el) hists.delete(el);
}

let installed = false;

/** 开始记录页面里所有输入框的输入。整个页面只需要调用一次。 */
export function installFieldHistory(): void {
  if (installed) return;
  installed = true;
  // 获得焦点时记下“开始编辑之前”的值，这样第一次撤销才有地方可回。
  document.addEventListener('focusin', (e) => {
    if (isTextField(e.target)) ensure(e.target);
  });
  document.addEventListener(
    'input',
    (e) => {
      // 输入法组词期间的中间状态不记；组词结束时（compositionend）再记。
      if (isTextField(e.target) && !(e as InputEvent).isComposing) record(e.target);
    },
    true,
  );
  document.addEventListener(
    'compositionend',
    (e) => {
      if (isTextField(e.target)) record(e.target);
    },
    true,
  );
}
