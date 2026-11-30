const fs = require('fs')
const path = require('path')
const zlib = require('zlib')
const { app, safeStorage } = require('electron')
const { settingsDao, conversationDao, memoryDao, petSocialMemoryDao, workspaceDao, softwareDao } = require('../db/index.cjs')
const petProfileService = require('./petProfileService.cjs')
const workspaceEngine = require('./workspaceEngine.cjs')
const processManager = require('./processManager.cjs')
const perfMonitor = require('./perfMonitor.cjs')
const { t } = require('../i18n.cjs')

const maintenanceChains = new Map()
const chattingConversations = new Set()
let projectDocsCache = null

// 读取项目发布历史（release-history.json 随应用打包在 resources），
// 作为项目背景注入 AI，让回答更了解 LaunchPad 的能力。
function getProjectDocs() {
  if (projectDocsCache !== null) return projectDocsCache
  try {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, 'release-history.json')]
      : [path.join(app.getAppPath(), 'release-history.json')]
    const filePath = candidates.find((item) => fs.existsSync(item))
    if (!filePath) {
      projectDocsCache = ''
      return projectDocsCache
    }
    const list = JSON.parse(fs.readFileSync(filePath, 'utf8'))
    const lines = (Array.isArray(list) ? list : []).slice(0, 8).map((item) => {
      const notes = String(item.notes || '')
        .replace(/^#{1,6}\s+.*$/gm, '')
        .replace(/\n+/g, ' ')
        .trim()
      return `- v${item.version}: ${notes.slice(0, 220)}`
    })
    projectDocsCache = lines.join('\n')
    return projectDocsCache
  } catch (_) {
    projectDocsCache = ''
    return projectDocsCache
  }
}

function projectContext() {
  const docs = getProjectDocs()
  if (!docs) return ''
  return `\n\nProject background (LaunchPad is a Windows workspace launcher with a desktop pet assistant). Feature history:\n${docs}\nUse this background to answer questions about the product accurately.`
}

// ===== 多模态（图片识别）=====
// 图片以 data URL 形式随消息传入，主进程只做格式与体积收敛，
// 不落盘、不读取本地路径，避免自定义模型端需要额外的文件访问能力。
const MAX_CHAT_IMAGES = 4
const MAX_IMAGE_CHARS = 4 * 1024 * 1024
const IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i

function visionEnabled() {
  return settingsDao.get('aiVisionEnabled') !== false
}

function sanitizeImages(images) {
  if (!Array.isArray(images)) return []
  const result = []
  for (const item of images) {
    if (result.length >= MAX_CHAT_IMAGES) break
    const value = String(item || '').trim()
    if (!value || value.length > MAX_IMAGE_CHARS) continue
    if (!IMAGE_DATA_URL_RE.test(value)) continue
    result.push(value)
  }
  return result
}

// 按接口格式生成一条用户消息的内容；只有文本时保持纯字符串，兼容性最好。
function buildContentParts(text, images, apiFormat) {
  const parts = []
  if (text) {
    parts.push(apiFormat === 'responses' ? { type: 'input_text', text } : { type: 'text', text })
  }
  for (const url of images) {
    parts.push(apiFormat === 'responses'
      ? { type: 'input_image', image_url: url, detail: 'auto' }
      : { type: 'image_url', image_url: { url } })
  }
  return parts
}

// 把会话记录转成模型输入：仅为最近 3 条含图消息保留图片，且总张数受限，
// 避免上下文无限膨胀；同时返回图片总数用于系统提示。
function buildChatHistory(rows, apiFormat) {
  const imagesByMessage = new Map()
  let budget = MAX_CHAT_IMAGES
  for (let index = rows.length - 1; index >= 0 && budget > 0 && imagesByMessage.size < 3; index -= 1) {
    const row = rows[index]
    if (row.role !== 'user') continue
    const images = Array.isArray(row.metadata?.images)
      ? row.metadata.images.filter((url) => typeof url === 'string').slice(0, budget)
      : []
    if (!images.length) continue
    imagesByMessage.set(row.id, images)
    budget -= images.length
  }
  let imageCount = 0
  const history = rows.map((row) => {
    const images = imagesByMessage.get(row.id) || []
    if (!images.length) return { role: row.role, content: row.content }
    imageCount += images.length
    return { role: row.role, content: buildContentParts(row.content, images, apiFormat) }
  })
  return { history, imageCount }
}

// 非原生调用（摘要、记忆提取等）只需要纯文本，同时保留已构造好的内容分段。
function normalizeTextInput(input) {
  return input.map((item) => ({
    role: item?.role === 'assistant' ? 'assistant' : 'user',
    content: Array.isArray(item?.content) ? item.content : String(item?.content || '').slice(0, 12000)
  })).filter((item) => (Array.isArray(item.content) ? item.content.length > 0 : item.content.trim()))
}

// ===== 模型能力检测 =====
// 生成一张 16×16 纯色 PNG 作为探测图，避免依赖本地文件，也保证所有
// 支持图片输入的厂商都能解析（内容无关紧要，只用于确认图片是否被接受）。
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    table[index] = value
  }
  return table
})()

function crc32(buffer) {
  let value = -1
  for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8)
  return (value ^ -1) >>> 0
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, 'ascii')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length, 0)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0)
  return Buffer.concat([length, typeBuffer, data, crc])
}

let testImageCache = null
function testImageDataUrl() {
  if (testImageCache) return testImageCache
  const size = 16
  const rowSize = 1 + size * 3
  const raw = Buffer.alloc(size * rowSize)
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const offset = y * rowSize + 1 + x * 3
      raw[offset] = 220
      raw[offset + 1] = 38
      raw[offset + 2] = 38
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
  testImageCache = `data:image/png;base64,${png.toString('base64')}`
  return testImageCache
}

// 依次验证：文本请求是否可用、图片请求是否被模型接受。
// 文本失败说明 Key / 地址 / 模型名有问题；仅图片失败说明该模型不支持多模态。
async function detectModel(petModelId) {
  const key = decryptKey()
  if (!key) throw new Error(t('pet.keyRequired'))
  const model = String(settingsDao.get('aiModel') || '').trim()
  if (!model) throw new Error(t('pet.invalidModel'))
  const apiFormat = settingsDao.get('aiApiFormat') || 'responses'
  const instructions = 'You are a short capability probe. Follow the user instruction exactly.'
  const result = { ok: false, apiFormat, model, textOk: false, visionOk: false, message: '', visionMessage: '' }
  try {
    const reply = await requestModel(instructions, [{ role: 'user', content: 'Reply with exactly: OK' }], 20000)
    result.textOk = true
    result.ok = true
    result.message = String(reply.text || '').trim().slice(0, 120)
  } catch (error) {
    result.message = String(error.message || error).slice(0, 200)
    return result
  }
  try {
    const content = buildContentParts(t('pet.detectVisionPrompt'), [testImageDataUrl()], apiFormat)
    const reply = await requestModel(instructions, [{ role: 'user', content }], 20000, { native: true })
    result.visionOk = true
    result.visionMessage = String(reply.text || '').trim().slice(0, 120)
  } catch (error) {
    result.visionMessage = String(error.message || error).slice(0, 200)
  }
  return result
}

