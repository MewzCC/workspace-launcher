const { globalShortcut, BrowserWindow } = require('electron')
const { settingsDao, petStudyDao, workspaceDao } = require('../db/index.cjs')
const aiService = require('./aiService.cjs')
const shortcutId = require('./shortcutIdentity.cjs')
const { t } = require('../i18n.cjs')
const { randomUUID } = require('node:crypto')

const MODES = ['companion', 'study', 'stealth-study']
const ACTIONS = ['reviewAgain', 'reviewHard', 'reviewGood', 'reviewEasy', 'next', 'togglePause', 'quickAdd', 'switchMode']
const DEFAULT_CUSTOM_SHORTCUTS = []
const CUSTOM_ACTIONS = ['toggleMainWindow', 'openMainWindow', 'openSettings', 'openPetCenter', 'openDashboard', 'openWorkspaces', 'openSoftware', 'openAutomation', 'openProcesses', 'openPerformance', 'togglePetVisibility', ...ACTIONS, 'launchWorkspace']
const DEFAULTS = {
  mode: 'companion',
  language: 'en',
  intervalSeconds: 10,
  intervalVersion: 2,
  quickAddShortcut: 'CommandOrControl+Alt+W',
  modeSwitchShortcut: 'CommandOrControl+Alt+M',
  autoSeedEnglish: true,
  customShortcuts: DEFAULT_CUSTOM_SHORTCUTS,
}
const timers = new Map()
const recent = new Map()
const current = new Map()
const currentTokens = new Map()
const paused = new Set()
const nextAt = new Map()
let callbacks = {}
const registeredShortcuts = { quickAdd: '', modeSwitch: '', visibility: '' }

function profileId(value) {
  return String(value || callbacks.getSelectedPetId?.() || 'builtin-launchbot')
}

function allSettings() {
  return settingsDao.get('petStudySettings') || {}
}

function getCustomShortcuts() {
  const stored = settingsDao.get('globalCustomShortcuts')
  if (Array.isArray(stored)) return stored
  // Keep explicitly configured old shortcuts; empty suggestion rows are not settings.
  const settings = allSettings(), migrated = []
  for (const [petId, item] of Object.entries(settings)) {
    for (const shortcut of item.customShortcuts || []) {
      if (shortcut.accelerator && ACTIONS.includes(shortcut.action)) migrated.push({ id: `migrated-${randomUUID()}`, action: shortcut.action, accelerator: shortcut.accelerator, targetId: petId })
    }
    if (item.customShortcuts) settings[petId] = { ...item, customShortcuts: [] }
  }
  settingsDao.set('petStudySettings', settings)
  settingsDao.set('globalCustomShortcuts', migrated)
  return migrated
}

function setCustomShortcuts(items) {
  getCustomShortcuts()
  if (!Array.isArray(items) || items.length > 32) throw new Error(t('pet.studyInvalidShortcut'))
  const next = items.map(item => {
    if (!item || typeof item.id !== 'string' || !item.id || item.id.length > 64 || !CUSTOM_ACTIONS.includes(item.action) || typeof item.accelerator !== 'string' || item.accelerator.length > 80 || (item.targetId != null && (typeof item.targetId !== 'string' || item.targetId.length > 200))) throw new Error(t('pet.studyInvalidShortcut'))
    const entry = { id: item.id, action: item.action, accelerator: item.accelerator.trim(), targetId: item.targetId || '' }
    if (entry.action === 'launchWorkspace' && entry.accelerator && !workspaceDao.get(Number(entry.targetId))) throw new Error(t('pet.studyInvalidShortcut'))
    return entry
  })
  const keys = next.map(item => shortcutId(item.accelerator)).filter(Boolean)
  if (new Set(next.map(item => item.id)).size !== next.length || new Set(keys).size !== keys.length) throw new Error(t('pet.visibilityShortcutStudyConflict'))
  const reserved = [settingsDao.get('petVisibilityShortcut'), ...workspaceDao.list().map(item => item.shortcut)]
  for (const petId of new Set([profileId(), ...Object.keys(allSettings()), ...(callbacks.getActivePetIds?.() || [])])) {
    const settings = getSettings(petId)
    reserved.push(settings.quickAddShortcut, settings.modeSwitchShortcut, ...settings.customShortcuts.map(item => item.accelerator))
  }
  if (reserved.filter(Boolean).some(value => keys.includes(shortcutId(value)))) throw new Error(t('pet.visibilityShortcutStudyConflict'))
  const previous = getCustomShortcuts()
  settingsDao.set('globalCustomShortcuts', next)
  const slots = new Set(next.map(item => `global:${item.id}`))
  const failures = syncShortcut(true, slots)
  if (failures.some(kind => slots.has(kind))) {
    settingsDao.set('globalCustomShortcuts', previous)
    throw new Error(t('errors.shortcutOccupied'))
  }
  return getCustomShortcuts()
}

