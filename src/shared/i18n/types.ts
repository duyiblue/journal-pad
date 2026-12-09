/** 两套文案共用的几个类型（文案本身在 zh.ts、en.ts）。 */

/** 有名字的东西：类别或标签（报错时说的是哪一种）。 */
export type NameKind = 'category' | 'tag';

/** “使用说明”里的一节：几条说明文字，或者一张“操作 — 按键”的对照表。 */
export interface HelpSection {
  heading: string;
  /** 每条是一段带简单标记的文字（见 renderer/src/i18n.tsx 的 Rich）。 */
  items?: string[];
  /** [操作, 按键]，按键那一栏同样可以带标记。 */
  keys?: [string, string][];
}

export interface HelpParams {
  /** 这个平台上的主修饰键：macOS 是 '⌘'，其他系统是 'Ctrl+'。 */
  mod: string;
  mac: boolean;
  /** 自动备份所在的文件夹。 */
  backups: string;
  /** 文件扩展名（不带点）。 */
  ext: string;
}

/** 字号的中文名（“小四”之类），只有中文界面用。 */
export interface NamedSize {
  label: string;
  pt: number;
}
