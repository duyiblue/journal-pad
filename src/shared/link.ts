/**
 * 链接的网址：用户填的什么样算数，什么样的可以打开。
 * 界面（插入链接的对话框）和主进程（真的去打开它）用的是同一套。
 */

/** 只打开网页和邮件地址。别的（file:、javascript:……）都不打开：文件可能是别人给的，里面的链接写着什么都有可能。 */
const SCHEMES = new Set(['http:', 'https:', 'mailto:']);

/** 交给系统去打开的样子（中文这些都转义好了）；不能打开的是 null。 */
export function openable(href: string): string | null {
  const url = URL.parse(href);
  return url && SCHEMES.has(url.protocol) ? url.href : null;
}

/**
 * 用户填的网址，补成链接里存的样子；不是网址的是 null。
 * 没写开头的补上 https://，邮件地址补上 mailto:；别的原样留着，填的是中文，存的就是中文。
 */
export function toHref(input: string): string | null {
  const text = input.trim();
  if (/\s/.test(text)) return null;
  if (/^(https?:\/\/|mailto:)./i.test(text)) return openable(text) && text;
  if (/^[^@/:]+@[^@/:]+\.[^@/:.]+$/.test(text)) return `mailto:${text}`;
  const href = `https://${text}`;
  return /^[^/?#]*[^./?#]\.[^./?#]/.test(text) && openable(href) ? href : null; // 域名里总有一个点
}

/** 这几个字本身就是一个网址。只是勉强也能当网址的（“3.5”“说明.md”）不算。 */
export function isHref(text: string): boolean {
  return /^(https?:|mailto:|www\.)|@/i.test(text.trim()) && toHref(text) !== null;
}
