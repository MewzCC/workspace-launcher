// 渲染层 IPC 调用封装
// 统一从 window.api 调用主进程服务
// 各 React 组件通过具名导入使用对应 API
const api = window.api

export const appVersion = api.version || '0.0.0'
export const navigationReady = () => api.navigationReady?.()

async function unwrap(result) {
  const value = await result
  if (value && typeof value === 'object' && value.error) {
    throw new Error(value.error)
  }
  return value
}

// 工作空间 API
export const workspaceApi = {
  list: () => unwrap(api.workspace.list()),
  get: (id) => unwrap(api.workspace.get(id)),
  create: (data) => unwrap(api.workspace.create(data)),
  update: (id, data) => unwrap(api.workspace.update(id, data)),
  remove: (id) => unwrap(api.workspace.delete(id)),
  launch: (id, options) => unwrap(api.workspace.launch(id, options)),
  close: (id) => unwrap(api.workspace.close(id))
}

export const shortcutApi = {
  getCustom: () => unwrap(api.shortcut.getCustom()),
  setCustom: (items) => unwrap(api.shortcut.setCustom(items)),
  setRecording: (value) => api.shortcut?.setRecording?.(value),
  update: (workspaceId, accelerator) => unwrap(api.shortcut.update(workspaceId, accelerator)),
  status: () => unwrap(api.shortcut.status()),
  validate: (accelerator, workspaceId) =>
    unwrap(api.shortcut.validate(accelerator, workspaceId))
}

// 软件 API
export const softwareApi = {
  list: () => api.software.list(),
  get: (id) => api.software.get(id),
  create: (data) => api.software.create(data),
  createValidated: (data) => api.software.createValidated(data),
  update: (id, data) => api.software.update(id, data),
  updateValidated: (id, data) => api.software.updateValidated(id, data),
  remove: (id) => api.software.delete(id),
  testLaunch: (id) => api.software.testLaunch(id),
  getProcessStatuses: (exePaths) => api.software.getProcessStatuses(exePaths),
  // 标准扫描：开始菜单 + Program Files 的 .lnk 快捷方式
  scan: () => api.software.scan(),
  cancelScan: () => api.software.cancelScan(),
  searchInstalled: (query) => api.software.searchInstalled(query),
  // 批量创建软件
  bulkCreate: (items) => api.software.bulkCreate(items),
  bulkCreateValidated: (items) => api.software.bulkCreateValidated(items),
  // 获取可用盘符列表
  getDrives: () => api.software.getDrives(),
  // 扫描指定盘符的 .exe 文件
  scanDrive: (driveLetter, options) => api.software.scanDrive(driveLetter, options),
  // 扫描指定目录的 .exe 文件
  scanDirectory: (dirPath, options) => api.software.scanDirectory(dirPath, options),
  // 提取单个文件图标（返回 data URL）
  getIcon: (filePath) => api.software.getIcon(filePath),
  // 批量提取文件图标（返回 { [filePath]: dataURL }）
  getIcons: (filePaths) => api.software.getIcons(filePaths)
}

export const batScriptApi = {
  list: () => api.batScript.list(),
  listByWorkspace: (workspaceId) => api.batScript.listByWorkspace(workspaceId),
  setWorkspaceScripts: (workspaceId, items) =>
    api.batScript.setWorkspaceScripts(workspaceId, items),
  create: (data) => api.batScript.create(data),
  update: (id, data) => api.batScript.update(id, data),
  remove: (id) => api.batScript.delete(id),
  run: (id) => api.batScript.run(id)
}

export const processApi = {
  list: (options) => api.process.list(options),
  terminate: (pid) => api.process.terminate(pid)
}

// 性能监视 API：返回 CPU / 内存 / 磁盘 / GPU 快照
export const perfApi = {
  snapshot: () => api.perf.snapshot(),
  topProcesses: () => api.perf.topProcesses()
}

