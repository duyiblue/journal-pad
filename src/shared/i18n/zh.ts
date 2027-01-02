/**
 * 中文文案。这一份是“底本”：英文那一份（en.ts）必须和它逐项对应（类型 Messages 就是从这里推出来的）。
 *
 * 写法约定：
 *   - 带参数的文案写成函数；
 *   - 少数需要加粗、按键、代码样式的说明文字带简单标记：**加粗**、[[按键]]、`代码`（由界面的 Rich 组件画出来）。
 *     标记只用在文案自己的文字上；文件名、标题这类用户写的东西不要拼进带标记的文案里。
 */

import { APP_NAME, APP_NAME_EN } from '../brand';
import type { HelpParams, HelpSection, NameKind, NamedSize } from './types';

const KIND: Record<NameKind, string> = { category: '类别', tag: '标签' };
/** “1,234 字” */
const words = (n: number): string => `${n.toLocaleString()} 字`;

export const zh = {
  language: {
    /** 这种语言自己的名字（语言菜单、语言选择页上显示）。 */
    name: '中文',
    /** “语言”这个词。 */
    word: '语言',
    /** 菜单里“语言”那一项：others 是其他语言里“语言”这个词，帮选错了语言的人认出它。 */
    menu: (others: string) => `语言（${others}）`,
    pickerPrompt: '请选择界面语言',
    pickerButton: '使用中文界面',
    pickerNote: '以后随时可以在菜单“视图 › 语言”里更改。',
    switchTitle: '切换界面语言',
    saveFailed: '没能记住语言设置，下次打开时会再问一次。',
  },

  app: {
    name: APP_NAME,
    tagline: '一个文件，装下你所有的文章。只在本机，全程加密。',
  },

  common: {
    ok: '好',
    cancel: '取消',
    close: '关闭',
    done: '完成',
    create: '创建',
    delete: '删除',
    untitled: '无标题',
    /** 给一个名字加上引号。 */
    quote: (s: string) => `“${s}”`,
    /** “某某失败：原因” */
    colon: (label: string, detail: string) => `${label}：${detail}`,
    /** 按钮提示里带上快捷键：“加粗（⌘B）” */
    shortcut: (label: string, keys: string) => `${label}（${keys}）`,
    words,
    /** 一篇文章标了几颗星。 */
    stars: (n: number) => (n === 0 ? '没有星' : `${n} 颗星`),
  },

  time: {
    weekdays: ['周日', '周一', '周二', '周三', '周四', '周五', '周六'],
    /** 选日期的日历上，一星期从周几排起（0 是周日）。 */
    weekStart: 1,
    /** 2026年12月8日（weekday 不为 null 时后面跟上星期） */
    date: (y: number, m: number, d: number, weekday: string | null) => `${y}年${m}月${d}日${weekday ? ` ${weekday}` : ''}`,
    yearMonth: (y: number, m: number) => `${y}年${m}月`,
    year: (y: number) => `${y}年`,
    month: (m: number) => `${m}月`,
    /** 地方小的时候用的写法（图上的刻度）。 */
    monthShort: (m: number) => `${m}月`,
    range: (from: string, to: string) => `${from} 至 ${to}`,
    since: (from: string) => `${from} 之后`,
    until: (to: string) => `${to} 之前`,
    anyTime: '不限时间',
  },

  // ---- 主进程：菜单、系统对话框 ------------------------------------------------

  menu: {
    about: `关于${APP_NAME}`,
    hide: `隐藏${APP_NAME}`,
    hideOthers: '隐藏其他',
    showAll: '全部显示',
    quit: `退出${APP_NAME}`,
    file: '文件',
    newFile: '新建文件…',
    openFile: '打开文件…',
    openRecent: '最近打开',
    clearRecent: '清除列表',
    noRecent: '（空）',
    save: '保存',
    saveAs: '另存为…',
    export: '导出…',
    changePassword: '修改密码…',
    revert: '放弃未保存的修改…',
    closeFile: '关闭文件',
    exit: '退出',
    edit: '编辑',
    undo: '撤销',
    redo: '重做',
    cut: '剪切',
    copy: '复制',
    paste: '粘贴',
    selectAll: '全选',
    copyCitation: '复制为引用',
    pasteCitation: '粘贴引用',
    find: '在本文中查找…',
    searchAll: '搜索所有文章…',
    insert: '插入',
    insertImage: '图片…',
    insertTable: '表格',
    insertChat: '聊天记录',
    chatFromShot: '从截图识别聊天记录…',
    insertRule: '横线',
    insertLink: '链接…',
    annotate: '批注',
    article: '文章',
    newArticle: '新建文章',
    citeBack: '返回引用处',
    history: '历史版本与修改记录…',
    stats: '字数统计…',
    ranking: '被引排名…',
    trash: '移到回收站',
    manage: '管理类别与标签…',
    format: '格式',
    bold: '加粗',
    italic: '斜体',
    underline: '下划线',
    strike: '删除线',
    bulletList: '项目符号列表',
    orderedList: '编号列表',
    copyFormat: '复制格式',
    pasteFormat: '粘贴格式',
    clearFormat: '清除格式',
    view: '视图',
    zoomIn: '放大',
    zoomOut: '缩小',
    actualSize: '实际大小',
    toggleNotes: '显示 / 隐藏批注',
    fullScreen: '切换全屏',
    devTools: '开发者工具',
    reload: '重新加载界面',
    window: '窗口',
    newWindow: '新建窗口',
    minimize: '最小化',
    zoom: '缩放',
    front: '前置全部窗口',
    help: '帮助',
    guide: '使用说明',
  },

  files: {
    /** 文件对话框里的“文件类型”。 */
    filterName: `${APP_NAME}文件`,
    allFiles: '所有文件',
    /** “新建文件”时默认的文件名（不带扩展名）。 */
    defaultName: '我的日记本',
    newTitle: `新建${APP_NAME}文件`,
    openTitle: `打开${APP_NAME}文件`,
    saveAsTitle: '另存为',
    createButton: '创建',
    saveButton: '保存',
    replaceQuestion: (name: string) => `“${name}”已经存在。要替换它吗？`,
    replaceDetail: '替换之后，原来那个文件里的内容将无法找回。',
    replace: '替换',
    imagesTitle: '插入图片',
    imagesFilter: '图片',
    insertButton: '插入',
    saveImageTitle: '图片另存为',
    /** “图片另存为”时默认的文件名（不带扩展名）。 */
    imageName: '图片',
  },

  /** 主进程弹出的询问框。 */
  mainDialogs: {
    rendererGone: '界面进程意外退出了',
    rendererGoneDetail:
      '写下的内容都还在，只有出问题前最后一两秒打的字可能没来得及留下。\n点“重新加载”回到刚才的文件，看看最后那几个字在不在。',
    reload: '重新加载',
    unresponsive: '界面暂时没有响应',
    unresponsiveDetail: '可以继续等待；也可以重新加载界面：写下的内容都还在，只有最后一两秒打的字可能留不下。',
    keepWaiting: '继续等待',
    externalChangeDetail:
      '如果继续保存，磁盘上的那个版本会被当前窗口里的内容覆盖。\n拿不准的话，可以先取消，然后用“另存为”存到别处。',
    fileMissingDetail: '如果继续保存，会在原来的位置重新创建这个文件。',
    saveAnyway: '仍然保存',
    saveFailed: '保存没有成功',
    saveFailedDetail: (reason: string) =>
      `${reason}\n\n磁盘上的文件没有被改动，你的修改也都还在这个窗口里。\n可以稍后再试，或者用“另存为”保存到其他位置。`,
    noResponse: '界面没有及时回应',
    noResponseDetail:
      '没能确认窗口里最新的修改是否都已经交到后台（界面可能正忙，也可能卡住了）。\n现在关闭的话，最后一小段输入可能不会被保存。\n可以先返回，稍等片刻再试。',
    unsyncedClose: '有修改没能存进后台，关闭会丢掉它们',
    unsyncedCloseDetail:
      '有文章的最新修改一直没能同步成功（界面上应该已经提示过）。\n现在关闭的话，这部分修改不会被保存，也无法恢复。\n建议先返回，把那篇文章的内容复制出来或删减之后再试。',
    goBack: '返回',
    closeAnyway: '仍然关闭',
    saveChanges: (name: string) => `“${name}”有未保存的更改，要保存吗？`,
    saveChangesDetail: '如果不保存，自上次保存以来的所有改动都会被丢弃，文件保持上次保存时的样子。',
    save: '保存',
    dontSave: '不保存',
    backupFile: '这是自动备份文件夹里的文件',
    backupFileDetail: '备份会被定期清理，不能直接在这个文件夹里打开。\n请先把这个文件复制到别的文件夹，再打开复制出来的那一份。',
    fatal: '程序内部出现了一个错误',
    fatalDetail: '写下的内容都还在。\n建议现在就保存（⌘S / Ctrl+S），然后重新启动软件。',
  },

  /** 不打断用户的提示（后台出错）。 */
  notices: {
    backupFailed: (reason: string) => `自动备份没有成功（${reason}）。不影响正常保存。`,
    journalFailed: (reason: string) => `崩溃恢复数据没有写入成功（${reason}）。不影响正常保存。`,
    journalUnread: (reason: string) =>
      `这个文件上次留下的崩溃恢复数据现在读不出来（${reason}），里面也许还有没保存的修改。它原样留着，下次打开这个文件时会再试。`,
    imageLost: '有图片找不到了，没能存进文件：存着它的地方被别的程序删掉或者改写了。文字照常保存。显示“图片缺失”的地方，请重新放一次图片（也可以到自动备份里找）。',
  },

  errors: {
    internal: '内部错误',
    unexpected: '发生了意料之外的错误',
    fs: {
      ENOENT: '文件或文件夹不存在',
      EACCES: '没有读写权限',
      ENOSPC: '磁盘空间不足',
      EROFS: '磁盘是只读的',
      EBUSY: '文件正被其他程序占用',
      EISDIR: '目标是一个文件夹',
      EEXIST: '文件已存在',
      other: (code: string) => `磁盘读写失败（${code}）`,
    },
    // 窗口、调用
    noWindow: '找不到对应的窗口',
    noSession: '当前没有打开的文件',
    decideRecoveryFirst: '请先决定是否恢复上次未保存的内容',
    invalidArg: '参数不合法',
    invalidQuery: '搜索内容不合法',
    pathBusy: '这个文件正在打开或保存中，请稍后再试',
    notInRecent: '这个文件不在最近打开的列表里',
    windowHasFile: '这个窗口已经打开了一个文件',
    useNewFile: '请通过“新建文件”来选择保存位置',
    windowClosed: '窗口已关闭',
    useOpenFile: '请通过“打开文件”来选择要打开的文件',
    openInAnotherWindow: '这个文件已经在另一个窗口中打开了',
    notSaved: '没有保存',
    targetOpen: '目标文件正在某个窗口里开着，不能覆盖',
    badSender: '非法的调用来源',
    unknownCall: '未知的调用',
    // 文件与密码
    passwordInvalid: '密码不合法',
    passwordTooShort: (min: number) => `密码至少需要 ${min} 个字符`,
    passwordTooLong: '密码太长了',
    insideBackups: `这个位置是${APP_NAME}存放自动备份的地方，里面的文件会被定期清理。请先把这个文件复制到别的文件夹，再打开复制出来的那一份。`,
    selfCheckFailed: '保存前的自检没有通过，已中止保存（磁盘上的文件没有被改动）',
    badPassword: '密码不正确',
    fileMissing: '文件不存在（可能已被移动、改名或删除）',
    fileClosed: '文件已关闭',
    lastSaveFailed: '刚才的保存没有成功',
    fileMoved: '原文件已经不在原来的位置（可能被移动、改名或删除）',
    externalChange: '磁盘上的这个文件在打开之后被其他程序修改过',
    nothingToRecover: '没有可恢复的内容',
    verifyFailed: '写入校验失败：磁盘上的数据与要保存的不一致，原文件未被改动',
    // 文章、类别、标签
    articleUnreadable: '这篇文章的内容读不出来（文件可能已损坏）。可以试试它的历史版本，或者自动备份。',
    nameInvalid: (kind: NameKind) => `${KIND[kind]}名称不合法`,
    nameEmpty: (kind: NameKind) => `${KIND[kind]}名称不能为空`,
    nameTooLong: (kind: NameKind, max: number) => `${KIND[kind]}名称不能超过 ${max} 个字`,
    nameTaken: (kind: NameKind) => `已经有同名的${KIND[kind]}了`,
    titleInvalid: '标题不合法',
    docInvalid: '文档内容不合法',
    docUnserializable: '文档内容无法序列化',
    docTooLarge: '单篇文章内容过大',
    // 图片
    imageUnsupported: '不认识这种图片格式。能放进来的是 JPEG、PNG、GIF、WebP、AVIF 和 HEIC，别的格式请先导出成 JPEG 或 PNG。',
    imageTooLarge: (max: number) => `这张图片太大了：单张不能超过 ${Math.round(max / 1024 / 1024)} MB`,
    imageNotFound: '找不到这张图片',
    heicFailed: 'HEIC 照片转换失败。请在“照片”或“预览”里把它导出成 JPEG，再放进来。',
    heicUnsupported: '这台电脑上没法转换 HEIC 照片，请先把它导出成 JPEG。',
    readTextFailed: '没能读出这张图片上的字。',
    readTextUnsupported: '识别图片上的字要用 macOS 自带的功能，这台电脑上没有。',
    fileTooLarge: '文件里的文字和历史版本太多了，存下去就再也打不开，所以没有保存（磁盘上的文件没有被改动）。请把一部分文章放到另一个文件里。',
    articleNotFound: '找不到这篇文章',
    versionNotFound: '找不到这个历史版本（可能已被自动精简）',
    categoryNotFound: '类别不存在',
    tagListInvalid: '标签列表不合法',
    tagNotFound: '标签不存在',
    tooManyTags: '单篇文章的标签太多了',
    starsInvalid: '星的数量不合法',
    inherentInvalid: '固有时间不合法',
    notesInvalid: '批注内容不合法',
    linkUnsupported: '只能打开网页和邮件地址',
    categoryNotEmpty: '这个类别下还有文章，需要先指定把它们移动到哪个类别',
    orderInvalid: '排序参数不合法',
    recoveryWrongFile: '恢复数据不属于这个文件',
    recoveryInvalid: '恢复数据不合法',
    recoveryUnrecognized: '恢复数据无法识别',
    // 文件格式
    notJournalPad: `这不是一个${APP_NAME}文件`,
    tooNew: `这个文件由更新版本的${APP_NAME}创建，请升级软件后再打开`,
    tooOld: `这个文件是旧版${APP_NAME}存的，格式已经换了，这个版本打不开它。文件本身没有损坏，也没有被改动。`,
    unknownCodec: '文件使用了本版本不认识的内容编码，请升级软件',
    inflateFailed: '文章内容解压失败，文件可能已损坏',
    indexTooLarge: '文件索引过大',
    payloadUnrecognized: '文件内容无法识别',
    payloadVersionUnknown: '文件内容版本无法识别',
    indexIncomplete: '文件索引不完整',
    indexUnparsable: '文件索引无法解析',
    indexInvalid: (part: string) => `文件索引不合法（${part}）`,
    /** 文件索引里出问题的是哪一部分（只在文件损坏时出现，供排查）。 */
    indexPart: {
      contentRef: '内容引用',
      contentRange: '内容引用越界',
      contentCodec: '内容编码',
      root: '根对象',
      version: '版本',
      fileId: '文件标识',
      fileTimes: '文件时间',
      rev: '修订标识',
      lists: '列表',
      category: '类别',
      tag: '标签',
      duplicateCategory: '类别重复',
      duplicateTag: '标签重复',
      article: '文章',
      duplicateArticle: '文章重复',
      articleTitle: '文章标题',
      articleCategory: '文章类别',
      articleTags: '文章标签',
      articleStars: '文章的星',
      articleInherent: '文章固有时间',
      articleTimes: '文章时间',
      articleDeleted: '文章删除时间',
      articleStats: '文章统计',
      articleModified: '文章修改记录',
      articleVersions: '文章历史版本',
      versionEntry: '历史版本',
      writer: '写入者标识',
      asset: '图片',
      duplicateAsset: '图片重复',
      assetRange: '图片的位置',
      articleAssets: '文章用到的图片',
      articleNotes: '文章的批注',
    },
    kdfParamsInvalid: '文件头中的密钥参数不合法，文件可能已损坏',
    saltLength: '盐的长度不正确',
    kdfFailed: '密钥派生失败（可能是内存不足）',
    fileTooShort: '文件不完整（长度过短），可能已损坏',
    headerUnrecognized: '文件头无法识别，文件可能已损坏',
    encryptLength: '加密输出长度异常',
    authFailed: '文件内容校验失败：文件已损坏或被篡改',
    payloadIncomplete: '文件内容不完整',
    payloadLength: '文件内容长度异常',
  },

  vault: {
    /** 保存时兜底修复：类别丢失的文章归入这个类别（见 Vault.repairReferences）。 */
    rescueCategory: '恢复的文章',
  },

  // ---- 界面 ----------------------------------------------------------------

  fatal: {
    title: '界面出了点问题',
    safe: '写下的内容都还在，没有丢。',
    hint: '点击下面的按钮重新加载界面，就能回到刚才的文件继续编辑。',
    reload: '重新加载界面',
  },

  welcome: {
    newFile: '新建文件',
    newFileHint: '创建一个新的加密日记本',
    openFile: '打开文件',
    openFileHint: (ext: string) => `打开已有的 .${ext} 文件`,
    recent: '最近打开',
    removeRecent: '从列表中移除（不会删除文件）',
    footer: (version: string) => `${APP_NAME} ${version} · 完全离线运行，不联网`,
  },

  /** 正在做一件“做完之前谁也不能动”的事时，屏幕中间那句话。 */
  busy: {
    reverting: '正在放弃未保存的修改…',
    closing: '正在关闭…',
  },

  /** 操作的结果和确认（提示条、界面发起的系统询问框）。 */
  actions: {
    /** 操作失败时提示条的开头：“保存失败：原因” */
    failed: {
      closeFile: '关闭文件时出错',
      save: '保存失败',
      saveAs: '另存为失败',
      revert: '没有放弃任何修改',
      recover: '恢复失败',
      generic: '操作失败',
      openArticle: '打开文章失败',
      newArticle: '新建文章失败',
      patch: '修改失败',
      trash: '删除失败',
      restore: '还原失败',
      emptyTrash: '清空回收站失败',
      createTag: '创建标签失败',
      deleteCategory: '删除类别失败',
      deleteTag: '删除标签失败',
      reorder: '调整顺序失败',
      insertImage: '插入图片失败',
      saveImage: '图片没有存出去',
      openLink: '打开链接失败',
      copyLink: '复制网址失败',
    },
    bootFailed: '启动时出了点问题，请重新打开软件。',
    passwordChanged: '密码已修改。旧密码加密的自动备份已清除。',
    oldBackupsLeft: '密码已修改，但旧密码加密的自动备份没能全部删掉',
    oldBackupsLeftDetail: '从现在起，这个文件要用新密码打开。\n没删掉的那几份备份，用旧密码仍然打得开：请打开自动备份文件夹，把里面的文件手动删掉。',
    unsyncedSave: '有修改没能存进后台，这次保存不会包含它们',
    unsyncedWhich: (title: string, n: number) => `“${title}”${n > 1 ? ` 等 ${n} 篇文章` : ''}`,
    unsyncedSaveDetail: (which: string) =>
      `${which}的最新修改一直没能同步成功（常见原因：单篇文章内容过大）。\n这些修改目前只在这个窗口里。可以先保存其余内容，再回来处理（例如把那篇文章拆成几篇）。`,
    saveTheRest: '先保存其余内容',
    savedAs: (name: string) => `已另存为“${name}”，之后的保存都会写到新文件。`,
    nothingToRevert: '没有未保存的修改。',
    revertQuestion: '放弃所有未保存的修改？',
    revertDetail: '文件会回到上次保存时的样子。这一步不能撤销。',
    revertButton: '放弃修改',
    revertRefused: '没有放弃任何修改：刚才的保存没有成功。',
    nothingLeftToRevert: '修改都已经存进文件了，没有可以放弃的。',
    reverted: '已回到上次保存的状态。',
    recovered: '已恢复上次未保存的内容。确认无误后请按 ⌘S / Ctrl+S 保存。',
    recoverySkipped: (n: number) => `有 ${n} 篇文章没能恢复：恢复数据里没有它们的正文，现在的文件里也找不到。`,
    discardRecoveryQuestion: '确定放弃这些未保存的内容吗？',
    discardRecoveryDetail: '放弃之后无法再找回。文件会保持上次保存时的样子。',
    discard: '放弃',
    restoreRefused: '没有恢复。这个历史版本里可能有当前软件认不出的内容（用更新的软件才能恢复），或者这篇文章现在不能编辑。',
    restoredVersion: '已恢复到所选版本。这是一步普通的修改：可以撤销，也需要保存后才会写入文件。',
    trashed: '已移到回收站。',
    restored: '已还原。',
    purgeQuestion: (title: string) => `永久删除“${title}”？`,
    purgeDetail: '这篇文章、它的批注和全部历史版本都会被删除。保存文件之后就无法恢复了。',
    purge: '永久删除',
    purgeRefused: '没有删除：这篇文章已经不在回收站里了。',
    emptyTrashQuestion: (n: number) => `清空回收站（共 ${n} 篇）？`,
    emptyTrashDetail: '这些文章、它们的批注和全部历史版本都会被删除。保存文件之后就无法恢复了。',
    emptyTrash: '清空回收站',
    deleteCategoryQuestion: (name: string) => `删除类别“${name}”？`,
    deleteCategoryDetail: '这个类别下没有文章。',
    deleteTagQuestion: (name: string) => `删除标签“${name}”？`,
    deleteTagDetail: (used: number) =>
      used > 0 ? `有 ${used} 篇文章带有这个标签，删除后它会从这些文章上摘掉（文章本身不受影响）。` : '没有文章使用这个标签。',
    syncFailed: (reason: string) => `刚才的修改没能存进后台（${reason}）。内容还在这个窗口里，请先不要关闭。`,
    replaced: (n: number) => `已替换 ${n} 处。可以用撤销一次还原。`,
    noFormatCopied: '还没有可以粘贴的格式：先在带格式的文字上用一次“复制格式”（或格式刷）。',
    notInText: '没有插入：光标不在正文里。先在正文里点一下要放的地方。',
  },

  /** 让用户输入一个名字的对话框。 */
  ask: {
    firstCategory: {
      title: '先创建一个类别',
      label: '每篇文章都属于一个类别，比如“日记”“随感”“事件”“报告”。请给第一个类别起个名字：',
      placeholder: '例如：日记',
      confirm: '创建并开始写',
    },
    newCategory: { title: '新建类别', label: '类别名称', placeholder: '例如：随感', confirm: '创建' },
    newTag: { title: '新建标签', label: '标签名称', placeholder: '例如：旅游', confirm: '创建' },
  },

  workspace: {
    /** 栏与栏之间那条竖线上的提示。 */
    splitterTitle: '拖动可调整栏宽；双击恢复默认宽度',
  },

  sidebar: {
    all: '全部文章',
    noted: '有批注的',
    categories: '类别',
    newCategory: '新建类别',
    noCategories: '还没有类别',
    tags: '标签',
    tagModeTitle: '选中多个标签时：同时具有全部标签，还是具有任意一个',
    tagModeAll: '同时满足',
    tagModeAny: '任一满足',
    newTag: '新建标签',
    noTags: '还没有标签',
    stars: '星',
    noStars: '还没有标过星',
    /** 可以多选的那几样（标签、星）的提示。 */
    severalTitle: (name: string, key: string) => `${name}（按住 ${key} 点击可多选）`,
    time: '固有时间',
    customRange: '自定义时间范围…',
    noArticles: '还没有文章',
    collapse: '收起',
    expand: '展开',
    trash: '回收站',
    manage: '管理类别与标签',
  },

  list: {
    blank: '（空白）',
    unsyncedDot: '这篇文章的修改没能存进后台，目前只在这个窗口里',
    dirtyDot: '有未保存的修改',
    /** 正文和批注里一共命中了几处；capped：数到上限就不数了，显示成“999+ 处”。 */
    hits: (n: number, capped: boolean) => `${n}${capped ? '+' : ''} 处`,
    sort: { inherent: '按固有时间', created: '按创建时间', edited: '按修改时间', title: '按标题', words: '按字数' },
    searchPlaceholder: '搜索所有文章（精确匹配）',
    /** 搜索框窄到放不下上面那一句时用的（中栏最窄时也放得下）。 */
    searchPlaceholderShort: '搜索所有文章',
    searchTitle: '在所有文章的标题、正文和批注里做精确匹配',
    clearSearch: '清除搜索',
    matchCase: '区分大小写',
    wholeWord: '全字匹配（只对英文单词有意义）',
    sortBy: '排序方式',
    newestFirst: '当前：从新到旧（点击切换）',
    oldestFirst: '当前：从旧到新（点击切换）',
    mostFirst: '当前：从多到少（点击切换）',
    fewestFirst: '当前：从少到多（点击切换）',
    emptyTrash: '清空回收站',
    newArticle: '新建文章',
    categoryChip: (name: string) => `类别：${name}`,
    removeFilter: '取消',
    searching: '正在搜索…',
    found: (n: number, inText: number, inNotes: number) =>
      `找到 ${n} 篇${inText ? `，正文共 ${inText} 处` : ''}${inNotes ? `，批注共 ${inNotes} 处` : ''}`,
    /** 搜索结果里，一段摘要是从批注里来的。 */
    fromNote: '批注',
    /** 一行右边那个小记号的说明。 */
    notes: (n: number) => `有 ${n} 条批注`,
    clearAll: '全部清除',
    noMatches: '没有找到匹配的文章。',
    trashEmpty: '回收站是空的。',
    noArticles: '这个文件里还没有文章。点“新建文章”开始写第一篇吧。',
    noneMatch: '没有符合条件的文章。',
    count: (n: number) => `${n} 篇`,
    trashCount: (n: number) => `回收站：${n} 篇`,
    /** 列表底部：列出来的这些文章一共多少字。 */
    total: (n: number) => `共 ${words(n)}`,
    totalTitle: '查看这些文章的字数统计',
  },

  editor: {
    placeholder: '在这里开始写…',
    titlePlaceholder: '标题',
    pickOne: '从左边的列表里选一篇文章，或者',
    noArticles: '这个文件里还没有文章。',
    newArticle: '新建文章',
    inTrash: (deletedAt: string | null) => `这篇文章在回收站里${deletedAt ? `（删除于 ${deletedAt}）` : ''}，目前只能查看。`,
    restore: '还原',
    purge: '永久删除',
    degraded: '这篇文章里有当前版本不认识的内容。为避免损坏，已按只读方式打开。',
    forceEdit: '仍要编辑（不认识的内容会被舍弃）',
  },

  /** 刚粘贴完，光标旁边的两个按钮。 */
  paste: {
    label: '粘贴成',
    plain: '纯文本',
    plainTip: '只要文字，格式跟着这里',
    rich: '带格式',
    richTip: '字体、加粗、对齐、列表和表格都照原来的',
  },

  toolbar: {
    painter: '格式刷（双击可连续刷，Esc 结束）',
    cite: '引用',
    outdent: '减少缩进',
    indent: '增加缩进',
    alignLeft: '左对齐',
    alignCenter: '居中',
    alignRight: '右对齐',
    justify: '两端对齐',
    image: '插入图片',
    table: '表格',
    chat: '聊天记录',
    rule: '横线：也可以在空行上打 --- 再按回车',
    annotate: '批注：选中一段话就批这段话，没有选中就批整篇',
  },

  fonts: {
    /** 字体菜单里的两组：字体文件在应用里的，和这台电脑上装着的（见 renderer/src/editor/fonts.ts）。 */
    bundled: '自带字体',
    local: '本机字体',
    /** 中文字体在菜单里的名字。宋体、黑体、楷体、仿宋是自带的那四款。 */
    song: '宋体',
    hei: '黑体',
    pingfang: '苹方',
    yahei: '微软雅黑',
    kai: '楷体',
    fangsong: '仿宋',
    yuan: '圆体',
    xingkai: '行楷',
    lishu: '隶书',
    default: '默认字体',
    system: '系统字体',
    mixed: '（多种字体）',
    defaultIs: (name: string) => `默认 · ${name}`,
    fontTitle: '字体',
    filter: '筛选字体…',
    allSystem: (n: number) => `本机全部字体（${n}）…`,
    setDefaults: '设置正文默认字体与字号…',
    sizeTitle: '字号',
    customSize: '自定义磅值，回车',
    defaultSize: (label: string) => `默认（${label}）`,
    /** 字号的单位（输入框里可以带着它）。 */
    pointUnit: '磅',
    points: (pt: number) => `${pt} 磅`,
    namedPoints: (label: string, pt: number) => `${label}（${pt} 磅）`,
    /** 中文字号（Word 里的“小四”之类）。 */
    namedSizes: [
      { label: '初号', pt: 42 },
      { label: '小初', pt: 36 },
      { label: '一号', pt: 26 },
      { label: '小一', pt: 24 },
      { label: '二号', pt: 22 },
      { label: '小二', pt: 18 },
      { label: '三号', pt: 16 },
      { label: '小三', pt: 15 },
      { label: '四号', pt: 14 },
      { label: '小四', pt: 12 },
      { label: '五号', pt: 10.5 },
      { label: '小五', pt: 9 },
      { label: '六号', pt: 7.5 },
    ] as NamedSize[],
  },

  colors: {
    title: '字的颜色和底色',
    textColor: '字的颜色',
    highlight: '底色',
    /** 两排各自的头一格。 */
    default: { textColor: '默认', highlight: '没有底色' },
    names: { red: '红色', orange: '橙色', yellow: '黄色', green: '绿色', blue: '蓝色', purple: '紫色', gray: '灰色' },
  },

  meta: {
    categoryTitle: '类别（每篇文章有且只有一个）',
    newCategory: '新建类别…',
    removeTag: '移除这个标签',
    editTags: '添加或移除标签',
    tags: '标签',
    tagFilter: '查找或新建标签…',
    createTag: (name: string) => `新建标签“${name}”`,
    noTags: '还没有标签。输入名字后回车即可新建。',
    setStars: (n: number) => `标 ${n} 颗星`,
    clearStars: '去掉星',
    inherentTitle: '固有时间：这篇文章写的是哪一天。默认等于创建时间，可以修改。',
    inherent: '固有时间',
    inherentNote: '这篇文章写的是哪一天、哪一刻。它独立于实际的创建和修改时间，列表默认按它排序。',
    now: '现在',
    yesterday: '昨天',
    dayBefore: '前天',
    resetToCreated: '恢复为创建时间',
    createdAt: (time: string) => `实际创建于 ${time}`,
  },

  find: {
    noResults: '无结果',
    hideReplace: '收起替换',
    showReplace: '展开替换',
    placeholder: '在本文中查找',
    /** 查找框窄到放不下上面那一句时用的。 */
    placeholderShort: '查找',
    matchCase: '区分大小写',
    wholeWord: '全字匹配',
    previous: '上一处',
    next: '下一处',
    replaceWith: '替换为',
    replace: '替换',
    replaceAll: '全部替换',
  },

  /** 引用：正文里指向另一篇文章（或其中一段话）的一处链接。 */
  cite: {
    // ---- 一处引用在正文里显示成什么（标点跟着界面语言；标题、日期取的是被引文章现在的） ----
    /** 标题：加上书名号。 */
    titled: (title: string) => `《${title}》`,
    /** 整个放进括号里。 */
    paren: (inner: string) => `（${inner}）`,
    /** 标题和日期都显示、不加括号：标题写在行文里，日期跟在后面的括号里。title 已经带着书名号。 */
    both: (title: string, date: string) => `${title}（${date}）`,
    /** 标题和日期都显示、整个放进括号里。 */
    bothParen: (title: string, date: string) => `（${title}，${date}）`,
    /** 被引的文章找不到了（被永久删除了，或者这处引用是从别的文件里粘贴来的）。 */
    missing: '引用的文章已不存在',

    // ---- 鼠标停在一处引用上时的提示 ----
    tipEntry: (name: string, date: string) => `${name} · ${date}`,
    tipTrashed: '这篇文章在回收站里',
    tipQuote: (quote: string) => `“${quote}”`,
    tipFollow: '点击前往原文',
    tipMissing: '被引用的文章已经被永久删除，或者不在这个文件里。',

    // ---- 工具栏上的引用菜单 ----
    copySelection: '复制为引用：选中的这段话',
    copyEntry: '复制为引用：这篇文章',
    paste: '粘贴引用',
    /** 现在记着的是哪一处引用。name 见下面的 entryName。 */
    heldEntry: (name: string) => `已复制：${name}`,
    heldPassage: (name: string, quote: string) => `已复制：${name}里的“${quote}”`,
    /** “显示为”那一组选项的小标题。n：光标挨着（或选中）的引用有几处；0 表示没有，选的是以后新插入的引用用什么样子。 */
    styleTitle: (n: number) => (n === 0 ? '新插入的引用显示为' : n === 1 ? '这处引用显示为' : `选中的 ${n} 处引用显示为`),
    show: { date: '日期', title: '标题', both: '标题和日期' },
    parenOption: '放在括号里',

    // ---- 提示条 ----
    copiedEntry: (name: string) => `已复制引用：${name}。把光标放到要引用的地方，用“粘贴引用”插入。`,
    copiedPassage: (name: string) => `已复制引用：${name}里选中的这段话。把光标放到要引用的地方，用“粘贴引用”插入。`,
    nothingToCite: '这篇文章还是空的，没有可以引用的内容。',
    nothingCopied: '还没有可以粘贴的引用：先打开要引用的文章，选中一段话（什么都不选就是引用整篇），用一次“复制为引用”。',
    followMissing: '这处引用指向的文章已经不存在了。',
    passageGone: '这就是被引用的文章，但它后来改动过，当初引用的那段话已经找不到了。',

    // ---- 跳到原文之后的“返回” ----
    /** 提到一篇文章时怎么称呼它：有标题用标题，没有就用它的日期。 */
    entryName: (title: string, date: string) => (title ? `《${title}》` : `${date}的那篇`),
    backTo: (name: string) => `返回${name}`,
    backHere: '返回刚才的位置',
    dismissTrail: '不用返回了',
  },

  /** 被引用：一篇文章被哪些文章引用，以及哪些文章被引用得最多（见 components/CitedDialog.tsx）。 */
  cited: {
    /** 标题下面那一行里：有几篇文章引用了它。 */
    count: (n: number) => `被引 ${n}`,
    countTitle: (n: number) => `有 ${n} 篇文章引用了它。点击查看是哪几篇`,
    title: '被引用',
    by: (n: number) => `被 ${n} 篇文章引用`,
    openEntry: '打开这篇文章',
    none: '没有文章引用它',
    ranking: '被引排名',
    rankingHint: '按被几篇文章引用，从多到少排，没被引用过的不列。一篇文章里引了好几处，只算一次；回收站里的文章不算。',
    noneRanked: '还没有文章被引用过。',
    /** 从被引列表跳到一篇文章之后的“返回”。name 见 cite.entryName。 */
    backToList: (name: string) => `返回${name}的被引列表`,
    /** 永久删除、清空回收站时，提醒还有文章引用着它们。 */
    purgeWarning: (n: number) => `还有 ${n} 篇文章引用着它。删除之后，那些引用会显示成“引用的文章已不存在”。`,
    emptyTrashWarning: (n: number) => `其中 ${n} 篇还被别的文章引用着。删除之后，那些引用会显示成“引用的文章已不存在”。`,
  },

  /** 链接：正文里的一截字，按住 ⌘ 点一下，就在浏览器里打开它的网址（见 editor/link.ts）。 */
  link: {
    /** 右键菜单里的几项。 */
    ops: { insert: '插入链接…', open: '打开链接', copy: '复制网址', edit: '修改链接…', remove: '去掉链接' },
    insertTitle: '插入链接',
    editTitle: '修改链接',
    url: '网址',
    /** 填的不是网址。 */
    invalid: '这不是一个网址。网址里没有空格，例如 https://example.com；也可以填邮件地址。',
    name: '显示的文字',
    namePlaceholder: '不填，就直接显示网址',
    /** 跨了几段，或者里面有引用、换行的：显示的字不能在对话框里改。 */
    nameStays: '显示的文字保持原样。',
    insert: '插入',
    change: '修改',
    /** 鼠标停在一处链接上时的提示。key 是要按住的键。 */
    tip: (href: string, key: string) => `${href}\n按住 ${key} 点击打开`,
  },

  /** 批注：回看一篇文章时写下的感想（见 editor/notes.ts）。 */
  note: {
    /** 右键菜单里的那一项：选中了一段话，或者没有选中。 */
    annotate: { passage: '批注这段话…', entry: '批注整篇文章…' },
    /** 标题下面那一行里：有几条批注。点它切换显示和不显示。 */
    count: (n: number) => `批注 ${n}`,
    hide: '收起批注，只看原文',
    show: '显示批注',
    placeholder: '写下现在的想法…',
    done: '写完了',
    again: '再批一条',
    edit: '修改这条批注',
    remove: '删除这条批注',
    /** 写批注的那天，离这篇文章写的那天（固有时间）隔了多久。 */
    later: (years: number, months: number, days: number) =>
      years ? `${years} 年${months ? ` ${months} 个月` : ''}后` : months ? `${months} 个月后` : days ? `${days} 天后` : '当天',
    /** 后来（不是写下的当天）又改过。 */
    edited: (time: string) => `${time} 改过`,
    /** 批整篇的那一组，上面写的小标题。 */
    onEntry: '整篇',
    /** 批的那段话在正文里已经没有了。 */
    gone: (quote: string) => `原文里已经没有这段话了：“${quote}”`,
    goneObject: '原来批的那张图片，正文里已经没有了',
    deleteQuestion: '删除这条批注？',
    deleteDetail: (text: string) => `“${text}”\n\n批注没有历史版本，删掉以后不能撤销。`,
  },

  /** 物体：图片、表格（见 editor/figure.ts）。聊天记录的在下面。 */
  figure: {
    addCaption: '添加题注',
    inserting: '正在放入图片…',
    missing: '图片缺失',
    selectTable: '选中整个表格（连同题注）',
    resizeTip: '拖动改变大小，双击恢复自动大小',
    unreadable: '这张图片读不出来（文件可能已损坏）',
    /** 一张图片没放进来：name 是文件名。 */
    failed: (name: string, reason: string) => `“${name}”没有放进来：${reason}`,
    notInserted: '图片没有放进去：已经换了一篇文章',
    notInsertedReadonly: '图片没有放进去：这篇文章现在不能改',
    /** 表格按钮的格子图上：选中的是几行几列。 */
    tableSize: (rows: number, cols: number) => `${rows} 行 × ${cols} 列`,
    tableHint: '拖着选几行几列',
    tableOps: {
      rowAbove: '在上方插入行',
      rowBelow: '在下方插入行',
      columnLeft: '在左侧插入列',
      columnRight: '在右侧插入列',
      deleteRow: '删除行',
      deleteColumn: '删除列',
      merge: '合并单元格',
      split: '拆分单元格',
      headerRow: '标题行',
      deleteTable: '删除表格',
    },
    saveImage: '图片另存为…',
  },

  /** 聊天记录（见 editor/chat.ts）。 */
  chat: {
    /** 两个人的称呼：插入面板上的按钮；复制到别的软件里时，每条消息前面写着是谁说的（对方有名字就用名字）。 */
    them: '对方',
    me: '我',
    /** 还空着的名字、消息里写着的提示。 */
    nameHint: '对方的名字',
    says: { them: '对方说…', me: '我说…' },
    select: '选中整段聊天记录（连同题注）',
    ops: {
      themAbove: '在上方插入对方的消息',
      meAbove: '在上方插入我的消息',
      themBelow: '在下方插入对方的消息',
      meBelow: '在下方插入我的消息',
      switchSide: '换成另一方说的',
      editTime: '标上日期和时间…',
      deleteMessage: '删除消息',
      deleteChat: '删除聊天记录',
    },
    /** 标在消息上面的日期和时间：鼠标停在上面时的说明；改的时候，旁边那个叉。 */
    timeTip: '点一下，修改日期和时间',
    removeTime: '去掉日期和时间',
    /** 插入面板：一条消息一个气泡。 */
    pickHint: '点气泡，换成另一方说的。插入以后，写完一条按回车也能再加。',
    remove: '去掉这条消息',
    insert: (n: number) => `插入 ${n} 条消息`,
    fromShot: '从截图识别…',
  },

  /** 从聊天截图里取出一段聊天记录（见 renderer/src/components/ChatShotDialog.tsx）。 */
  chatShot: {
    title: '从截图识别聊天记录',
    drop: '粘贴聊天截图，或者把图片拖到这里',
    choose: '选择图片…',
    local: '在这台电脑上识别，不联网。截图不会存进文件，只留下认出来的对话。',
    reading: '正在识别…',
    more: '再加一张…',
    moreTip: '接着往下截的几张，按先后加进来，重复的部分只留一份',
    repeated: (n: number) => `有 ${n} 条和前面重复，只留了一份`,
    /** 截图是哪天的：截图上的“昨天”“星期三”按它推算。 */
    day: '截图是哪天的',
    dayTip: '截图上写的“昨天”“星期三”，按这一天往前推算',
    check: '请对照左边的截图看一遍，改好了再插入。',
    blank: '这条没认出字',
    putBack: '放回来',
    doubtful: '可能是引用、语音或卡片，不要就去掉',
    cut: '这条没有截全，看看少了什么',
    emoji: '有表情或图片，认不出来，要自己补上',
    nothing: (name: string) => `“${name}”里没有认出聊天气泡`,
    failed: (name: string, reason: string) => `“${name}”没有识别成：${reason}`,
    leaveQuestion: '不要这段聊天记录了？',
    leaveDetail: '认出来的和已经改好的都会丢掉。',
    leave: '不要了',
    stay: '继续核对',
  },

  status: {
    saving: '正在保存…',
    stuckHere: '修改没能存进后台 · 点这里重试',
    stuckElsewhere: (n: number) => `有 ${n} 篇文章的修改没能存进后台 · 点这里查看`,
    dirty: (key: string) => `有未保存的修改 · ${key} 保存`,
    saved: '已保存',
    savedAt: (time: string) => `已保存于 ${time}`,
    wordsTitle: '中文按字、英文按词统计，批注不算在内。点击查看明细',
    words: (total: number, selected: number) =>
      `${selected > 0 ? `已选 ${selected.toLocaleString()} / ` : ''}${words(total)}`,
    charsTitle: '不计空白的字符数',
    chars: (total: number, selected: number) =>
      `${selected > 0 ? `${selected.toLocaleString()} / ` : ''}${total.toLocaleString()} 字符`,
    createdTitle: (time: string) => `创建于 ${time}`,
    created: (time: string) => `创建 ${time}`,
    historyTitle: '查看历次修改时间与历史版本',
    neverSaved: '尚未保存过',
    modified: (time: string) => `修改 ${time}`,
    modifiedTimes: (n: number) => ` · 共 ${n} 次`,
    noArticle: '未选择文章',
    stuckElsewhereTitle: '这些修改目前只在这个窗口里。点击打开那篇文章（打开时会再试一次）',
    clickToSave: '点击保存',
    allSaved: '所有修改都已写入文件',
    zoomOut: '缩小',
    zoomReset: '恢复 100%',
    zoomIn: '放大',
  },

  password: {
    hide: '隐藏密码',
    show: '显示密码',
    capsLock: '大写锁定已打开',
    atLeast: (n: number) => `至少 ${n} 个字符`,
    openTitle: '输入密码',
    /** “打开 <文件名>” */
    openLead: '打开',
    placeholder: '这个文件的密码',
    unlocking: '正在解锁…',
    open: '打开',
    wrong: '密码不正确，请再试一次。',
    wrongHint:
      '试了几次都不对？留意大小写锁定和输入法。密码无法找回；另外，文件开头的一小段如果损坏了，也会表现为“密码不正确”——那种情况可以到自动备份里找前几天的版本（位置见“帮助 › 使用说明”）。',
    createTitle: '为新文件设置密码',
    /** “新文件 <文件名>” */
    createLead: '新文件',
    password: '密码',
    again: '再输入一次',
    confirmPlaceholder: '确认密码',
    mismatch: '两次输入的密码不一样。',
    noRecovery: '这个文件的全部内容都用这个密码加密。**密码没有任何找回办法**——忘记密码，文件就永远打不开了。',
    remembered: '我已记牢这个密码',
    creating: '正在创建…',
    createFile: '创建文件',
    changeTitle: '修改密码',
    current: '当前密码',
    newPassword: '新密码',
    newAgain: '再输入一次新密码',
    newMismatch: '两次输入的新密码不一样。',
    changeNote: (dirty: boolean) =>
      `修改后，磁盘上的文件会立刻用新密码重新加密，旧密码随即失效；用旧密码加密的自动备份会被清除（文件以前放在别处、叫别的名字时留下的除外）。${dirty ? '你当前未保存的修改不受影响，仍需另行保存。' : ''}`,
    wrongCurrent: '当前密码不正确。',
    reencrypting: '正在重新加密…',
    change: '修改密码',
  },

  /** 导出成 PDF、纯文本（见 components/ExportDialog.tsx）。 */
  export: {
    title: '导出',
    submit: '导出…',
    working: '正在导出…',
    what: '导出哪些文章',
    scope: { entry: '这篇文章', list: '当前列表', all: '全部文章' },
    count: (n: number) => `${n} 篇，按列表里的顺序`,
    /** 没有在筛选时：告诉他怎样只导出一部分。 */
    filterHint: '只想导出某个类别、标签、几颗星或某段时间的：先在左侧栏点它，再来导出，这里会多出一项“当前列表”。',
    format: '存成',
    formats: { pdf: 'PDF', txt: '纯文本（TXT）' },
    encrypt: '加密这份 PDF',
    encrypted: '打开这份 PDF 时要输入密码，和这个文件的密码一样。',
    plain: '导出的文件**没有加密**，谁拿到它都能看。确定要这样导出，请输入这个文件的密码。',
    done: (n: number, name: string) => `已导出 ${n} 篇文章：${name}`,
    unsynced: '有文章最新的修改没能存进后台，导出来会缺掉它们。请先点状态栏上的红字，处理好那一篇。',

    // ---- 写在导出的文件里的 ----
    category: (name: string) => `类别：${name}`,
    tags: (names: string[]) => `标签：${names.join('、')}`,
    /** 纯文本里，图片写成这样。 */
    image: '[图片]',
  },

  recovery: {
    title: '发现上次没有保存的内容',
    later: '稍后再决定（关闭文件）',
    discard: '放弃这些内容…',
    apply: '恢复',
    /** 带标记的一段话。count：有几篇文章的修改；others：类别、标签表也有改动。 */
    summary: (count: number, others: boolean, time: string) =>
      `上次使用时，软件没有正常关闭（可能是崩溃、断电或被强制退出）。当时有 ${
        count > 0 ? `**${count}** 篇文章的修改${others ? '（以及类别、标签的改动）' : ''}` : '对类别、标签的改动'
      }还没有保存，最后记录于 **${time}**。`,
    explain: '选择“恢复”会把这些修改找回来，作为**未保存的修改**放回文件里：你可以检查之后再决定是否保存。',
    /** 后面跟着那个位置（完整路径）。 */
    elsewhere:
      '这些修改是在下面这个位置的文件里写下的。文件后来搬到了这里、或者改了名的话，照常恢复就行。如果那个文件还在，只是现在看不到（比如它所在的硬盘没接上），而这个是它的一份拷贝，请选“稍后再决定”，等它回来了先打开它。',
    olderBase: (savedAt: string | null) =>
      `注意：这些修改是在较早的一版文件（保存于 ${savedAt ?? '未知时间'}）之上做的，而磁盘上现在是另一版。恢复会用它们替换相应文章现在的内容——请恢复后仔细核对再保存。`,
  },

  manage: {
    title: '管理类别与标签',
    categoriesTab: (n: number) => `类别（${n}）`,
    tagsTab: (n: number) => `标签（${n}）`,
    hint: (kind: NameKind) =>
      `${kind === 'category' ? '每篇文章有且只有一个类别。' : '一篇文章可以没有标签，也可以有多个标签。'}篇数包含回收站里的文章。`,
    noCategories: '还没有类别。',
    noTags: '还没有标签。',
    newCategory: '新建类别',
    newTag: '新建标签',
    count: (n: number) => `${n} 篇`,
    moveUp: '上移',
    moveDown: '下移',
    rename: '重命名',
    delete: '删除',
  },

  deleteCategory: {
    title: (name: string) => `删除类别“${name}”`,
    submit: '移动文章并删除类别',
    explain: (n: number) =>
      `这个类别下有 **${n}** 篇文章（包含回收站里的）。每篇文章都必须属于一个类别，所以删除之前，需要先决定把它们移到哪里。`,
    onlyOne: '这是唯一的类别，没有别处可移。请先新建另一个类别。',
    moveTo: '把这些文章移动到',
  },

  history: {
    title: '历史版本与修改记录',
    editing: '正在编辑（尚未保存）',
    lastSaved: '上次保存的版本',
    current: '当前版本',
    hint: '每次保存时，内容有变化的文章会留下一个旧版本。较早的版本会自动精简（24 小时内全部保留；30 天内每小时一个；更早每天一个）。',
    restore: '恢复到这个版本',
    created: (time: string) => `创建于 ${time}`,
    loading: '正在读取…',
    neverSaved: '这篇文章还没有保存过。',
    /** 某一版的字数；delta 是比前一版多了（少了）几个字，没有前一版、或者一样多时不写。 */
    words: (n: number, delta: number | null) =>
      `${words(n)}${delta ? `（${delta > 0 ? '+' : '−'}${Math.abs(delta).toLocaleString()}）` : ''}`,
    restorable: '可恢复',
    thinnedSub: '有修改记录，内容已精简',
    modifiedAt: (time: string) => `修改于 ${time}`,
    thinnedNote: '这次修改只保留了时间记录，当时的内容已被自动精简。',
    currentNote: '这是磁盘上已保存的版本。想回到它，可以撤销，或使用“文件 › 放弃未保存的修改”。',
    pickNote: '选择左侧的一个版本查看内容。',
  },

  /** “字数统计”对话框。 */
  stats: {
    title: '字数统计',
    entryTab: '这篇文章',
    fileTab: '整个文件',

    // ---- 这篇文章 ----
    whole: '全文',
    selection: '选中',
    words: '字数',
    /** 字数由哪几样组成。 */
    parts: { han: '汉字', punct: '标点和符号', latin: '英文单词', numbers: '数字', other: '其他文字' },
    wordsNoPunct: '字数（不计标点）',
    chars: '字符数（不计空白）',
    charsWithSpaces: '字符数（计空白）',
    paragraphs: '段落',
    sentences: '句子',
    entryHint: '每个汉字、每个中文标点算 1 字，每个英文单词、每个数字也算 1 字。标题不算在内。',
    /** 批注单独数。 */
    notes: (count: number, n: number) => `另有批注 ${count.toLocaleString()} 条，共 ${words(n)}，不算在上面的字数里。`,

    // ---- 整个文件 ----
    scope: { all: '全部文章', list: '当前列表' },
    entries: '篇数',
    total: '总字数',
    average: '平均每篇',
    days: '有文章的天数',
    previousYear: '前一年',
    nextYear: '后一年',
    /** 一年的图按什么看。 */
    basis: { date: '按固有时间', writing: '按实际动笔' },
    basisTitle: {
      date: '每天的文章一共有多少字',
      writing: '每天实际写了多少字：一篇文章当天写的减去删的，加上当天写的批注',
    },
    /** 某一天（某个月、某一年）的数，接在日期后面。 */
    dateSummary: (entries: number, n: number) => `${entries} 篇，${words(n)}`,
    writingSummary: (added: number, removed: number) =>
      `写了 ${words(added)}${removed > 0 ? `，删了 ${words(removed)}` : ''}`,
    nothing: '没有',
    nothingWritten: '还没有写过字。',
    less: '少',
    more: '多',
    dateHint: '把鼠标移到某一天上，看那天写了多少。',
    writingHint: '从历史版本推算：一篇文章当天结束时比之前多出来的字，算那天写的。粘贴进来的、写的批注也算。',
    categories: '各类别',
    tags: '各标签',
    noTags: '这些文章都没有标签。',
    longest: '最长的文章',
    empty: '还没有文章。',
  },

  /** 日期、时间输入框右端的图标，和点开它弹出来的日历（见 datePicker.ts）。 */
  datePicker: {
    open: { date: '选日期', time: '选时间', 'datetime-local': '选日期和时间' },
    /** 日历上往前、往后翻一页：一页是一个月的日子、一年的月份，或者十二个年份。 */
    previous: { days: '上个月', months: '前一年', years: '更早的年份' },
    next: { days: '下个月', months: '后一年', years: '更晚的年份' },
    /** 点日历上面的标题：从日子换到月份，从月份换到年份。 */
    up: { days: '选月份', months: '选年份' },
    today: '今天',
    clear: '清除',
    hour: '时',
    minute: '分',
  },

  timeRange: {
    title: '按固有时间筛选',
    apply: '筛选',
    hint: '只显示固有时间落在这个范围内的文章。两端都包含；留空表示不限。',
    from: '从',
    to: '到',
    invalid: '开始日期不能晚于结束日期。',
  },

  defaults: {
    title: '正文默认字体与字号',
    hint: '没有单独设置过字体、字号的文字，会按这里的默认值显示。这只是本机的显示偏好，对所有文件生效，不会改动任何文章的内容。',
    font: '默认字体',
    size: '默认字号',
    showExcerpt: '文章列表里显示正文摘要',
  },

  about: {
    /** 带标记：软件名加粗。 */
    heading: (version: string) => `**${APP_NAME}**（${APP_NAME_EN}）${version}`,
    description:
      '本地、加密、以“文章”为单位的写作与日记编辑器。完全离线运行，不联网、不上传、不收集任何信息。每个文件用 scrypt 派生的密钥和 AES-256-GCM 整体加密；没有密码，除了文件的大致长度，什么都看不出来。',
    currentFile: '当前文件',
    location: '位置',
    created: '创建于',
    lastSaved: '上次保存',
    saveCount: (n: number) => `（第 ${n} 次）`,
    articles: '文章',
    stats: (total: number, n: number, trash: number) => `${total} 篇，共 ${words(n)}${trash ? `；回收站 ${trash} 篇` : ''}`,
    showInFolder: '在文件夹中显示',
    openBackups: '打开自动备份文件夹',
    backupsHint:
      '自动备份：每天第一次保存前，会把旧文件原样留一份（同样是加密的），保留最近 7 份。要用某一份备份时，先把它**复制到别的文件夹**，再用当时的密码打开复制出来的那一份。',
    /** 自带字体的署名：菜单里的名字各是哪一款字体。 */
    fonts:
      '自带字体：宋体是思源宋体，黑体是思源黑体，楷体是霞鹜文楷，仿宋是朱雀仿宋；另带 Tinos、Arimo 和 Source Code Pro。它们都按 SIL 开源字体许可（OFL 1.1）随软件分发。',
  },

  help: {
    title: '使用说明',
    sections: ({ mod, mac, backups, ext }: HelpParams): HelpSection[] => [
      {
        heading: '文件与文章',
        items: [
          `一个${APP_NAME}文件里可以存放成千上万篇独立的**文章**。每篇文章有标题、一个**类别**、任意多个**标签**，还可以标一到三颗**星**：标题下面点第几颗就是几颗，再点一下同一颗就去掉。`,
          '每篇文章有三种时间：**创建时间**、**历次修改时间**（自动记录），以及可以自己改的**固有时间**——它表示“这篇文章写的是哪一天”，补写前几天的日记时把它改成那一天即可。列表默认按固有时间排序。',
        ],
      },
      {
        heading: '保存',
        items: [
          `和 Word 一样，修改**不会自动保存**。按 [[${mod}S]] 才会写入文件；不保存就关闭，文件会保持上次保存时的样子。`,
          '万一软件崩溃或断电，未保存的修改会在下次打开这个文件时提示恢复。',
          '每次保存，有变化的文章会留下旧版本，可在“文章 › 历史版本与修改记录”里查看和恢复。',
        ],
      },
      {
        heading: '查找',
        items: [
          `左上方的搜索框在**所有文章**的标题、正文和批注里做精确匹配（[[${mod}⇧F]]）。`,
          `[[${mod}F]] 在**当前文章**内查找、替换。`,
          '左侧栏可按类别、标签、星、固有时间筛选，条件可以叠加。亮着的就是正在用的条件，再点一下取消；点“全部文章”清掉所有条件。',
        ],
      },
      {
        heading: '字数统计',
        items: [
          '点状态栏上的字数，看这篇文章的明细：汉字、标点、英文单词、数字各有多少，有几段、几句。选中了一段文字时，选中的部分单独列出来。批注另外数，不算在文章的字数里。',
          '“整个文件”那一页是所有文章的统计：每个月、每一天、各类别、各标签写了多少，哪几篇最长。一年里的每一天可以按固有时间看，也可以按实际动笔的日子看。',
          '文章列表底部是列出来的这些文章的总字数，跟着筛选和搜索变；点它，看的就是这些文章的统计。',
        ],
      },
      {
        heading: '字体',
        items: [
          '字体菜单里“自带字体”那一组的字体文件就在软件里：同一篇文章在哪台电脑上打开，都是一个样子。宋体、黑体、楷体、仿宋是四款开源字体（哪四款见“关于”）。',
          'Times New Roman 和 Arial 用的是电脑上装着的那一款；电脑上没有时，换成自带的、字宽相同的字体，换行的位置不变。',
          '“本机字体”是这台电脑上装着的字体。换一台没有装它的电脑，用了它的文字会显示成别的字体。',
        ],
      },
      {
        heading: '字的颜色和底色',
        items: [
          '选中文字，点工具栏上的 A：上面一排是字的颜色，下面一排是衬在字后面的底色，每一排最前面的那格是默认的（黑字，没有底色）。没有选中文字时，选的是接着打的字用什么颜色。',
          '格式刷带着颜色和底色走，清除格式把它们一起去掉。深色界面里，同一种颜色会换成在深色纸面上看得清的样子。',
        ],
      },
      {
        heading: '图片、表格与聊天记录',
        items: [
          '点工具栏上的图片按钮（或者菜单“插入 › 图片…”）选图片，也可以直接粘贴截图、把图片文件拖进正文。存进文件的都是原图，一个字节也不改（同样是加密的），放多少张都行。',
          `表格从工具栏上的表格按钮插入，拖着选几行几列。[[Tab]] 到下一格，在最后一格按 [[Tab]] 加一行。光标在表格里时，同一个按钮（或者右键菜单）里有增删行列、合并拆分单元格、标题行。拖两列之间的线可以调列宽。`,
          '聊天记录从工具栏上的气泡按钮插入：先排好有几条消息、各是谁说的，再填上对方的名字和每条消息。写完一条按 [[回车]] 写下一条，按 [[Tab]] 换成另一方说的，[[⇧回车]] 在一条消息里换行；在空着的最后一条上按 [[回车]]，就到下面接着写正文。光标在聊天记录里时，同一个按钮（或者右键菜单）里有插入、删除消息。',
          ...(mac
            ? [
                '有现成的聊天截图，就不用打字：点气泡按钮里的“**从截图识别…**”，选图片、粘贴或者拖进来，长截图、连着截的几张、整个窗口都行。对方说的、我说的、时间都会分好，对照着截图改一改，再插入。识别在这台电脑上完成，不联网。只认两个人的对话；有表情的、没截全的会标出来，要自己补上。',
              ]
            : []),
          '一条消息可以标上日期和时间，和微信一样写在它上方：光标放在这条消息里，在同一个菜单里选“标上日期和时间…”。标着的点一下就能改，点旁边的 × 去掉。',
          '图片、表格、聊天记录都独占一行。点图片（表格和聊天记录点左上角的小方块）就选中它，可以删除、复制、拖到别处，用工具栏上的左、中、右对齐；拖四个角改大小，双击角上的把手回到自动大小。',
          '选中它们时，下面出现“添加题注”，点一下就能写。题注跟着它走，空着就不显示。',
        ],
      },
      {
        heading: '横线',
        items: [
          '在空行上打三个减号 [[---]] 再按 [[回车]]，就是一条横线，把上下的段落分开。也可以点工具栏上的横线按钮，放在光标处。',
          '在横线下面那一行的开头按退格，就把它删掉。点一下横线是选中它，可以拖到别处、剪切、复制、删除。',
        ],
      },
      {
        heading: '格式刷',
        items: [
          '把一处文字的格式照搬到另一处：先把光标放在样板文字上（或者选中它），点工具栏上的刷子，再用鼠标拖过要改的文字。**双击**刷子可以连着刷好几处，按 [[Esc]] 或再点一次刷子结束。',
          '只选了一段话里的几个字时，带走的是文字的格式（字体、字号、颜色、加粗等）；光标停在段落里、或者选中了整段时，段落的对齐方式也一起带走。',
        ],
      },
      {
        heading: '粘贴',
        items: [
          '粘贴进来的只有文字，和自己在那里打出来的一样：字体、字号、颜色、加粗跟着光标处，对齐跟着那一段，在列表里一行就是一项。在这个软件里复制的图片、表格、聊天记录、横线、引用和链接不算格式，照样带过来。',
          '想要原来的格式，粘贴完点光标下面的“**带格式**”；再点“**纯文本**”又换回来。接着写，或者按 [[Esc]]，它们就收起了。复制的内容本来就没有格式时，不会出现。',
        ],
      },
      {
        heading: '链接',
        items: [
          '在正文里点右键，选“插入链接…”，填上网址，链接就写在光标处，接着往下写就行。**显示的文字**可以另外起，不填就直接显示网址。先选中几个字再点右键，就是给它们加上链接。',
          `按住 [[${mac ? '⌘' : 'Ctrl'}]] 点一下链接，就在浏览器里打开；光点一下是放光标，和别的字一样。在链接上点右键，可以打开它、复制网址、修改，或者去掉链接、只留下字。`,
          '自己打的、粘贴进来的网址只是文字，不会自动变成链接。',
        ],
      },
      {
        heading: '引用',
        items: [
          '在一篇文章里引用另一篇：打开要引用的文章，选中一段话（什么都不选就是引用整篇），点工具栏上的引号，选“复制为引用”；回到正在写的那一篇，把光标放在要引用的地方，选“粘贴引用”。',
          '引用可以显示成被引文章的**日期**、**标题**，或者两样都要；可以放在括号里，也可以直接写在行文中。把光标挨着一处引用（或者选中几处），在引号菜单里选。被引的文章改了标题或日期，引用会跟着变。',
          '**点一下引用**就跳到原文，当初引用的那段话会标出来。编辑区上方会出现“返回”，点它回到刚才的地方。',
          '一篇文章被别的文章引用了，标题下面写着“**被引 3**”：点它看是哪几篇、每年各有几篇，点其中一处就到引用它的地方，“返回”又回到这个列表。“文章 › 被引排名”把被引用过的文章从多到少排出来。回收站里的文章都不算。',
        ],
      },
      {
        heading: '批注',
        items: [
          '回看以前的文章时，可以把现在的想法写在旁边。批注是你的感想，不是修改意见：原文一个字都不动；同一段话隔几年再读，可以再批一条，以前写的还在。',
          `选中一段话、一个词或者一张图片，点工具栏上的批注按钮（${mac ? '[[⌥⌘M]]' : '[[Ctrl+Alt+M]]'}）；什么都不选，批的是整篇文章。写完点别处就行。每一条都标着写下的时间，以及离这篇文章写的那天隔了多久。`,
          '批注写在那段话下面，批整篇的写在文末。鼠标移到一条批注上，右边有“再批一条”、修改和删除。点标题下面的“批注”，可以把批注都收起来，只看原文。',
          '批注和正文互不相干：写批注不算修改文章，修改时间、历史版本、字数都不变，复制正文也不会带上它。它同样要保存才写进文件，也能搜到。',
          '以后改了正文，批注跟着那段话走。那段话要是整个删掉了，批注挪到文末，写明当时批的是哪句。',
        ],
      },
      {
        heading: '快捷键',
        keys: [
          ['撤销 / 重做', `[[${mod}Z]] / [[${mac ? '⇧⌘Z' : 'Ctrl+Y'}]]${mac ? ' （也支持 [[Ctrl+Z]] / [[Ctrl+Y]]）' : ''}`],
          ['加粗 / 斜体 / 下划线', `[[${mod}B]] / [[${mod}I]] / [[${mod}U]]`],
          ['项目符号 / 编号列表', `[[${mod}⇧8]] / [[${mod}⇧7]]，或在行首输入 [[-]]、[[1.]] 加空格`],
          ['列表缩进 / 取消缩进', '[[Tab]] / [[⇧Tab]]'],
          ['复制格式 / 粘贴格式', mac ? '[[⌥⌘C]] / [[⌥⌘V]]' : '[[Ctrl+Alt+C]] / [[Ctrl+Alt+V]]'],
          ['复制为引用 / 粘贴引用 / 返回引用处', mac ? '[[⇧⌘K]] / [[⌘K]] / [[⌘[]]' : '[[Ctrl+Shift+K]] / [[Ctrl+K]] / [[Ctrl+[]]'],
          ['批注', mac ? '[[⌥⌘M]]' : '[[Ctrl+Alt+M]]'],
          ['新建文章', `[[${mod}N]]`],
          ['保存 / 另存为', `[[${mod}S]] / [[${mod}⇧S]]`],
        ],
      },
      {
        heading: '导出',
        items: [
          '菜单“文件 › 导出…”把文章存成 PDF 或者纯文本：正开着的这一篇、全部，或者列表里现在列着的这些。只想导出某个类别、标签、几颗星或某段时间的，先在左侧栏点它。',
          'PDF 可以加密，打开时要输入和这个文件一样的密码。纯文本和不加密的 PDF 谁拿到都能看，所以要先输入一遍密码才导出。',
        ],
      },
      {
        heading: '密码',
        items: ['每个文件有自己的密码，可在“文件 › 修改密码”里更改。**密码无法找回**，请务必记牢。'],
      },
      {
        heading: '备份',
        items: [
          `每天第一次保存前，软件会把旧文件原样留一份（同样是加密的），保留最近 7 份，放在 \`${backups}\` 下面。要用某一份时，先把它**复制到别的文件夹**再打开。`,
          `自动备份和原文件通常在同一块硬盘上，防不了硬盘损坏。请自己定期把 \`.${ext}\` 文件复制到别处——它是加密的，放在哪里都安全。`,
        ],
      },
      {
        heading: '栏宽',
        items: ['按住栏与栏之间的竖线拖动，可以调整左栏、中栏的宽度；**双击**竖线，它左边那一栏恢复默认宽度。'],
      },
      {
        heading: '界面语言',
        items: ['界面可以用中文或英文显示，在菜单“视图 › 语言”里切换。这只是这台电脑上的显示设置，不会改动任何文件。'],
      },
    ],
  },
};

/** 一套完整的界面文案。英文那一份必须和中文这一份形状完全一样。 */
export type Messages = typeof zh;