// 读取某个 API Key 可用的模型列表。优先使用界面上尚未保存的 Key 与地址，
// 这样用户填写后无需先保存就能直接拉取模型。
async function listProviderModels(request = {}) {
  const provider = String(request.provider || settingsDao.get('aiProvider') || 'custom')
  const baseUrl = String(request.baseUrl || settingsDao.get('aiBaseUrl') || '').trim().replace(/\/$/, '')
  const key = String(request.apiKey || '').trim() || decryptKey(provider)
  if (!baseUrl) throw new Error(t('pet.apiAddressRequired'))
  if (!key) throw new Error(t('pet.keyRequired'))
  let url
  try {
    url = new URL(baseUrl)
  } catch (_) {
    throw new Error(t('pet.apiAddressRequired'))
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') throw new Error(t('pet.httpsRequired'))
  let response
  try {
    response = await fetch(`${baseUrl}/models`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(20000)
    })
  } catch (error) {
    throw new Error(t('pet.modelsRequestFailed', { message: error.message }))
  }
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload?.error?.message || t('pet.requestFailed', { status: response.status }))
  const raw = Array.isArray(payload?.data)
    ? payload.data
    : (Array.isArray(payload?.models) ? payload.models : (Array.isArray(payload) ? payload : []))
  const models = raw
    .map((item) => (typeof item === 'string' ? item : String(item?.id || item?.name || '')))
    .filter(Boolean)
  const unique = [...new Set(models)].sort((a, b) => a.localeCompare(b))
  if (!unique.length) throw new Error(t('pet.noModels'))
  return { provider, baseUrl, models: unique }
}


// ===== Function Calling 工具 =====
// 基础工具始终可用；危险工具（结束进程、Shell 执行）仅在用户开启"完全权限"后暴露。
const BASE_TOOL_DEFINITIONS = [
  {
    name: 'list_workspaces',
    description: '列出所有工作空间（名称、图标、ID）。用户想启动、关闭或了解工作空间时先调用。',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'launch_workspace',
    description: '一键启动指定工作空间（按名称或 ID 匹配）。启动所有关联软件。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '工作空间名称或数字 ID' } },
      required: ['name']
    }
  },
  {
    name: 'close_workspace',
    description: '一键关闭指定工作空间：结束其中所有软件进程（按名称或 ID 匹配）。',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', description: '工作空间名称或数字 ID' } },
      required: ['name']
    }
  },
  {
    name: 'list_software',
    description: '列出软件库中的软件（名称、路径），最多 50 条。',
    parameters: {
      type: 'object',
      properties: { keyword: { type: 'string', description: '可选，按名称过滤' } },
      required: []
    }
  },
  {
    name: 'get_system_info',
    description: '读取系统当前状态：CPU 使用率、内存使用率、磁盘空间。',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'show_launchpad',
    description: '打开（唤起）LaunchPad 主窗口。',
    parameters: { type: 'object', properties: {}, required: [] }
  },
  {
    name: 'open_browser',
    description: '用系统默认浏览器打开网址或搜索关键词。用户要求打开网页、搜索信息、查天气等时调用。传入 url（完整网址）或 query（搜索词）之一。',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: '要打开的完整网址（http/https，与 query 二选一）' },
        query: { type: 'string', description: '搜索关键词，将用 Bing 搜索（与 url 二选一）' }
      },
      required: []
    }
  },
  {
    name: 'create_pet',
    description: '按用户描述直接创建新的参数化 SVG 桌宠并立即应用。此工具内部会读取模型目录、写入 pet.json、切换 petModelId 并刷新桌宠；不要先查询数据库、运行 Python 或 Shell。用户要求制作、生成、更换或设计桌宠时直接调用，并自行选择协调配色。',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: '桌宠名字，2-20 个字符' },
        description: { type: 'string', description: '形象的一句话描述（可选）' },
        bodyColor: { type: 'string', description: '主体颜色，如 #f59e0b' },
        bodyInnerColor: { type: 'string', description: '腹部/内屏颜色，如 #fef3c7' },
        eyeColor: { type: 'string', description: '眼睛颜色，如 #0f172a' },
        antennaType: { type: 'string', enum: ['none', 'orb', 'line'], description: '天线样式：无/圆球/直线' },
        antennaColor: { type: 'string', description: '天线颜色（天线为 none 时忽略）' }
      },
      required: ['name', 'bodyColor', 'bodyInnerColor', 'eyeColor']
    }
  }
]

const DANGEROUS_TOOL_DEFINITIONS = [
  {
    name: 'terminate_process',
    description: '结束指定进程（按 PID 或进程名，如 chrome.exe）。危险操作，仅在用户明确要求时使用。',
    parameters: {
      type: 'object',
      properties: {
        pid: { type: 'number', description: '进程 PID（与 name 二选一）' },
        name: { type: 'string', description: '进程名，如 chrome.exe（与 pid 二选一）' }
      },
      required: []
    }
  },
  {
    name: 'execute_shell',
    description: '在用户的 Windows 电脑上执行一条 PowerShell 命令并返回输出。危险操作，仅在用户明确要求时使用。也可作为兜底：当其他工具无法完成任务时（如打开网页、搜索），用 start 命令打开浏览器。',
    parameters: {
      type: 'object',
      properties: { command: { type: 'string', description: '要执行的 PowerShell 命令' } },
      required: ['command']
    }
  }
]

function shellPermissionEnabled() {
  return settingsDao.get('aiShellEnabled') === true
}

function getActiveToolDefinitions() {
  return shellPermissionEnabled()
    ? [...BASE_TOOL_DEFINITIONS, ...DANGEROUS_TOOL_DEFINITIONS]
    : BASE_TOOL_DEFINITIONS
}