// 脚本 API
export const scriptApi = {
  listByWorkspace: (workspaceId) => api.script.listByWorkspace(workspaceId),
  upsert: (data) => api.script.upsert(data)
}

// 日志 API
export const logsApi = {
  list: (workspaceId, limit) => api.logs.list(workspaceId, limit),
  listAll: (limit) => api.logs.listAll(limit)
}

export const storageApi = {
  info: () => unwrap(api.storage.info()),
  open: () => unwrap(api.storage.open()),
  relocate: (directory) => unwrap(api.storage.relocate(directory))
}

export const dataApi = {
  clearAll: () => unwrap(api.data.clearAll()),
  export: (filePath) => unwrap(api.data.export(filePath)),
  import: (filePath) => unwrap(api.data.import(filePath))
}

export const diagnosticsApi = {
  getReport: () => unwrap(api.diagnostics.getReport()),
  copyReport: () => unwrap(api.diagnostics.copyReport()),
  openLogs: () => unwrap(api.diagnostics.openLogs()),
  report: (eventName, details) => api.diagnostics.report(eventName, details)
}

export const updateApi = {
  status: () => unwrap(api.update.status()),
  check: () => unwrap(api.update.check()),
  download: () => unwrap(api.update.download()),
  install: () => unwrap(api.update.install()),
  skip: () => unwrap(api.update.skip()),
  lastResult: () => unwrap(api.update.lastResult()),
  clearLastResult: () => unwrap(api.update.clearLastResult()),
  releases: () => unwrap(api.update.releases()),
  downloadRelease: (url) => unwrap(api.update.downloadRelease(url))
}

// 对话框 API
export const dialogApi = {
  openFile: (filters) => api.dialog.openFile(filters),
  openFiles: (filters) => api.dialog.openFiles(filters),
  openDirectory: () => api.dialog.openDirectory(),
  saveFile: (options) => api.dialog.saveFile(options)
}

export const externalApi = {
  open: (url) => api.external.open(url)
}

export const systemApi = {
  getPreferences: () => api.system.getPreferences(),
  setOpenAtLogin: (enabled) => api.system.setOpenAtLogin(enabled),
  setStartMinimized: (enabled) => api.system.setStartMinimized(enabled),
  setCloseToTray: (enabled) => api.system.setCloseToTray(enabled),
  setKillBeforeLaunch: (enabled) => api.system.setKillBeforeLaunch(enabled),
  setUpdateNotify: (enabled) => api.system.setUpdateNotify(enabled),
  setUpdateMode: (mode) => api.system.setUpdateMode(mode),
  setPetEnabled: (enabled) => api.system.setPetEnabled(enabled)
}

