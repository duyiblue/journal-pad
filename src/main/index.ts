/**
 * 日本 —— 主进程入口。
 *
 * 这个程序完全离线工作：不联网、不更新、不上报。下面的启动参数和请求拦截
 * 是为了把 Chromium 自带的一切联网行为也彻底关掉。
 */

import { app, session as electronSession } from 'electron';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { FILE_EXTENSION } from '../shared/brand';
import { setLang, t } from '../shared/i18n';
import { AppConfig } from './app/config';
import { enableTestHooks, showMessage } from './app/dialogs';
import { registerIpc } from './app/ipc';
import { flushLog, initLog, logError, logInfo, logWarn } from './app/log';
import { chromiumLocale, startupLanguage } from './app/language';
import { applyLanguage, buildMenu } from './app/menu';
import {
  allContexts,
  createWindow,
  focusedCtx,
  initWindows,
  preserveAllSessions,
  requestOpen,
  setQuitRequested,
} from './app/windows';
import type { KdfParams } from './storage/container';

// 测试开关（替换系统对话框、降低密钥派生强度）只在未打包的构建里生效：
// 交到用户手里的成品不应该能被一个环境变量悄悄降低加密强度。
const testMode = process.env.JOURNAL_PAD_TEST === '1' && !app.isPackaged;
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;

// 把应用数据目录指到别处（测试时指到临时位置，避免碰到真实数据）。必须在 ready 之前设置。
if (process.env.JOURNAL_PAD_USER_DATA) app.setPath('userData', resolve(process.env.JOURNAL_PAD_USER_DATA));

// 本机配置（界面语言、偏好、最近打开的文件）。在 ready 之前就读：选定的界面语言要赶在 Chromium 启动之前
// 交给它（--lang），日期、时间输入框这些 Chromium 自己画的控件才会用这种语言显示。
const config = new AppConfig(join(app.getPath('userData'), 'config.json'));
if (config.language) app.commandLine.appendSwitch('lang', chromiumLocale(config.language));
if (testMode) {
  enableTestHooks();
  (globalThis as { __jpPermissions?: string[] }).__jpPermissions = [];
}

// ---- 彻底离线 ---------------------------------------------------------------
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-sync');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch(
  'disable-features',
  'MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,CertificateTransparencyComponentUpdater',
);
// 让所有域名解析直接失败（开发模式下只放行本机的热更新服务）。
app.commandLine.appendSwitch('host-resolver-rules', devUrl ? 'MAP * ~NOTFOUND, EXCLUDE localhost' : 'MAP * ~NOTFOUND');

/** 程序还没启动好时系统就要求打开的文件（双击文件启动、一次选中多个文件打开）。 */
const launchPaths: string[] = [];
let started = false;
let finalizing = false;
let lastCrashNotice = 0;

function fileArg(argv: readonly string[]): string | null {
  for (let i = argv.length - 1; i >= 1; i--) {
    const a = argv[i]!;
    if (a.startsWith('-')) continue;
    if (a.toLowerCase().endsWith(`.${FILE_EXTENSION}`) && existsSync(a)) return resolve(a);
  }
  return null;
}

function testKdf(): KdfParams | undefined {
  if (!testMode) return undefined;
  const logN = Number(process.env.JOURNAL_PAD_KDF_LOGN);
  return Number.isInteger(logN) && logN >= 10 && logN <= 20 ? { logN, r: 8, p: 1 } : undefined;
}