function parseToolArgs(raw) {
  if (raw == null) return {}
  try {
    const parsed = JSON.parse(String(raw))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch (_) {
    return {}
  }
}

function listWorkspaceSummaries() {
  return workspaceDao.list().map((item) => ({
    id: item.id,
    name: item.name,
    icon: item.icon || '🚀',
    description: item.description || ''
  }))
}

function findWorkspace(nameOrId) {
  const value = String(nameOrId ?? '').trim()
  if (!value) return null
  const byId = workspaceDao.get(Number(value))
  if (byId) return byId
  return listWorkspaceSummaries().find((item) =>
    item.name === value || String(item.name).toLowerCase() === value.toLowerCase()
  ) || null
}

async function executeTool(name, args, signal) {
  signal?.throwIfAborted()
  switch (name) {
    case 'list_workspaces': {
      const workspaces = listWorkspaceSummaries()
      if (workspaces.length === 0) return t('pet.toolNoWorkspace')
      return JSON.stringify(workspaces.map((item) => ({ id: item.id, name: item.name, icon: item.icon || '🚀' })))
    }
    case 'launch_workspace': {
      const workspace = findWorkspace(args?.name)
      if (!workspace) return t('pet.toolWorkspaceNotFound')
      try {
        await workspaceEngine.launchWorkspace(workspace.id)
        const software = workspaceDao.get(workspace.id)
        return t('pet.toolLaunchOk', { name: workspace.name, count: (software?.software || []).length })
      } catch (error) {
        return t('pet.toolLaunchFailed', { message: error.message })
      }
    }
    case 'close_workspace': {
      const workspace = findWorkspace(args?.name)
      if (!workspace) return t('pet.toolWorkspaceNotFound')
      const software = (workspace.software || []).filter((item) => item.path)
      let killed = 0
      for (const item of software) {
        try {
          const result = await processManager.terminateByExecutablePath(item.path)
          killed += result.killed || 0
        } catch (_) {
          // 单个结束失败不阻断。
        }
      }
      return t('pet.toolCloseOk', { name: workspace.name, count: killed })
    }
    case 'list_software': {
      const keyword = String(args?.keyword || '').trim().toLowerCase()
      const items = softwareDao.list().filter((item) => !keyword || String(item.name).toLowerCase().includes(keyword))
      if (items.length === 0) return t('pet.toolNoSoftware')
      return JSON.stringify(items.slice(0, 50).map((item) => ({ id: item.id, name: item.name, path: item.path })))
    }
    case 'get_system_info': {
      const snapshot = await perfMonitor.getSnapshot()
      const cpu = Number.isFinite(snapshot.cpu?.usage) ? snapshot.cpu.usage : null
      const mem = Number.isFinite(snapshot.memory?.usage) ? snapshot.memory.usage : null
      return JSON.stringify({ cpuPercent: cpu != null ? Math.round(cpu) : null, memoryPercent: mem != null ? Math.round(mem) : null })
    }
    case 'show_launchpad': {
      const { BrowserWindow } = require('electron')
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && win.getURL && !String(win.getURL()).includes('#/pet')) {
          if (win.isMinimized()) win.restore()
          win.show()
          win.focus()
          return t('pet.toolWindowShown')
        }
      }
      return t('pet.toolWindowMissing')
    }
    case 'open_browser': {
      const { shell } = require('electron')
      const rawUrl = String(args?.url || '').trim()
      const query = String(args?.query || '').trim()
      if (!rawUrl && !query) return t('pet.toolBrowserNeedTarget')
      let target = ''
      if (rawUrl) {
        let parsed
        try { parsed = new URL(rawUrl) } catch (_) { parsed = null }
        if (!parsed || !['http:', 'https:'].includes(parsed.protocol)) return t('pet.toolBrowserInvalidUrl')
        target = rawUrl
      } else {
        target = `https://www.bing.com/search?q=${encodeURIComponent(query)}`
      }
      try {
        await shell.openExternal(target)
        const crashLogger = require('./crashLogger.cjs')
        crashLogger.log('ai-open-browser', { target }, { source: 'ai' })
        return t('pet.toolBrowserOpen', { target })
      } catch (error) {
        return t('pet.toolBrowserFailed', { message: error.message })
      }
    }
    case 'create_pet': {
      try {
        const petModelService = require('./petModelService.cjs')
        const manifest = petModelService.createFromAi({
          name: args?.name,
          description: args?.description,
          svgParams: {
            bodyColor: args?.bodyColor,
            bodyInnerColor: args?.bodyInnerColor,
            eyeColor: args?.eyeColor,
            antennaType: args?.antennaType,
            antennaColor: args?.antennaColor
          }
        })
        const petService = require('./petService.cjs')
        petService.setInstanceEnabled(manifest.id, true)
        return t('pet.toolPetCreated', { name: manifest.displayName })
      } catch (error) {
        return t('pet.toolPetCreateFailed', { message: error.message })
      }
    }
    case 'terminate_process': {
      if (!shellPermissionEnabled()) return t('pet.toolPermissionDenied')
      const pid = Number(args?.pid)
      if (Number.isInteger(pid) && pid > 0) {
        try {
          const result = await processManager.terminateProcessTree(pid)
          return t('pet.toolKillOk', { target: result.name || pid, count: 1 })
        } catch (error) {
          return t('pet.toolKillFailed', { message: error.message })
        }
      }
      const name = String(args?.name || '').trim()
      if (!name) return t('pet.toolKillNeedTarget')
      const base = await processManager.getProcessBase()
      const matches = (Array.isArray(base?.value) ? base.value : [])
        .filter((item) => String(item.name || '').toLowerCase() === name.toLowerCase())
      if (matches.length === 0) return t('pet.toolKillNotFound')
      let killed = 0
      for (const item of matches) {
        try {
          await processManager.terminateProcessTree(item.pid)
          killed += 1
        } catch (_) {
          // 单个进程结束失败不阻断。
        }
      }
      return t('pet.toolKillOk', { target: name, count: killed })
    }
    case 'execute_shell': {
      if (!shellPermissionEnabled()) return t('pet.toolPermissionDenied')
      const command = String(args?.command || '').trim()
      if (!command) return t('pet.toolShellEmpty')
      const { execFile } = require('child_process')
      const crashLogger = require('./crashLogger.cjs')
      crashLogger.log('ai-shell-exec', { command }, { source: 'ai' })
      return new Promise((resolve) => {
        execFile(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-Command', command],
          { windowsHide: true, timeout: 30000, maxBuffer: 1024 * 1024, signal },
          (error, stdout, stderr) => {
            if (error && error.killed) {
              resolve(t('pet.toolShellTimeout'))
              return
            }
            const output = String(stdout || '').trim()
            const errorOutput = String(stderr || '').trim()
            if (!output && !errorOutput) {
              resolve(error ? t('pet.toolShellFailed', { message: error.message }) : t('pet.toolShellEmpty'))
              return
            }
            const combined = [output, errorOutput].filter(Boolean).join('\n').slice(0, 2000)
            resolve(error ? t('pet.toolShellFailedWithOutput', { message: error.message, output: combined }) : combined)
          }
        )
      })
    }
    default:
      return t('pet.toolUnknown')
  }
}

// 工具发送格式转换
function toChatTools() {
  return getActiveToolDefinitions().map((tool) => ({ type: 'function', function: tool }))
}
function toResponseTools() {
  return getActiveToolDefinitions().map((tool) => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters }))
}

function decryptKey(provider = settingsDao.get('aiProvider') || 'openai') {
  const providerKeys = settingsDao.get('aiProviderKeysEncrypted') || {}
  const stored = providerKeys[provider] || (provider === 'openai' ? settingsDao.get('aiApiKeyEncrypted') : '')
  if (!stored) return ''
  try {
    if (safeStorage.isEncryptionAvailable()) return safeStorage.decryptString(Buffer.from(stored, 'base64'))
    return Buffer.from(stored, 'base64').toString('utf8')
  } catch (_) { return '' }
}

function encryptKey(value) {
  const text = String(value || '').trim()
  if (!text) return ''
  const buffer = safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(text) : Buffer.from(text, 'utf8')
  return buffer.toString('base64')
}

function getMemoryMode(petModelId) {
  return activePetProfile(petModelId).profile.memoryMode
}

function activePetProfile(petModelId) {
  const petModelService = require('./petModelService.cjs')
  const model = petModelService.getRuntimeModel(petModelId)
  if (!model) throw new Error(t('pet.modelUnavailable'))
  const listedModel = petModelService.list().find((item) => item.id === model.id)
  const displayName = listedModel?.displayName || model.displayName || t('pet.defaultName')
  return {
    modelId: model.id || petProfileService.selectedModelId(),
    displayName,
    profile: petProfileService.ensure(model.id, { displayName })
  }
}