export const petApi = {
  move: (x, y, instanceId) => api.pet.move(x, y, instanceId),
  dragStart: (instanceId) => api.pet.dragStart(instanceId),
  dragMove: (instanceId) => api.pet.dragMove(instanceId),
  dragEnd: (instanceId) => api.pet.dragEnd(instanceId),
  bubbleDragStart: (instanceId) => api.pet.bubbleDragStart(instanceId),
  bubbleDragMove: (instanceId) => api.pet.bubbleDragMove(instanceId),
  bubbleDragEnd: (instanceId) => api.pet.bubbleDragEnd(instanceId),
  bubbleNudge: (delta, instanceId) => api.pet.bubbleNudge(instanceId, delta),
  resetBubblePosition: (instanceId) => unwrap(api.pet.resetBubblePosition(instanceId)),
  toggleVisibility: () => unwrap(api.pet.toggleVisibility()),
  setVisibilityShortcut: (accelerator) => unwrap(api.pet.setVisibilityShortcut(accelerator)),
  setMousePassthrough: (passthrough, instanceId) => api.pet.setMousePassthrough(passthrough, instanceId),
  savePosition: (instanceId) => api.pet.savePosition(instanceId),
  performAction: (action, instanceId) => api.pet.performAction(action, instanceId),
  openMain: () => unwrap(api.pet.openMain()),
  showMenu: (instanceId) => unwrap(api.pet.showMenu(instanceId)),
  setChatOpen: (open, instanceId) => unwrap(api.pet.setChatOpen(open, instanceId)),
  setChatHeight: (height, instanceId) => unwrap(api.pet.setChatHeight(height, instanceId)),
  showBubble: (text, duration, instanceId) => unwrap(api.pet.showBubble(text, duration, instanceId)),
  reportBubbleSize: (size, instanceId) => api.pet.reportBubbleSize(size, instanceId),
  home: (instanceId) => unwrap(api.pet.home(instanceId)),
  getConfig: (instanceId) => unwrap(api.pet.getConfig(instanceId)),
  getMovementArea: (instanceId) => unwrap(api.pet.getMovementArea(instanceId)),
  listModels: () => unwrap(api.pet.listModels()),
  refreshModels: () => unwrap(api.pet.refreshModels()),
  listInstances: () => unwrap(api.pet.listInstances()),
  setInstanceEnabled: (id, enabled) => unwrap(api.pet.setInstanceEnabled(id, enabled)),
  getModelsStorage: () => unwrap(api.pet.getModelsStorage()),
  openModelsStorage: () => unwrap(api.pet.openModelsStorage()),
  importModel: (manifestPath) => unwrap(api.pet.importModel(manifestPath)),
  pathForDroppedFile: (file) => api.pet.pathForDroppedFile(file),
  previewImport: (paths, options) => unwrap(api.pet.previewImport(paths, options)),
  cancelImport: (token) => unwrap(api.pet.cancelImport(token)),
  useImport: (token, options) => unwrap(api.pet.useImport(token, options)),
  exportCreationSkill: () => unwrap(api.pet.exportCreationSkill()),
  selectModel: (id) => unwrap(api.pet.selectModel(id)),
  removeModel: (id) => unwrap(api.pet.removeModel(id)),
  updateSettings: (settings, instanceId) => unwrap(api.pet.updateSettings(settings, instanceId)),
  interactionStatus: () => unwrap(api.pet.interactionStatus()),
  listInteractions: (limit) => unwrap(api.pet.listInteractions(limit)),
  updateInteractionSettings: (settings) => unwrap(api.pet.updateInteractionSettings(settings)),
  startInteraction: (request) => unwrap(api.pet.startInteraction(request)),
  stopInteraction: () => unwrap(api.pet.stopInteraction()),
  getInteractionMemories: (petAId, petBId) => unwrap(api.pet.getInteractionMemories(petAId, petBId)),
  clearInteractionMemories: (petAId, petBId) => unwrap(api.pet.clearInteractionMemories(petAId, petBId)),
  studyGet: (instanceId) => unwrap(api.pet.studyGet(instanceId)),
  studyAction: (action, instanceId, token) => unwrap(api.pet.studyAction(instanceId, action, token)),
  studyUpdateSettings: (settings, instanceId) => unwrap(api.pet.studyUpdateSettings(instanceId, settings)),
  studyAdd: (entry, instanceId) => unwrap(api.pet.studyAdd(instanceId, entry)),
  studyAddWithAI: (request, instanceId) => unwrap(api.pet.studyAddWithAI(instanceId, request)),
  studyList: (language, limit, instanceId) => unwrap(api.pet.studyList(instanceId, language, limit)),
  studySearch: (options, instanceId) => unwrap(api.pet.studySearch(instanceId, options)),
  studyReview: (itemId, rating, instanceId) => unwrap(api.pet.studyReview(instanceId, itemId, rating)),
  studyRemove: (itemId, instanceId) => unwrap(api.pet.studyRemove(instanceId, itemId)),
  studyGenerate: (request, instanceId) => unwrap(api.pet.studyGenerate(instanceId, request)),
  studyClick: (instanceId) => unwrap(api.pet.studyClick(instanceId)),
  studyOpenAdd: (instanceId) => unwrap(api.pet.studyOpenAdd(instanceId)),
  studyValidateShortcut: (accelerator, instanceId, kind) => unwrap(api.pet.studyValidateShortcut(instanceId, accelerator, kind)),
  studyCloseAdd: (instanceId) => unwrap(api.pet.studyCloseAdd(instanceId)),
  onStudyChanged: (callback) => api.pet.onStudyChanged(callback),
  onInteractionChanged: (callback) => api.pet.onInteractionChanged(callback),
  onConfigChanged: (callback) => api.pet.onConfigChanged(callback),
  onAction: (callback) => api.pet.onAction(callback),
  onChatVisibility: (callback) => api.pet.onChatVisibility(callback),
  onBubbleContent: (callback) => api.pet.onBubbleContent(callback),
  onBubblePlacement: (callback) => api.pet.onBubblePlacement(callback)
}