function executeCustomAction(item) {
  const views = { openSettings: 'settings', openPetCenter: 'pet-center', openDashboard: 'dashboard', openWorkspaces: 'workspaces', openSoftware: 'software', openAutomation: 'automation', openProcesses: 'processes', openPerformance: 'monitor' }
  if (item.action === 'toggleMainWindow') return callbacks.toggleMainWindow?.()
  if (item.action === 'openMainWindow') return callbacks.showMainWindow?.()
  if (views[item.action]) return callbacks.openView?.(views[item.action])
  if (item.action === 'togglePetVisibility') return callbacks.toggleVisibility?.()
  if (item.action === 'launchWorkspace') return require('./shortcutService.cjs').launchWorkspaceByShortcut(Number(item.targetId))
  return executeAction(item.targetId || shortcutTarget() || profileId(), item.action)
}

function removeTargetShortcuts(kind, id) {
  const items = getCustomShortcuts()
  const next = items.filter(item => !(String(item.targetId) === String(id) && (kind === 'pet' ? ACTIONS.includes(item.action) : item.action === 'launchWorkspace')))
  if (next.length === items.length) return
  settingsDao.set('globalCustomShortcuts', next)
  syncShortcut()
}

function getSettings(id) {
  const stored = allSettings()[profileId(id)] || {}
  // 设置轮播间隔默认值为 10 秒
  const migrated = stored.intervalVersion === 2
    ? stored
    : {
      ...stored,
      intervalSeconds: stored.intervalSeconds === 45 || stored.intervalSeconds == null ? 10 : stored.intervalSeconds,
      intervalVersion: 2,
    }
  return { ...DEFAULTS, ...migrated, customShortcuts: Array.isArray(migrated.customShortcuts) ? migrated.customShortcuts.filter(item => item && ACTIONS.includes(item.action)).map(item => ({ id: String(item.id), action: item.action, accelerator: String(item.accelerator || '') })) : DEFAULT_CUSTOM_SHORTCUTS.map(item => ({ ...item })) }
}

function runtime(id) {
  const key = profileId(id), settings = getSettings(key)
  const active = Boolean(callbacks.isPetActive?.(key) && settings.mode !== 'companion')
  const card = active && current.has(key) ? petStudyDao.get(current.get(key), key) : null
  return { active, paused: paused.has(key), current: card?.language === settings.language ? card : null, token: active ? currentTokens.get(key) || null : null, nextAt: active ? nextAt.get(key) || 0 : 0 }
}

function snapshot(id) {
  const studySettings = getSettings(id)
  return {
    petModelId: profileId(id),
    settings: studySettings,
    stats: petStudyDao.stats(profileId(id), studySettings.language),
    progress: petStudyDao.progress(profileId(id), studySettings.language),
    runtime: runtime(id),
  }
}

function emit(id, libraryChanged = true) {
  const payload = { ...snapshot(id), libraryChanged }
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send('pet:studyChanged', payload)
  }
  callbacks.configChanged?.(profileId(id))
  return payload
}