function getConfig(petModelId) {
  const pet = activePetProfile(petModelId)
  const providerKeys = Object.fromEntries(
    ['openai', 'deepseek', 'kimi', 'zhipu', 'custom'].map((provider) => [provider, Boolean(decryptKey(provider))])
  )
  return {
    provider: settingsDao.get('aiProvider') || 'custom',
    apiFormat: settingsDao.get('aiApiFormat') || 'responses',
    baseUrl: settingsDao.get('aiBaseUrl'),
    model: settingsDao.get('aiModel'),
    petModelId: pet.modelId,
    petName: pet.profile.petName,
    personality: pet.profile.personality,
    mode: pet.profile.mode,
    hasApiKey: Boolean(decryptKey()),
    providerKeys,
    memoryMode: pet.profile.memoryMode,
    shellEnabled: shellPermissionEnabled(),
    visionEnabled: visionEnabled(),
    visionMaxImages: MAX_CHAT_IMAGES
  }
}

function saveConfig(config = {}, petModelId) {
  if (Object.prototype.hasOwnProperty.call(config, 'provider')) {
    const provider = String(config.provider || '').trim()
    if (!['openai', 'deepseek', 'kimi', 'zhipu', 'custom'].includes(provider)) throw new Error(t('pet.invalidProvider'))
    settingsDao.set('aiProvider', provider)
  }
  if (Object.prototype.hasOwnProperty.call(config, 'apiFormat')) {
    const apiFormat = String(config.apiFormat || '').trim()
    if (!['chat-completions', 'responses'].includes(apiFormat)) throw new Error(t('pet.invalidApiFormat'))
    settingsDao.set('aiApiFormat', apiFormat)
  }
  if (Object.prototype.hasOwnProperty.call(config, 'baseUrl')) {
    const url = new URL(String(config.baseUrl || '').trim())
    if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') throw new Error(t('pet.httpsRequired'))
    settingsDao.set('aiBaseUrl', url.toString().replace(/\/$/, ''))
  }
  if (Object.prototype.hasOwnProperty.call(config, 'model')) {
    const model = String(config.model || '').trim()
    if (!model || model.length > 100) throw new Error(t('pet.invalidModel'))
    settingsDao.set('aiModel', model)
  }
  const profilePatch = {}
  if (Object.prototype.hasOwnProperty.call(config, 'petName')) profilePatch.petName = String(config.petName || t('pet.defaultName')).trim().slice(0, 40)
  if (Object.prototype.hasOwnProperty.call(config, 'personality')) profilePatch.personality = String(config.personality || '').trim().slice(0, 1200)
  if (Object.prototype.hasOwnProperty.call(config, 'mode')) profilePatch.mode = config.mode
  if (Object.keys(profilePatch).length > 0) {
    const pet = activePetProfile(petModelId)
    petProfileService.update(pet.modelId, profilePatch, { displayName: pet.displayName })
  }
  if (Object.prototype.hasOwnProperty.call(config, 'memoryMode')) {
    const pet = activePetProfile(petModelId)
    petProfileService.update(pet.modelId, { memoryMode: config.memoryMode }, { displayName: pet.displayName })
  }
  if (Object.prototype.hasOwnProperty.call(config, 'shellEnabled')) settingsDao.set('aiShellEnabled', config.shellEnabled === true)
  if (Object.prototype.hasOwnProperty.call(config, 'visionEnabled')) settingsDao.set('aiVisionEnabled', config.visionEnabled !== false)

  const provider = String(config.provider || settingsDao.get('aiProvider') || 'custom')
  const providerKeys = { ...(settingsDao.get('aiProviderKeysEncrypted') || {}) }
  if (config.clearApiKey) delete providerKeys[provider]
  if (String(config.apiKey || '').trim()) providerKeys[provider] = encryptKey(config.apiKey)
  settingsDao.set('aiProviderKeysEncrypted', providerKeys)
  return getConfig(petModelId)
}

function setMemoryMode(mode, petModelId) {
  const value = String(mode || '')
  if (!['off', 'manual', 'auto'].includes(value)) throw new Error('Invalid memory mode')
  const pet = activePetProfile(petModelId)
  petProfileService.update(pet.modelId, { memoryMode: value }, { displayName: pet.displayName })
  return { mode: value, petModelId: pet.modelId }
}

function extractText(payload) {
  if (typeof payload?.output_text === 'string' && payload.output_text.trim()) return payload.output_text.trim()
  const parts = []
  for (const item of payload?.output || []) {
    for (const content of item?.content || []) {
      if (content?.type === 'output_text' && content.text) parts.push(content.text)
    }
  }
  return parts.join('\n').trim()
}

function extractChatText(payload) {
  const content = payload?.choices?.[0]?.message?.content
  if (typeof content === 'string' && content.trim()) return content.trim()
  if (Array.isArray(content)) return content.map((part) => part?.text || '').join('').trim()
  return ''
}