export const aiApi = {
  getConfig: (petModelId) => unwrap(api.ai.getConfig(petModelId)),
  saveConfig: (config, petModelId) => unwrap(api.ai.saveConfig(config, petModelId)),
  detectModel: (petModelId) => unwrap(api.ai.detectModel(petModelId)),
  listModels: (request) => unwrap(api.ai.listModels(request)),
  chat: async (request) => {
    const result = await api.ai.chat(request)
    if (result?.error) {
      const error = new Error(result.error)
      for (const key of ['cancelled', 'conversationId', 'retryMessageId', 'hasToolCalls', 'retryable']) error[key] = result[key]
      throw error
    }
    return result
  },
  cancelChat: async (requestId) => unwrap(api.ai.cancelChat(requestId)),
  captureScreen: () => unwrap(api.ai.captureScreen()),
  getConversation: (id, petModelId) => unwrap(api.ai.getConversation(id, petModelId)),
  listConversations: (petModelId) => unwrap(api.ai.listConversations(petModelId)),
  createConversation: (title, petModelId) => unwrap(api.ai.createConversation(title, petModelId)),
  switchConversation: (id, petModelId) => unwrap(api.ai.switchConversation(id, petModelId)),
  clearConversation: (id, petModelId) => unwrap(api.ai.clearConversation(id, petModelId)),
  renameConversation: (id, title, petModelId) => unwrap(api.ai.renameConversation(id, title, petModelId)),
  deleteConversation: (id, petModelId) => unwrap(api.ai.deleteConversation(id, petModelId)),
  setMemoryMode: (mode, petModelId) => unwrap(api.ai.setMemoryMode(mode, petModelId)),
  listMemories: (options, petModelId) => unwrap(api.ai.listMemories(options, petModelId)),
  createMemory: (data, petModelId) => unwrap(api.ai.createMemory(data, petModelId)),
  updateMemory: (id, data, petModelId) => unwrap(api.ai.updateMemory(id, data, petModelId)),
  forgetMemory: (id, petModelId) => unwrap(api.ai.forgetMemory(id, petModelId)),
  clearMemories: (petModelId) => unwrap(api.ai.clearMemories(petModelId)),
  onConversationChanged: (callback) => api.ai.onConversationChanged(callback),
  onMemoryChanged: (callback) => api.ai.onMemoryChanged(callback),
  onChatDelta: (callback) => api.ai.onChatDelta(callback),
  onChatTool: (callback) => api.ai.onChatTool(callback)
}

// 主题同步 API：通知主进程切换原生 UI（菜单栏/标题栏）配色
export const themeApi = {
  set: (theme) => api.theme.set(theme),
  onChanged: (callback) => api.theme.onChanged(callback)
}

// 语言同步 API：通知主进程切换托盘/菜单等原生 UI 语言
export const languageApi = {
  set: (language) => api.language.set(language)
}

// 订阅工作空间启动进度，返回取消订阅函数
export const onLaunchProgress = (callback) => api.onLaunchProgress(callback)
export const onUpdateStatus = (callback) => api.onUpdateStatus(callback)
export const onNavigate = (callback) => api.onNavigate(callback)