function updateSettings(id, patch = {}) {
  getCustomShortcuts()
  const key = profileId(id)
  const currentSettings = getSettings(key)
  const next = { ...currentSettings }
  if (patch.mode != null) next.mode = MODES.includes(patch.mode) ? patch.mode : currentSettings.mode
  if (patch.language != null) next.language = String(patch.language || 'en').trim().toLowerCase().slice(0, 24) || 'en'
  if (patch.intervalSeconds != null) {
    next.intervalSeconds = Math.min(600, Math.max(5, Math.round(Number(patch.intervalSeconds) || 10)))
  }
  if (patch.quickAddShortcut != null) next.quickAddShortcut = String(patch.quickAddShortcut || '').trim().slice(0, 80)
  if (patch.modeSwitchShortcut != null) next.modeSwitchShortcut = String(patch.modeSwitchShortcut || '').trim().slice(0, 80)
  if (patch.customShortcuts != null) {
    if (!Array.isArray(patch.customShortcuts) || patch.customShortcuts.length > 24) throw new Error(t('pet.studyInvalidShortcut'))
    next.customShortcuts = patch.customShortcuts.map(item => {
      if (!item || !ACTIONS.includes(item.action) || typeof item.id !== 'string' || !item.id.trim() || item.id.length > 64 || typeof item.accelerator !== 'string' || item.accelerator.length > 80) throw new Error(t('pet.studyInvalidShortcut'))
      return { id: item.id, action: item.action, accelerator: item.accelerator.trim() }
    })
    if (new Set(next.customShortcuts.map(item => item.id)).size !== next.customShortcuts.length) throw new Error(t('pet.studyInvalidShortcut'))
  }
  const shortcutPatch = patch.quickAddShortcut != null || patch.modeSwitchShortcut != null || patch.customShortcuts != null
  if (shortcutPatch) {
    const keys = [next.quickAddShortcut, next.modeSwitchShortcut, ...next.customShortcuts.map(item => item.accelerator)].filter(Boolean).map(shortcutId)
    if (new Set(keys).size !== keys.length || keys.includes(shortcutId(settingsDao.get('petVisibilityShortcut')))) throw new Error(t('pet.visibilityShortcutStudyConflict'))
    if (getCustomShortcuts().some(item => item.accelerator && keys.includes(shortcutId(item.accelerator)))) throw new Error(t('pet.visibilityShortcutStudyConflict'))
    const customKeys = next.customShortcuts.map(item => shortcutId(item.accelerator)).filter(Boolean)
    for (const otherId of new Set([...Object.keys(allSettings()), ...(callbacks.getActivePetIds?.() || []), profileId()])) {
      if (otherId === key) continue
      const other = getSettings(otherId)
      const otherKeys = [other.quickAddShortcut, other.modeSwitchShortcut, ...other.customShortcuts.map(item => item.accelerator)].filter(Boolean).map(shortcutId)
      if (customKeys.some(value => otherKeys.includes(value)) || other.customShortcuts.some(item => item.accelerator && keys.includes(shortcutId(item.accelerator)))) throw new Error(t('pet.visibilityShortcutStudyConflict'))
    }
    const duplicate = workspaceDao.list().find(workspace => keys.includes(shortcutId(workspace.shortcut)))
    if (duplicate) throw new Error(t('errors.shortcutDuplicate', { name: duplicate.name }))
  }
  if (patch.autoSeedEnglish != null) next.autoSeedEnglish = Boolean(patch.autoSeedEnglish)
  settingsDao.set('petStudySettings', { ...allSettings(), [key]: next })
  if (next.autoSeedEnglish && next.language === 'en' && petStudyDao.stats(key).total === 0) {
    petStudyDao.seedEnglish(key)
  }
  const isActive = (callbacks.getActivePetIds?.() || []).includes(key)
  const failures = syncShortcut(shortcutPatch && isActive)
  if (shortcutPatch && isActive && failures.length) {
    settingsDao.set('petStudySettings', { ...allSettings(), [key]: currentSettings })
    throw new Error(t('errors.shortcutOccupied'))
  }
  if (next.mode !== currentSettings.mode || next.language !== currentSettings.language) { current.delete(key); currentTokens.delete(key) }
  if (patch.mode != null || patch.language != null || patch.intervalSeconds != null) reschedule(key)
  return emit(key)
}

function formatCard(card) {
  const pronunciation = card.pronunciation ? `  ${card.pronunciation}` : ''
  const meaning = card.meaning ? `\n**${card.meaning}**` : ''
  const example = card.example ? `\n_${card.example}_` : ''
  const translation = card.example_translation ? `\n${card.example_translation}` : ''
  return `### ${card.term}${pronunciation}${meaning}${example}${translation}`
}