function lockDownNetwork(): void {
  const ses = electronSession.defaultSession;
  const rendererRoot = pathToFileURL(join(__dirname, '../renderer')).href;
  const devOrigin = devUrl ? new URL(devUrl).origin : null;
  const devWs = devOrigin ? devOrigin.replace(/^http/, 'ws') : null;

  const allowed = (url: string): boolean => {
    if (url.startsWith('devtools://') || url.startsWith('data:') || url.startsWith('blob:')) return true;
    if (url.startsWith('file://')) return url.startsWith(rendererRoot);
    if (devOrigin && (url.startsWith(devOrigin) || url.startsWith(devWs!))) return true;
    return false;
  };
  ses.webRequest.onBeforeRequest((details, callback) => {
    const ok = allowed(details.url);
    if (!ok) logWarn('net.blocked', new URL(details.url).protocol);
    callback({ cancel: !ok });
  });

  // 不授予任何网页权限（摄像头、定位、通知……），只有一个例外：读取本机已安装的字体列表，
  // 用来填充字体菜单。
  const allowedPermission = (permission: string): boolean => permission === 'local-fonts';
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    if (testMode) (globalThis as { __jpPermissions?: string[] }).__jpPermissions?.push(`request:${permission}`);
    callback(allowedPermission(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission) => {
    if (testMode) (globalThis as { __jpPermissions?: string[] }).__jpPermissions?.push(`check:${permission}`);
    return allowedPermission(permission);
  });
}

function start(): void {
  const userData = app.getPath('userData');
  initLog(join(userData, 'logs'));
  logInfo('app.start', `v${app.getVersion()} ${process.platform}-${process.arch}${testMode ? ' test' : ''}`);

  setLang(startupLanguage(config));
  initWindows({
    config,
    testMode,
    baseEnv: {
      recoveryDir: join(userData, 'recovery'),
      backupRoot: join(userData, 'backups'),
      appVersion: app.getVersion(),
      kdf: testKdf(),
    },
  });
  registerIpc({
    config,
    testMode,
    onRecentChanged: () => buildMenu(config),
    onLanguageChosen: (lang) => applyLanguage(config, lang),
  });
  buildMenu(config);
  lockDownNetwork();

  started = true;
  const first = launchPaths.shift() ?? fileArg(process.argv) ?? undefined;
  createWindow({ openPath: first });
  // 一次要求打开好几个文件：每个文件各用一个窗口输入密码。
  for (const path of launchPaths.splice(0)) requestOpen(path);

  app.on('activate', () => {
    if (allContexts().length === 0) createWindow();
  });

  app.on('will-quit', (e) => {
    if (finalizing) return;
    finalizing = true;
    e.preventDefault();
    void Promise.allSettled([preserveAllSessions(), config.flush()])
      .then(() => flushLog())
      .finally(() => app.exit(0));
  });
}

// ---- 兜底：任何未捕获的错误都不应该让用户丢稿 ---------------------------------
function onFatal(where: string, err: unknown): void {
  logError(where, err);
  void preserveAllSessions();
  const now = Date.now();
  if (!started || now - lastCrashNotice < 60_000) return;
  lastCrashNotice = now;
  const m = t();
  void showMessage(focusedCtx()?.win, {
    type: 'error',
    message: m.mainDialogs.fatal,
    detail: m.mainDialogs.fatalDetail,
    buttons: [m.common.ok],
  });
}
process.on('uncaughtException', (err) => onFatal('main.uncaughtException', err));
process.on('unhandledRejection', (reason) => onFatal('main.unhandledRejection', reason));

// ---- 单实例 -----------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const path = fileArg(argv);
    if (path) {
      requestOpen(path);
      return;
    }
    const first = allContexts()[0];
    if (!first) createWindow();
    else {
      if (first.win.isMinimized()) first.win.restore();
      first.win.focus();
    }
  });

  // macOS：双击 .jp 文件、把文件拖到程序图标上。
  app.on('open-file', (e, path) => {
    e.preventDefault();
    if (started) requestOpen(path);
    else if (!launchPaths.includes(path)) launchPaths.push(path);
  });

  app.on('before-quit', () => setQuitRequested(true));

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('child-process-gone', (_e, details) => {
    if (details.reason !== 'clean-exit') logWarn('child.gone', `type=${details.type} reason=${details.reason}`);
  });

  // 任何窗口都不允许附加 <webview>，也不允许跳转。
  app.on('web-contents-created', (_e, contents) => {
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
  });

  void app.whenReady().then(start).catch((err) => {
    logError('app.start', err);
    app.exit(1);
  });
}