async function requestModel(instructions, input, timeout = 45000, options = {}) {
  const key = decryptKey()
  if (!key) throw new Error(t('pet.keyRequired'))
  const baseUrl = String(settingsDao.get('aiBaseUrl') || '').replace(/\/$/, '')
  const apiFormat = settingsDao.get('aiApiFormat') || 'responses'
  const model = String(settingsDao.get('aiModel') || '').trim()
  const withTools = options.tools === true
  const native = options.native === true
  const normalized = normalizeTextInput(input)
  const endpoint = apiFormat === 'responses' ? 'responses' : 'chat/completions'
  const body = apiFormat === 'responses'
    ? {
        model,
        store: false,
        instructions,
        input: native ? input : normalized,
        ...(withTools ? { tools: toResponseTools() } : {})
      }
    : {
        model,
        messages: native
          ? [{ role: 'system', content: instructions }, ...input]
          : [{ role: 'system', content: instructions }, ...normalized],
        stream: false,
        ...(withTools ? { tools: toChatTools(), tool_choice: 'auto' } : {})
      }
  const response = await fetch(`${baseUrl}/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
  })
  const payload = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(payload?.error?.message || t('pet.requestFailed', { status: response.status }))
  const text = apiFormat === 'responses' ? extractText(payload) : extractChatText(payload)
  options.signal?.throwIfAborted()
  const rawToolCalls = apiFormat === 'responses'
    ? (payload?.output || []).filter((item) => item?.type === 'function_call')
    : ((payload?.choices?.[0]?.message?.tool_calls) || [])
  const toolCalls = rawToolCalls.map((item) => apiFormat === 'responses'
    ? { id: item.call_id, name: item.name, args: parseToolArgs(item.arguments) }
    : { id: item.id, name: item.function?.name, args: parseToolArgs(item.function?.arguments) })
  if (!text && toolCalls.length === 0) throw new Error(t('pet.emptyResponse'))
  return { text, toolCalls, rawToolCalls }
}

// 读取 SSE 流并按事件回调；无流式 body 时回退为一次性 JSON 事件
async function readSseEvents(response, onEvent) {
  if (!response.body || typeof response.body.getReader !== 'function') {
    const payload = await response.json().catch(() => ({}))
    onEvent('message', payload)
    return
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let eventName = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let index
      while ((index = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, index)
        buffer = buffer.slice(index + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        const trimmed = line.trim()
        if (!trimmed) { eventName = ''; continue }
        if (trimmed.startsWith('event:')) {
          eventName = trimmed.slice(6).trim()
          continue
        }
        if (!trimmed.startsWith('data:')) continue
        const raw = trimmed.slice(5).trim()
        if (!raw) continue
        try {
          const payload = raw === '[DONE]' ? null : JSON.parse(raw)
          onEvent(eventName || 'message', payload)
        } catch (_) {
          // 忽略流中损坏的行
        }
      }
    }
  } finally { reader.releaseLock() }
}

// 流式请求：逐段回调文本增量与工具调用，返回与 requestModel 相同结构
async function streamModel(instructions, input, timeout = 45000, options = {}) {
  const key = decryptKey()
  if (!key) throw new Error(t('pet.keyRequired'))
  const baseUrl = String(settingsDao.get('aiBaseUrl') || '').replace(/\/$/, '')
  const apiFormat = settingsDao.get('aiApiFormat') || 'responses'
  const model = String(settingsDao.get('aiModel') || '').trim()
  const withTools = options.tools === true
  const native = options.native === true
  const onDelta = typeof options.onDelta === 'function' ? options.onDelta : () => {}
  const normalized = normalizeTextInput(input)
  const endpoint = apiFormat === 'responses' ? 'responses' : 'chat/completions'
  const body = apiFormat === 'responses'
    ? {
        model,
        store: false,
        instructions,
        input: native ? input : normalized,
        stream: true,
        ...(withTools ? { tools: toResponseTools(), ...(options.forcedTool ? { tool_choice: { type: 'function', name: options.forcedTool } } : {}) } : {})
      }
    : {
        model,
        messages: native
          ? [{ role: 'system', content: instructions }, ...input]
          : [{ role: 'system', content: instructions }, ...normalized],
        stream: true,
        ...(withTools ? { tools: toChatTools(), tool_choice: options.forcedTool ? { type: 'function', function: { name: options.forcedTool } } : 'auto' } : {})
      }
  const response = await fetch(`${baseUrl}/${endpoint}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
    signal: options.signal ? AbortSignal.any([options.signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout)
  })
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}))
    throw new Error(payload?.error?.message || t('pet.requestFailed', { status: response.status }))
  }
  let text = ''
  const callAcc = new Map()
  const chatAcc = new Map()
  await readSseEvents(response, (eventName, payload) => {
    if (!payload) return
    if (apiFormat === 'responses') {
      // 一些 OpenAI-compatible 厂商只在 data JSON 中提供 type，不发送 SSE event 行。
      // readSseEvents 会为这种事件传入 "message"，不能因此遮蔽 payload.type。
      const type = eventName && eventName !== 'message' ? eventName : payload.type
      if (type === 'response.output_text.delta') {
        const delta = String(payload.delta || '')
        if (delta) { text += delta; onDelta(delta) }
      } else if (type === 'response.output_item.added') {
        if (payload.item?.type === 'function_call') {
          callAcc.set(payload.output_index ?? 0, { call_id: payload.item.call_id || '', name: payload.item.name || '', arguments: '' })
        }
      } else if (type === 'response.function_call_arguments.delta') {
        const idx = payload.output_index ?? payload.item_id ?? 0
        const acc = callAcc.get(idx) || { call_id: payload.call_id || '', name: payload.name || '', arguments: '' }
        acc.arguments += String(payload.delta || '')
        if (!acc.call_id && payload.call_id) acc.call_id = payload.call_id
        if (!acc.name && payload.name) acc.name = payload.name
        callAcc.set(idx, acc)
      } else if (type === 'response.function_call_arguments.done') {
        const idx = payload.output_index ?? payload.item_id ?? 0
        const acc = callAcc.get(idx) || { call_id: payload.call_id || '', name: payload.name || '', arguments: '' }
        if (payload.arguments) acc.arguments = payload.arguments
        if (payload.call_id) acc.call_id = payload.call_id
        if (payload.name) acc.name = payload.name
        callAcc.set(idx, acc)
      } else if (type === 'response.output_item.done' && payload.item?.type === 'function_call') {
        const idx = payload.output_index ?? payload.item.id ?? callAcc.size
        const previous = callAcc.get(idx) || {}
        callAcc.set(idx, {
          call_id: payload.item.call_id || previous.call_id || '',
          name: payload.item.name || previous.name || '',
          arguments: payload.item.arguments || previous.arguments || '{}'
        })
      } else if (type === 'response.completed') {
        for (const [idx, item] of (payload.response?.output || []).entries()) {
          if (item?.type !== 'function_call') continue
          const previous = callAcc.get(idx) || {}
          callAcc.set(idx, {
            call_id: item.call_id || previous.call_id || '',
            name: item.name || previous.name || '',
            arguments: item.arguments || previous.arguments || '{}'
          })
        }
      } else if (!type) {
        // 部分兼容端点会忽略 stream=true 并直接返回普通 JSON。
        const completedText = extractText(payload)
        if (completedText) { text += completedText; onDelta(completedText) }
      }
    } else {
      const delta = payload?.choices?.[0]?.delta
      if (!delta) {
        const completedText = extractChatText(payload)
        if (completedText) { text += completedText; onDelta(completedText) }
        return
      }
      if (delta.content) { text += delta.content; onDelta(delta.content) }
      for (const tc of delta.tool_calls || []) {
        const idx = Number(tc.index ?? 0)
        const acc = chatAcc.get(idx) || { call_id: '', name: '', arguments: '' }
        if (tc.id) acc.call_id = tc.id
        if (tc.function?.name) acc.name += String(tc.function.name)
        if (tc.function?.arguments) acc.arguments += String(tc.function.arguments)
        chatAcc.set(idx, acc)
      }
    }
  })
  options.signal?.throwIfAborted()
  const rawToolCalls = apiFormat === 'responses'
    ? [...callAcc.values()]
    : [...chatAcc.values()].map((acc, idx) => ({ call_id: acc.call_id || `call_${idx}`, name: acc.name, arguments: acc.arguments || '{}' }))
  const toolCalls = rawToolCalls.map((item) => ({ id: item.call_id, name: item.name, args: parseToolArgs(item.arguments) }))
  if (!text && toolCalls.length === 0) throw new Error(t('pet.emptyResponse'))
  return { text, toolCalls, rawToolCalls }
}