function showNext(id, immediate = false) {
  const key = profileId(id)
  const settings = getSettings(key)
  if (settings.mode === 'companion' || !callbacks.isPetActive?.(key)) return null
  if (settings.autoSeedEnglish && settings.language === 'en' && petStudyDao.stats(key).total === 0) {
    petStudyDao.seedEnglish(key)
  }
  const card = petStudyDao.next(key, settings.language, recent.get(key) || [])
  if (!card) {
    current.delete(key); currentTokens.delete(key)
    callbacks.showBubble?.(
      key,
      `还没有 ${settings.language} 词条，单击桌宠或按 ${settings.quickAddShortcut || '快捷键'} 添加。`,
      7000,
    )
    emit(key, false)
    return null
  }
  current.set(key, card.itemId)
  currentTokens.set(key, randomUUID())
  const ids = [...(recent.get(key) || []), card.itemId].slice(-5)
  recent.set(key, ids)
  callbacks.showBubble?.(
    key,
    formatCard(card),
    immediate ? 9000 : Math.min(14000, Math.max(6500, getSettings(key).intervalSeconds * 650)),
    { itemId: card.itemId, token: currentTokens.get(key), paused: paused.has(key) },
  )
  emit(key, false)
  return card
}

function reschedule(id) {
  const key = profileId(id)
  clearTimeout(timers.get(key))
  timers.delete(key)
  nextAt.delete(key)
  const settings = getSettings(key)
  if (settings.mode === 'companion' || !callbacks.isPetActive?.(key)) {
    current.delete(key); currentTokens.delete(key)
    emit(key, false)
    return
  }
  if (paused.has(key)) { emit(key, false); return }
  const tick = () => {
    const latest = getSettings(key)
    if (latest.mode === 'companion' || !callbacks.isPetActive?.(key) || paused.has(key)) { nextAt.delete(key); return }
    const duration = latest.intervalSeconds * 1000
    nextAt.set(key, Date.now() + duration)
    timers.set(key, setTimeout(tick, duration))
    showNext(key)
  }
  const duration = current.has(key) ? settings.intervalSeconds * 1000 : 800
  nextAt.set(key, Date.now() + duration)
  timers.set(key, setTimeout(tick, duration))
  emit(key, false)
}

function calculateReview(card, rating) {
  const now = Date.now()
  const elapsedDays = card.last_review_at ? Math.max(0, (now - card.last_review_at) / 86400000) : 0
  const oldStability = Math.max(0.1, Number(card.stability) || 0.1)
  const retrievability = card.last_review_at ? Math.exp(Math.log(0.9) * elapsedDays / oldStability) : 0
  const difficulty = Math.min(10, Math.max(1, (Number(card.difficulty) || 5) - 0.65 * (rating - 3)))
  let stability
  if (!card.reps) {
    stability = [0.12, 0.7, 2.5, 5.8][rating - 1]
  } else if (rating === 1) {
    stability =
      Math.max(0.1, 0.35 * Math.pow(difficulty, -0.2) * Math.pow(oldStability, 0.7) * Math.pow(Math.max(0.05, 1 - retrievability), 0.4))
  } else {
    stability =
      oldStability *
      (1 +
        0.13 *
        (11 - difficulty) *
        Math.pow(oldStability, -0.45) *
        (Math.exp((1 - retrievability) * 1.6) - 1) *
        (rating === 2 ? 0.72 : rating === 4 ? 1.35 : 1))
  }
  stability = Math.min(36500, Math.max(0.1, stability))
  let scheduledDays = stability
  let dueAt = now + scheduledDays * 86400000
  let state = 'review'
  if (rating === 1) {
    state = 'relearning'
    scheduledDays = 2 / 1440
    dueAt = now + 120000
  } else if (rating === 2 && card.state === 'new') {
    state = 'learning'
    scheduledDays = 10 / 1440
    dueAt = now + 600000
  } else if (rating === 3) {
    // “会”表示用户已经认识该词：保留记录与统计，但永久退出轮播队列。
    state = 'mastered'
    scheduledDays = 36500
    dueAt = now + scheduledDays * 86400000
  }
  return { state, dueAt: Math.round(dueAt), stability, difficulty, scheduledDays, elapsedDays }
}

