const { getDb } = require('./database.cjs')

const DEFAULTS = {
  closeToTray: true,
  openAtLogin: false,
  startMinimized: true,
  killBeforeLaunch: false,
  language: 'zh-CN',
  updateNotify: true,
  updateMode: 'background',
  skippedVersion: '',
  petEnabled: true,
  petVisibilityShortcut: 'CommandOrControl+Alt+P',
  globalCustomShortcuts: null,
  petPosition: null,
  petModelId: 'builtin-launchbot',
  petModelsDirectory: '',
  petScale: 0.9,
  petOpacity: 1,
  petRoaming: true,
  petRoamRange: 0.7,
  petRoamActivity: 1,
  petAlwaysOnTop: true,
  petProfilesInitialized: false,
  petProfiles: {},
  petInstancesInitialized: false,
  petInstanceIds: [],
  petInteractionSettings: {
    autoEnabled: false,
    interactionMemoryEnabled: true,
    shareOwnerContext: true,
    idleMinutes: 10,
    cooldownMinutes: 30,
    maxTurns: 4,
    participantIds: [],
    doNotDisturbStart: '23:00',
    doNotDisturbEnd: '08:00'
  },
  petInteractionLastAt: 0,
  petStudySettings: {},
  aiActiveConversationIds: {},
  aiBaseUrl: 'https://api.openai.com/v1',
  aiProvider: 'openai',
  aiApiFormat: 'responses',
  aiModel: 'gpt-5.6-terra',
  aiApiKeyEncrypted: '',
  aiProviderKeysEncrypted: {},
  aiPetName: 'LaunchBot',
  aiActiveConversationId: null,
  aiMemoryMode: 'manual',
  aiShellEnabled: false,
  aiPetPersonality: '你是一只安静、友善的工作陪伴型桌宠。回答简短自然，优先鼓励用户拆分任务、专注工作和适时休息。'
}

let stmts = null

function getStmts() {
  if (stmts) return stmts
  const db = getDb()
  stmts = {
    get: db.prepare('SELECT value FROM app_settings WHERE key = ?'),
    set: db.prepare(`
      INSERT INTO app_settings (key, value, updated_at)
      VALUES (@key, @value, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET
        value = excluded.value,
        updated_at = datetime('now')
    `)
  }
  return stmts
}

function decode(value, fallback) {
  if (value == null) return fallback
  try {
    return JSON.parse(value)
  } catch (_) {
    return fallback
  }
}

function get(key) {
  const fallback = DEFAULTS[key]
  const row = getStmts().get.get(key)
  return decode(row?.value, fallback)
}

function set(key, value) {
  getStmts().set.run({ key, value: JSON.stringify(value) })
  return value
}

function getAll() {
  return Object.fromEntries(Object.keys(DEFAULTS).map((key) => [key, get(key)]))
}

module.exports = { get, set, getAll, DEFAULTS }