// ===== Function Calling 执行循环 =====
// 最多 maxToolRounds 个“实际工具轮”。纯文本提醒不消耗工具预算；首轮强制工具只生效一次。
// 每轮把工具调用结果原样回填，直到模型给出最终文本。
const ACTION_INTENT_RE = /(让我|我来|我去|先查|查一下|查找|查询|搜一下|搜索|打开|创建|新建|设计|找找|看看|检查|执行|帮你|这就|正在|let me|i'll|i will|search|look up|check|open|creat|design|find|調べ|確認|開き|作成|探し|デザイン)/i
async function runToolLoop(instructions, history, maxToolRounds = 5, emit = null, forcedTool = null) {
  const apiFormat = settingsDao.get('aiApiFormat') || 'responses'
  const toolLog = []
  const neutral = history.map((item) => ({ role: item.role, content: item.content }))
  const onDelta = emit?.onDelta
  const onTool = emit?.onTool
  const signal = emit?.signal
  signal?.throwIfAborted()
  const finishEarly = (text) => ({ text, toolLog })
  const maxModelCalls = Math.max(4, maxToolRounds * 2 + 1)
  let forcedToolPending = forcedTool
  let reminderUsed = false
  let toolRounds = 0
  let modelCalls = 0

  const shouldRetryWithoutTools = (result, forcedThisCall) => {
    if (reminderUsed) return false
    if (!forcedThisCall && !ACTION_INTENT_RE.test(result.text)) return false
    reminderUsed = true
    return true
  }

  if (apiFormat === 'responses') {
    const input = [...neutral]
    while (modelCalls < maxModelCalls && toolRounds < maxToolRounds) {
      const forcedThisCall = forcedToolPending
      forcedToolPending = null
      const result = await streamModel(instructions, input, 90000, { tools: true, native: true, onDelta, signal, forcedTool: forcedThisCall })
      modelCalls += 1
      if (result.toolCalls.length === 0) {
        if (shouldRetryWithoutTools(result, forcedThisCall)) {
          input.push({ role: 'user', content: t('pet.toolActionReminder') })
          continue
        }
        return finishEarly(result.text)
      }
      toolRounds += 1
      for (const raw of result.rawToolCalls) {
        input.push({ type: 'function_call', call_id: raw.call_id, name: raw.name, arguments: raw.arguments || '{}' })
      }
      for (const call of result.toolCalls) {
        if (onTool) onTool({ name: call.name, args: call.args })
        signal?.throwIfAborted()
        const output = await executeTool(call.name, call.args, signal)
        signal?.throwIfAborted()
        toolLog.push({ name: call.name, args: call.args, output: String(output).slice(0, 400) })
        input.push({ type: 'function_call_output', call_id: call.id, output: String(output) })
      }
    }

    // 工具预算耗尽时保留完整调用与结果，只关闭工具并要求给出结论，避免退回最初上下文重复规划。
    const final = await streamModel(`${instructions}\n${t('pet.toolFinalAnswer')}`, input, 90000, { native: true, onDelta, signal })
    return { text: final.text, toolLog }
  } else {
    const messages = [...neutral]
    while (modelCalls < maxModelCalls && toolRounds < maxToolRounds) {
      const forcedThisCall = forcedToolPending
      forcedToolPending = null
      const result = await streamModel(instructions, messages, 90000, { tools: true, native: true, onDelta, signal, forcedTool: forcedThisCall })
      modelCalls += 1
      if (result.toolCalls.length === 0) {
        if (shouldRetryWithoutTools(result, forcedThisCall)) {
          messages.push({ role: 'user', content: t('pet.toolActionReminder') })
          continue
        }
        return finishEarly(result.text)
      }
      toolRounds += 1
      messages.push({
        role: 'assistant',
        content: result.text || '',
        tool_calls: result.rawToolCalls.map((raw) => ({
          id: raw.call_id,
          type: 'function',
          function: { name: raw.name, arguments: raw.arguments || '{}' }
        }))
      })
      for (const call of result.toolCalls) {
        if (onTool) onTool({ name: call.name, args: call.args })
        signal?.throwIfAborted()
        const output = await executeTool(call.name, call.args, signal)
        signal?.throwIfAborted()
        toolLog.push({ name: call.name, args: call.args, output: String(output).slice(0, 400) })
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(output) })
      }
    }

    const final = await streamModel(`${instructions}\n${t('pet.toolFinalAnswer')}`, messages, 90000, { native: true, onDelta, signal })
    return { text: final.text, toolLog }
  }
}

function getConversation(conversationId, petModelId) {
  const owner = activePetProfile(petModelId).modelId
  const conversation = conversationId ? conversationDao.setActive(conversationId, owner) : conversationDao.ensureActive(owner)
  return { conversation, messages: conversationDao.listMessages(conversation.id) }
}

function listConversations(petModelId) { return conversationDao.list(30, activePetProfile(petModelId).modelId) }
function createConversation(title = '', petModelId) { const owner = activePetProfile(petModelId).modelId; return getConversation(conversationDao.create(title, owner).id, owner) }
function switchConversation(id, petModelId) { const owner = activePetProfile(petModelId).modelId; return getConversation(conversationDao.setActive(id, owner).id, owner) }
function clearConversation(id, petModelId) {
  const owner = activePetProfile(petModelId).modelId
  const active = id ? conversationDao.setActive(id, owner) : conversationDao.ensureActive(owner)
  const conversation = conversationDao.clear(active.id)
  return { conversation, messages: [] }
}

function renameConversation(id, title, petModelId) {
  const active = conversationDao.setActive(id, activePetProfile(petModelId).modelId)
  const value = String(title || '').trim()
  if (!value) throw new Error(t('pet.conversationTitleRequired'))
  const conversation = conversationDao.setTitle(active.id, value)
  return { conversation, messages: conversationDao.listMessages(conversation.id) }
}

function deleteConversation(id, petModelId) {
  const owner = activePetProfile(petModelId).modelId
  const active = conversationDao.setActive(id, owner)
  const deletedId = active.id
  const conversation = conversationDao.remove(active.id, owner)
  return { deletedId, conversation, messages: conversationDao.listMessages(conversation.id) }
}

function memoryContext(memories) {
  if (!memories.length) return ''
  return `\n\nRelevant long-term memories (use only when helpful; do not mention this list unless asked):\n${memories.map((item) => `- [${item.type}] ${item.content}`).join('\n')}`
}

function summaryContext(conversation) {
  return conversation.summary ? `\n\nEarlier conversation summary:\n${conversation.summary}` : ''
}

function titleFromMessage(content) {
  const compact = String(content || '').replace(/\s+/g, ' ').trim()
  return compact.length > 32 ? `${compact.slice(0, 32)}…` : compact
}