function review(id, itemId, rating) {
  const key = profileId(id)
  const card = petStudyDao.get(Number(itemId || current.get(key)), key)
  if (!card) throw new Error('当前没有可复习词条')
  const safeRating = Math.min(4, Math.max(1, Math.round(Number(rating) || 3)))
  const next = calculateReview(card, safeRating)
  const saved = petStudyDao.saveReview(
    { ...card, pet_model_id: key, item_id: card.itemId },
    next,
    safeRating,
    next.elapsedDays,
  )
  const wasCurrent = Number(current.get(key)) === Number(card.itemId)
  if (wasCurrent) { current.delete(key); currentTokens.delete(key) }
  emit(key)
  if (wasCurrent && !paused.has(key)) {
    clearTimeout(timers.get(key))
    nextAt.set(key, Date.now() + 160)
    timers.set(key, setTimeout(() => { showNext(key, true); reschedule(key); emit(key, false) }, 160))
  }
  return saved
}

function executeAction(id, action, expectedToken) {
  const key = profileId(id)
  if (!ACTIONS.includes(action)) throw new Error(t('pet.studyInvalidAction'))
  const knownIds = callbacks.getKnownPetIds?.()
  if (knownIds && !knownIds.includes(key)) return { success: false, reason: 'target-missing' }
  if (action === 'quickAdd') { openQuickAdd(key); return { success: true } }
  if (action === 'switchMode') return switchMode(key)
  const state = runtime(key)
  if (!state.active) return { success: false, reason: 'inactive' }
  if (action === 'togglePause') {
    if (paused.has(key)) paused.delete(key); else paused.add(key)
    reschedule(key)
    if (state.current) callbacks.showBubble?.(key, formatCard(state.current), 9000, { itemId: state.current.itemId, token: state.token, paused: paused.has(key) })
    return { success: true, ...emit(key, false) }
  }
  if (action === 'next') { showNext(key, true); reschedule(key); return { success: true, ...emit(key, false) } }
  if (!state.current || (expectedToken != null && expectedToken !== state.token)) return { success: false, reason: 'stale' }
  review(key, state.current.itemId, ['reviewAgain', 'reviewHard', 'reviewGood', 'reviewEasy'].indexOf(action) + 1)
  return { success: true }
}

function add(id, entry) {
  const result = petStudyDao.add(entry, profileId(id))
  emit(id)
  return result
}

function list(id, language, limit) {
  return petStudyDao.list(profileId(id), language, limit)
}

function search(id, options) {
  return petStudyDao.search(profileId(id), options)
}

function remove(id, itemId) {
  const result = petStudyDao.remove(itemId, profileId(id))
  if (current.get(profileId(id)) === itemId) { current.delete(profileId(id)); currentTokens.delete(profileId(id)) }
  emit(id)
  return result
}

async function generate(id, request) {
  const items = await aiService.generateStudyItems(request)
  const saved = items.map((item) => add(id, item))
  return { items: saved, count: saved.length }
}

async function addWithAI(id, request) {
  const entry = await aiService.generateStudyEntry(request)
  return add(id, entry)
}

function handleClick(id) {
  const key = profileId(id)
  const mode = getSettings(key).mode
  if (mode === 'stealth-study') {
    callbacks.toggleQuickAdd?.(key)
    return { handled: true, action: 'quick-add-toggle' }
  }
  if (mode === 'study') {
    if (current.get(key)) review(key, current.get(key), 3)
    else showNext(key, true)
    return { handled: true, action: 'review-good' }
  }
  return { handled: false }
}

function triggerQuickAction(id) {
  const key = profileId(id)
  const mode = getSettings(key).mode
  if (mode === 'study') {
    if (current.get(key)) review(key, current.get(key), 3)
    else showNext(key, true)
    return { handled: true, action: 'review-good' }
  }
  callbacks.toggleQuickAdd?.(key)
  return { handled: true, action: 'quick-add-toggle' }
}

function switchMode(id) {
  const key = profileId(id)
  const settings = getSettings(key)
  const index = MODES.indexOf(settings.mode)
  const mode = MODES[(index + 1) % MODES.length]
  updateSettings(key, { mode })
  return { success: true, mode }
}

function openQuickAdd(id) {
  callbacks.openQuickAdd?.(profileId(id))
  return { success: true }
}

