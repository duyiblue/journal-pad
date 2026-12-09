/**
 * 这个按键是不是正被输入法占用（组词、选词中）。
 * 这样的回车、Esc、方向键是给输入法的（确认、取消、选候选词），不能当成界面的快捷操作。
 * keyCode 229 是浏览器内核对“这个键被输入法处理了”的标记，个别情况下 isComposing 还没来得及置位。
 */
export function imeKey(e: KeyboardEvent | { nativeEvent: KeyboardEvent }): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return native.isComposing || native.keyCode === 229;
}