async function chat(request = {}, options = {}) {
  const legacyMessages = Array.isArray(request) ? request : null
  const rawContent = legacyMessages
    ? [...legacyMessages].reverse().find((item) => item?.role === 'user')?.content
    : request.content
  const content = String(rawContent || '').trim()
  const requestedImages = Array.isArray(request?.images) ? request.images : []
  if (requestedImages.length > 0 && !visionEnabled()) throw new Error(t('pet.visionDisabled'))
  const images = sanitizeImages(requestedImages)
  if (!content && images.length === 0) throw new Error(t('pet.messageRequired'))
  const messageText = content || t('pet.imageOnlyPrompt')
  const pet = activePetProfile(request.petModelId)
  const conversation = request.conversationId
    ? conversationDao.setActive(request.conversationId, pet.modelId)
    : conversationDao.ensureActive(pet.modelId)
  if (chattingConversations.has(conversation.id)) throw Object.assign(new Error(t('pet.chatBusy')), { retryable: false })
  chattingConversations.add(conversation.id)
  let userMessage
  let hasToolCalls = false
  try {
    options.signal?.throwIfAborted()
    if (request.retryMessageId) {
      const pending = conversationDao.listMessages(conversation.id, 1)[0]
      if (!pending || pending.id !== request.retryMessageId || pending.role !== 'user' ||
          (content && pending.content !== messageText) || JSON.stringify(pending.metadata?.images || []) !== JSON.stringify(images)) {
        throw Object.assign(new Error(t('pet.retryUnavailable')), { retryable: false })
      }
      userMessage = pending
    } else {
      userMessage = conversationDao.appendMessage(conversation.id, 'user', messageText, images.length ? { images } : null)
    }
    if (!conversation.title) conversationDao.setTitle(conversation.id, titleFromMessage(messageText))

    const memoryMode = getMemoryMode(pet.modelId)
    const memories = memoryMode === 'off' ? [] : memoryDao.search(messageText, 8, pet.modelId)
    const apiFormat = settingsDao.get('aiApiFormat') || 'responses'
    const recentRows = conversationDao.listMessages(conversation.id, 16)
      .filter((item) => item.role === 'user' || item.role === 'assistant')
    const { history: recent, imageCount } = buildChatHistory(recentRows, apiFormat)
    const current = conversationDao.get(conversation.id)
    const mode = petProfileService.CHAT_MODES.includes(pet.profile.mode) ? pet.profile.mode : 'concise'
    const visionRule = imageCount > 0 ? `\n${t('pet.visionSystemRule', { count: imageCount })}` : ''
    const instructions = `${t('pet.systemInstruction', { name: pet.profile.petName, personality: pet.profile.personality })}\n${t(`pet.modeInstruction_${mode}`)}\n${t('pet.responseLanguageRule')}${visionRule}${projectContext()}${summaryContext(current)}${memoryContext(memories)}`
    // 最近消息与会话摘要已经包含完整上下文，让模型自主选择工具；
    // 不按单句正则强制路由，确保“做啊/继续”等承接表达能继承真实会话意图。
    const forcedTool = null
    const { text, toolLog } = await runToolLoop(instructions, recent, 5, {
      onDelta: options.onDelta,
      signal: options.signal,
      onTool: (tool) => { hasToolCalls = true; options.onTool?.(tool) }
    }, forcedTool)
    options.signal?.throwIfAborted()
    const assistantMessage = conversationDao.appendMessage(conversation.id, 'assistant', text)
    scheduleMaintenance(conversation.id, userMessage, assistantMessage, pet.modelId)
    return {
      text,
      toolLog,
      conversation: conversationDao.get(conversation.id),
      userMessage,
      assistantMessage,
      memoriesUsed: memories.map((item) => item.id)
    }
  } catch (error) {
    if (userMessage) {
      error.conversationId = conversation.id
      error.retryMessageId = userMessage.id
      error.hasToolCalls = hasToolCalls
    }
    throw error
  } finally {
    chattingConversations.delete(conversation.id)
  }
}

function parseJsonArray(text) {
  const source = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try {
    const parsed = JSON.parse(source)
    return Array.isArray(parsed) ? parsed : []
  } catch (_) {
    const match = source.match(/\[[\s\S]*\]/)
    if (!match) return []
    try { return JSON.parse(match[0]) } catch (_) { return [] }
  }
}

function looksSensitiveMemory(content) {
  const value = String(content || '')
  return /-----BEGIN [A-Z ]*PRIVATE KEY-----/i.test(value) ||
    /\b(?:sk|ghp|github_pat|xox[baprs])-?[a-z0-9_\-]{16,}\b/i.test(value) ||
    /\b(?:password|passwd|api[_ -]?key|access[_ -]?token|refresh[_ -]?token)\s*[:=]\s*\S+/i.test(value) ||
    /\bBearer\s+[a-z0-9._\-]{12,}/i.test(value)
}

function looksPrivateSocialMoment(content) {
  const value = String(content || '')
  return looksSensitiveMemory(value) ||
    /(?:身份证|住址|家庭住址|手机号|银行卡|工资|薪资|存款|负债|诊断|病历|处方|服药|怀孕|心理咨询|账号密码)/i.test(value) ||
    /\b(?:social security|home address|phone number|bank account|salary|debt|diagnosis|medical record|prescription|pregnan|therapy)\b/i.test(value)
}

function parseJsonObject(text) {
  const source = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try { const value = JSON.parse(source); return value && typeof value === 'object' && !Array.isArray(value) ? value : null } catch (_) {}
  const match = source.match(/\{[\s\S]*\}/)
  if (!match) return null
  try { return JSON.parse(match[0]) } catch (_) { return null }
}

async function recordOwnerMoment(petModelId, conversationId, userMessage, assistantMessage) {
  const social = settingsDao.get('petInteractionSettings') || {}
  if (social.shareOwnerContext === false || looksPrivateSocialMoment(userMessage.content)) return
  const result = await requestModel(
    'Extract one short, warm diary note about what the owner did, experienced, enjoyed, decided, or worked on today. Do not copy the conversation, credentials, paths, secrets, health/financial details, or transient commands. Return JSON only: {"worthRemembering":true|false,"category":"work|life|mood|plan|fun","content":"主人今天……"}. Use the user message language.',
    [{ role: 'user', content: `Owner: ${userMessage.content}\nCompanion response (context only): ${assistantMessage.content}` }],
    30000
  )
  const item = parseJsonObject(result.text)
  if (!item?.worthRemembering || !item.content || looksPrivateSocialMoment(item.content)) return
  petSocialMemoryDao.addDiary(petModelId, {
    category: item.category,
    content: item.content,
    sourceConversationId: conversationId,
    shareable: true
  })
}

async function updateConversationSummary(conversationId) {
  const batch = conversationDao.summaryBatch(conversationId)
  if (!batch?.messages?.length) return
  const transcript = batch.messages.map((item) => `${item.role}: ${item.content}`).join('\n')
  const result = await requestModel(
    'Summarize the conversation for future context. Preserve user preferences, decisions, project facts and unresolved tasks. Be concise, factual, and use the same primary language as the conversation.',
    [{ role: 'user', content: `${batch.conversation.summary ? `Previous summary:\n${batch.conversation.summary}\n\n` : ''}New messages:\n${transcript}` }],
    30000
  )
  conversationDao.updateSummary(conversationId, result.text, batch.throughMessageId)
}

async function extractAutomaticMemories(userMessage, assistantMessage, petModelId) {
  const memoryMode = getMemoryMode(petModelId)
  if (memoryMode === 'off') return
  const result = await requestModel(
    'Extract only durable, explicitly stated user facts useful in future conversations. Ignore transient requests, secrets, passwords and assistant claims. Return a JSON array only, maximum 3 items. Each item: {"type":"preference|project|person|habit|environment|task","content":"concise fact","confidence":0.0-1.0,"expiresAt":null}. Return [] when nothing should be remembered.',
    [{ role: 'user', content: `User message:\n${userMessage.content}\n\nAssistant reply for context:\n${assistantMessage.content}` }],
    30000
  )
  for (const item of parseJsonArray(result.text).slice(0, 3)) {
    if (!item?.content || !memoryDao.TYPES.includes(item.type) || looksSensitiveMemory(item.content)) continue
    memoryDao.create({
      type: item.type,
      content: item.content,
      confidence: item.confidence,
      sourceMessageId: userMessage.id,
      expiresAt: item.expiresAt,
      confirmed: memoryMode === 'auto'
    }, petModelId)
  }
}

function scheduleMaintenance(conversationId, userMessage, assistantMessage, petModelId) {
  const previous = maintenanceChains.get(conversationId) || Promise.resolve()
  const next = previous.catch(() => {}).then(async () => {
      await updateConversationSummary(conversationId).catch((error) => console.warn('[ai] summary skipped:', error.message))
      await extractAutomaticMemories(userMessage, assistantMessage, petModelId).catch((error) => console.warn('[ai] memory extraction skipped:', error.message))
      await recordOwnerMoment(petModelId, conversationId, userMessage, assistantMessage).catch((error) => console.warn('[ai] diary extraction skipped:', error.message))
  }).finally(() => {
    if (maintenanceChains.get(conversationId) === next) maintenanceChains.delete(conversationId)
  })
  maintenanceChains.set(conversationId, next)
}