function validateShortcut(id, accelerator, kind = 'quickAdd') {
  const accel = String(accelerator || '').trim()
  if (!accel) return { valid: true }
  const normalized = shortcutId(accel)
  if (normalized === shortcutId(settingsDao.get('petVisibilityShortcut'))) return { valid: false, reason: 'study-conflict' }
  const shortcutKind = kind === 'modeSwitch' ? 'modeSwitch' : 'quickAdd'
  const otherKind = shortcutKind === 'quickAdd' ? 'modeSwitch' : 'quickAdd'
  const settings = getSettings(id)
  if (shortcutId(settings[`${otherKind}Shortcut`]) === normalized) {
    return { valid: false, reason: 'study-conflict' }
  }
  if (shortcutId(registeredShortcuts[shortcutKind]) === normalized) return { valid: true }
  const duplicate = workspaceDao.list().find((workspace) =>
    shortcutId(workspace.shortcut) === normalized
  )
  if (duplicate) return { valid: false, reason: 'duplicate', workspaceName: duplicate.name }
  try {
    const registered = globalShortcut.register(accel, () => {})
    if (!registered) return { valid: false, reason: 'occupied' }
    globalShortcut.unregister(accel)
    return { valid: true }
  } catch (_) {
    return { valid: false, reason: 'invalid' }
  }
}

function getVisibilityShortcut() {
  const accelerator = String(settingsDao.get('petVisibilityShortcut') || '')
  return { accelerator, registered: Boolean(accelerator && shortcutId(registeredShortcuts.visibility) === shortcutId(accelerator) && globalShortcut.isRegistered(registeredShortcuts.visibility)) }
}

function usesShortcut(accelerator) {
  const id = shortcutId(accelerator)
  if (!id) return false
  if (getCustomShortcuts().some(item => item.accelerator && shortcutId(item.accelerator) === id)) return true
  const ids = new Set([profileId(), ...(callbacks.getActivePetIds?.() || []), ...Object.keys(allSettings())])
  return [...ids].some(key => {
    const settings = getSettings(key)
    return [settings.quickAddShortcut, settings.modeSwitchShortcut, ...settings.customShortcuts.map(item => item.accelerator)].some(value => shortcutId(value) === id)
  })
}

function visibilityConflict(accel) {
  const normalized = shortcutId(accel)
  if (!accel) return null
  if (workspaceDao.list().some(item => shortcutId(item.shortcut) === normalized)) return 'pet.visibilityShortcutWorkspaceConflict'
  if (usesShortcut(accel)) return 'pet.visibilityShortcutStudyConflict'
  return null
}

function registerVisibility(accel) {
  const conflict = visibilityConflict(accel)
  if (conflict) throw new Error(t(conflict))
  if (accel && shortcutId(registeredShortcuts.visibility) === shortcutId(accel) && globalShortcut.isRegistered(registeredShortcuts.visibility)) return
  if (accel) {
    let registered
    try { registered = globalShortcut.register(accel, () => { if (!require('./shortcutRecording.cjs').active()) callbacks.toggleVisibility?.() }) }
    catch (_) { throw new Error(t('pet.visibilityShortcutInvalid')) }
    if (!registered) throw new Error(t('pet.visibilityShortcutOccupied'))
  }
  // Keep the old working binding until its replacement has actually registered.
  if (registeredShortcuts.visibility) globalShortcut.unregister(registeredShortcuts.visibility)
  registeredShortcuts.visibility = accel
}

function setVisibilityShortcut(value) {
  const accelerator = String(value || '').trim()
  registerVisibility(accelerator)
  settingsDao.set('petVisibilityShortcut', accelerator)
  return getVisibilityShortcut()
}

function shortcutTarget() {
  const ids = (callbacks.getActivePetIds?.() || []).filter(id => callbacks.isPetActive?.(id) !== false)
  return ids.find((id) => getSettings(id).mode !== 'companion') || ids[0]
}

function dispatchStudyShortcut(accel) {
  if (require('./shortcutRecording.cjs').active()) return
  const global = getCustomShortcuts().find(item => item.accelerator && shortcutId(item.accelerator) === shortcutId(accel))
  if (global) {
    try { Promise.resolve(executeCustomAction(global)).catch(error => console.warn('[shortcut] action failed:', error.message)) }
    catch (error) { console.warn('[shortcut] action failed:', error.message) }
    return
  }
  for (const id of callbacks.getActivePetIds?.() || []) {
    if (callbacks.isPetActive?.(id) === false) continue
    const item = getSettings(id).customShortcuts.find(item => item.accelerator && shortcutId(item.accelerator) === shortcutId(accel))
    if (item) { executeAction(id, item.action); return }
  }
  const target = shortcutTarget()
  if (!target) return
  const settings = getSettings(target)
  if (shortcutId(settings.quickAddShortcut) === shortcutId(accel)) triggerQuickAction(target)
  else if (shortcutId(settings.modeSwitchShortcut) === shortcutId(accel)) setImmediate(() => switchMode(target))
}

