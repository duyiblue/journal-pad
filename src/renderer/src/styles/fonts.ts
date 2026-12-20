/**
 * 自带字体的字体文件：每台电脑上都有、都长得一样的那几款（它们在菜单里的名字和写进文档的值见 editor/fonts.ts）。
 *
 * 文件来自 npm 包，构建时打进应用，运行时不从任何地方下载；哪一款的哪一片用到了才读进来。
 * 这些样式表进来时改过几处（族名、读入之前显示什么、只留 woff2），见 electron.vite.config.mts 的 bundledFontStyles。
 */

// 宋体：思源宋体；黑体：思源黑体。各是一份可变字重的字体，粗体不用另带。
import '@fontsource-variable/noto-serif-sc/wght.css';
import '@fontsource-variable/noto-sans-sc/wght.css';
// 楷体：霞鹜文楷。常规（这个包里记作 500）和中粗（700，当粗体用）。
import '@fontsource/lxgw-wenkai/500.css';
import '@fontsource/lxgw-wenkai/700.css';
// 仿宋：朱雀仿宋。只有常规一个字重。
import '@free-fonts/zhuque-fangsong/zhuque-fangsong.css';
// Times New Roman、Arial 不能随软件分发：本机没有它们时，用这两款字宽相同的字体顶上。
import '@fontsource/tinos/400.css';
import '@fontsource/tinos/400-italic.css';
import '@fontsource/tinos/700.css';
import '@fontsource/tinos/700-italic.css';
import '@fontsource-variable/arimo/wght.css';
import '@fontsource-variable/arimo/wght-italic.css';
// 等宽字体。
import '@fontsource-variable/source-code-pro/wght.css';
import '@fontsource-variable/source-code-pro/wght-italic.css';