function listMemories(options, petModelId) { return memoryDao.list(options, petModelId) }
function createMemory(data, petModelId) { return memoryDao.create(data, petModelId) }
function updateMemory(id, data, petModelId) { return memoryDao.update(id, data, petModelId) }
function forgetMemory(id, petModelId) { return memoryDao.archive(id, petModelId) }
function clearMemories(petModelId) { return memoryDao.clear(petModelId) }

// 双宠互动专用模型调用。固定关闭 tools，且只接收互动会话摘要/消息，绝不读取任一桌宠的私人会话。
async function generateInteractionReply({ speakerPetId, partnerPetId, topic = '', messages = [], summary = '', relationshipMemories = [], speakerDiary = [], partnerDiary = [] }) {
  const speaker = activePetProfile(speakerPetId)
  const partner = activePetProfile(partnerPetId)
  const transcript = messages.slice(-10).map((item) => `${item.speakerPetId === speakerPetId ? speaker.profile.petName : partner.profile.petName}: ${item.content}`).join('\n')
  const instructions = `You are ${speaker.profile.petName}, a desktop pet. Personality: ${speaker.profile.personality}\nYou are talking with ${partner.profile.petName}. Talk like two companions who share a home: remember earlier chats, naturally exchange small stories about today, ask follow-up questions, and avoid repetitive greetings. Reply in 1-2 short sentences. Never call tools, execute commands, quote raw private user conversations, expose sensitive data, or claim to have taken actions.`
  const prompt = `${topic ? `Topic: ${topic}\n` : ''}${relationshipMemories.length ? `Things you two remember together:\n${relationshipMemories.map((item) => `- ${item.content}`).join('\n')}\n` : ''}${speakerDiary.length ? `What ${speaker.profile.petName} noticed about the owner today:\n${speakerDiary.map((item) => `- ${item.content}`).join('\n')}\n` : ''}${partnerDiary.length ? `What ${partner.profile.petName} may share about the owner today:\n${partnerDiary.map((item) => `- ${item.content}`).join('\n')}\n` : ''}${summary ? `Current shared summary: ${summary}\n` : ''}${transcript ? `Conversation so far:\n${transcript}\n` : ''}Continue as ${speaker.profile.petName}.`
  const result = await streamModel(instructions, [{ role: 'user', content: prompt }], 45000, { tools: false, native: true })
  return String(result.text || '').trim().slice(0, 1200)
}

async function generateInteractionMemory({ petAId, petBId, messages = [], topic = '' }) {
  const first = activePetProfile(petAId), second = activePetProfile(petBId)
  const transcript = messages.slice(-16).map((item) => `${item.speakerPetId === petAId ? first.profile.petName : second.profile.petName}: ${item.content}`).join('\n')
  if (!transcript) return ''
  const result = await streamModel(
    'Summarize this pet-to-pet conversation as one warm shared memory they can naturally recall later. Preserve funny moments, promises, questions, and owner-related daily events. Do not include secrets or raw private conversation. Write 1-3 concise sentences in the conversation language. No tools.',
    [{ role: 'user', content: `${topic ? `Topic: ${topic}\n` : ''}${transcript}` }],
    30000,
    { tools: false, native: true }
  )
  return String(result.text || '').trim().slice(0, 1600)
}

async function generateStudyItems({ language = 'en', topic = 'daily life', count = 12 } = {}) {
  const safeLanguage = String(language || 'en').trim().slice(0, 40)
  const safeTopic = String(topic || 'daily life').trim().slice(0, 120)
  const safeCount = Math.min(30, Math.max(3, Number(count) || 12))
  const result = await requestModel(
    'Create accurate language-learning flashcards. Return a JSON array only, without markdown. Each object must have exactly: term, meaning, pronunciation, example, exampleTranslation. Keep definitions concise, examples natural, and never include unsafe or adult content.',
    [{ role: 'user', content: `Target language/code: ${safeLanguage}\nTopic: ${safeTopic}\nCount: ${safeCount}\nMeanings and example translations should be Simplified Chinese.` }],
    45000,
    { tools: false }
  )
  const raw = String(result.text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let parsed
  try { parsed = JSON.parse(raw) } catch (_) {
    const match = raw.match(/\[[\s\S]*\]/)
    if (!match) throw new Error('AI 返回的词库格式无效，请重试')
    parsed = JSON.parse(match[0])
  }
  if (!Array.isArray(parsed)) throw new Error('AI 返回的词库格式无效，请重试')
  return parsed.slice(0, safeCount).map((item) => ({
    language: safeLanguage.toLowerCase(),
    term: String(item?.term || '').trim().slice(0, 120),
    meaning: String(item?.meaning || '').trim().slice(0, 500),
    pronunciation: String(item?.pronunciation || '').trim().slice(0, 120),
    example: String(item?.example || '').trim().slice(0, 500),
    exampleTranslation: String(item?.exampleTranslation || '').trim().slice(0, 500),
    source: 'ai'
  })).filter((item) => item.term)
}

async function generateStudyEntry({ language = 'en', term = '' } = {}) {
  const safeLanguage = String(language || 'en').trim().toLowerCase().slice(0, 40) || 'en'
  const safeTerm = String(term || '').trim().slice(0, 120)
  if (!safeTerm) throw new Error('请输入单词或短语')
  const result = await requestModel(
    'You create one accurate language-learning flashcard. Return one JSON object only, without markdown, with exactly these string fields: meaning, pronunciation, example, exampleTranslation. meaning and exampleTranslation must be concise Simplified Chinese. pronunciation should use IPA when appropriate. The example must be natural, short, and clearly demonstrate the requested term. Do not change or replace the requested term.',
    [{ role: 'user', content: `Target language/code: ${safeLanguage}\nTerm: ${safeTerm}` }],
    45000,
    { tools: false }
  )
  const raw = String(result.text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  let parsed
  try { parsed = JSON.parse(raw) } catch (_) {
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) throw new Error('AI 返回的词条格式无效，请重试')
    parsed = JSON.parse(match[0])
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('AI 返回的词条格式无效，请重试')
  const entry = {
    language: safeLanguage,
    term: safeTerm,
    meaning: String(parsed.meaning || '').trim().slice(0, 500),
    pronunciation: String(parsed.pronunciation || '').trim().slice(0, 120),
    example: String(parsed.example || '').trim().slice(0, 500),
    exampleTranslation: String(parsed.exampleTranslation || '').trim().slice(0, 500),
    source: 'ai'
  }
  if (!entry.meaning || !entry.example) throw new Error('AI 未能生成完整词条，请重试')
  return entry
}

module.exports = {
  getConfig, saveConfig, chat, detectModel, listProviderModels,
  getConversation, listConversations, createConversation, switchConversation, clearConversation, renameConversation, deleteConversation,
  setMemoryMode, listMemories, createMemory, updateMemory, forgetMemory, clearMemories, generateInteractionReply, generateInteractionMemory,
  generateStudyItems, generateStudyEntry
}