function syncShortcut(atomic = false, requiredSlots) {
  try { registerVisibility(String(settingsDao.get('petVisibilityShortcut') || '')) }
  catch (error) { console.warn('[pet] visibility shortcut:', error.message) }
  const target = shortcutTarget()
  const settings = target ? getSettings(target) : {}
  const entries = [
    ['quickAdd', settings.quickAddShortcut || ''],
    ['modeSwitch', settings.modeSwitchShortcut || ''],
  ]
  for (const item of getCustomShortcuts()) entries.push([`global:${item.id}`, item.accelerator])
  for (const id of callbacks.getActivePetIds?.() || []) {
    if (callbacks.isPetActive?.(id) === false) continue
    for (const item of getSettings(id).customShortcuts) entries.push([`custom:${JSON.stringify([id, item.id])}`, item.accelerator])
  }
  const managed = Object.keys(registeredShortcuts).filter(kind => kind !== 'visibility')
  const owned = new Map(managed.map(kind => [shortcutId(registeredShortcuts[kind]), registeredShortcuts[kind]]).filter(([id]) => id))
  const pending = []
  const failures = []
  for (const [kind, accel] of entries) {
    if (!accel || (owned.has(shortcutId(accel)) && globalShortcut.isRegistered(owned.get(shortcutId(accel))))) continue
    try {
      if (shortcutId(accel) === shortcutId(settingsDao.get('petVisibilityShortcut')) || !globalShortcut.register(accel, () => dispatchStudyShortcut(accel))) failures.push(kind)
      else pending.push(accel)
    } catch (error) {
      failures.push(kind)
      console.warn(`[pet-study] ${kind} 快捷键注册失败:`, error.message)
    }
  }
  if (atomic && failures.some(kind => !requiredSlots || requiredSlots.has(kind))) {
    for (const accel of pending) globalShortcut.unregister(accel)
    return failures
  }
  // Callbacks dispatch by accelerator, so two pets can swap the roles of owned keys.
  for (const [kind, accel] of entries) {
    if (failures.includes(kind)) continue
    registeredShortcuts[kind] = accel
  }
  const desired = new Set(entries.map(([kind]) => kind))
  for (const kind of managed) if (!desired.has(kind)) delete registeredShortcuts[kind]
  const retained = new Set(Object.keys(registeredShortcuts).filter(kind => kind !== 'visibility').map(kind => shortcutId(registeredShortcuts[kind])))
  for (const [id, accel] of owned) if (!retained.has(id)) globalShortcut.unregister(accel)
  return failures
}

function init(nextCallbacks) {
  callbacks = nextCallbacks || {}
  for (const id of callbacks.getActivePetIds?.() || []) reschedule(id)
  syncShortcut()
}

function shutdown() {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  nextAt.clear()
  current.clear()
  currentTokens.clear()
  paused.clear()
  for (const kind of Object.keys(registeredShortcuts)) {
    if (registeredShortcuts[kind]) globalShortcut.unregister(registeredShortcuts[kind])
    registeredShortcuts[kind] = ''
  }
}

module.exports = {
  MODES,
  ACTIONS,
  CUSTOM_ACTIONS,
  init,
  shutdown,
  getSettings,
  updateSettings,
  showNext,
  review,
  add,
  list,
  search,
  remove,
  generate,
  addWithAI,
  handleClick,
  triggerQuickAction,
  switchMode,
  openQuickAdd,
  validateShortcut,
  stats: (id, language) => petStudyDao.stats(profileId(id), language || getSettings(id).language),
  reschedule,
  syncShortcut,
  getVisibilityShortcut,
  setVisibilityShortcut,
  usesShortcut,
  snapshot,
  executeAction,
  getCustomShortcuts,
  setCustomShortcuts,
  removeTargetShortcuts,
}
