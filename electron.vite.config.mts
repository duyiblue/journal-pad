import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';
import type { Plugin } from 'vite';

/**
 * 正式构建使用 index.html 里那条严格的内容安全策略（禁止一切网络连接）。
 * 开发模式下界面由本机的 Vite 服务提供，热更新需要内联脚本和 WebSocket，
 * 所以只在开发模式把策略放宽到“仅限本机”。
 */
function devContentSecurityPolicy(): Plugin {
  const devPolicy = [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' ws://localhost:* ws://127.0.0.1:*",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
  ].join('; ');
  return {
    name: 'journal-pad-dev-csp',
    apply: 'serve',
    transformIndexHtml(html) {
      return html.replace(/(http-equiv="Content-Security-Policy"\s+content=")[^"]*(")/, `$1${devPolicy}$2`);
    },
  };
}

/**
 * 自带字体的样式表来自几个 npm 包（名单见 src/renderer/src/styles/fonts.ts）。读进来时改三处：
 *
 * - 字体族名去掉包自己加的“ Variable”后缀：文章里存的是字体本来的名字；
 * - 字体还没读进来的那一瞬间先空着，不拿别的字体顶一下再换（font-display: block）；
 * - 只留 woff2 那一份文件，不然同一款字体会带两份进应用。
 */
function bundledFontStyles(): Plugin {
  return {
    name: 'journal-pad-bundled-fonts',
    enforce: 'pre',
    transform(code, id) {
      if (!/[\\/]node_modules[\\/](@fontsource(-variable)?|@free-fonts)[\\/].*\.css$/.test(id.split('?')[0]!)) return null;
      return code
        .replace(/(font-family: '[^']*) Variable'/g, "$1'")
        .replace(/font-display: swap/g, 'font-display: block')
        .replace(/, url\([^)]*\.woff\) format\('woff'\)/g, '');
    },
  };
}

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    plugins: [react(), devContentSecurityPolicy(), bundledFontStyles()],
    build: {
      // 所有界面资源都打包进应用，运行时不从任何地方下载东西。
      assetsInlineLimit: 0,
      // 两个页面：窗口里打开的；导出时排版用的（见 src/main/app/export.ts）。
      rolldownOptions: { input: ['src/renderer/index.html', 'src/renderer/export.html'] },
    },
  },
});
