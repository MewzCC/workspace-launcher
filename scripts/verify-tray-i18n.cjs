// Run the real translator and tray menu with in-memory dependencies only.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const root = path.resolve(__dirname, '..')
const source = fs.readFileSync(path.join(root, 'electron/i18n.cjs'), 'utf8')
const traySource = fs.readFileSync(path.join(root, 'electron/services/trayService.cjs'), 'utf8')
const updateSource = fs.readFileSync(path.join(root, 'electron/services/updateService.cjs'), 'utf8')
let language = 'zh-CN'
const translator = { exports: {} }
vm.runInNewContext(source + '\nmodule.exports.catalog = FLAT', {
  module: translator,
  require(id) {
    assert.equal(id, './db/index.cjs')
    return { settingsDao: { get: () => language } }
  }
})
const { t, catalog } = translator.exports
const keys = [...new Set([...`${traySource}\n${updateSource}`.matchAll(/\bt\(['"](tray\.[^'"]+)['"]/g)].map(match => match[1]))]
const versions = { version: '1.0.9', name: 'Workspace', icon: '', message: 'Failure' }
for (const locale of ['zh-CN', 'en-US', 'ja-JP']) {
  language = locale
  for (const key of keys) {
    assert.equal(typeof catalog[locale][key], 'string', `${locale} is missing ${key}`)
    assert(t(key, versions).trim() && t(key, versions) !== key, `${locale} renders ${key}`)
    assert(!/\{\w+\}/.test(t(key, versions)), `${locale} interpolates ${key}`)
  }
}

let menu
let shown = false
let updateStatus = { state: 'idle' }
let checkResult = { state: 'up-to-date', currentVersion: '1.0.9' }
const openedViews = []
const dialogs = []
const prefs = { petEnabled: false, packaged: true, loginSupported: true, openAtLogin: false }
const image = { isEmpty: () => false, resize() { return this } }
const serviceModule = { exports: {} }
vm.runInNewContext(traySource, {
  module: serviceModule,
  process: { platform: 'win32' },
  require(id) {
    if (id === 'path') return path
    if (id === '../i18n.cjs') return { t }
    if (id === '../db/index.cjs') return { workspaceDao: { list: () => [] } }
    if (id === './workspaceEngine.cjs') return {}
    if (id === './systemPreferences.cjs') return { getPreferences: () => prefs }
    if (id === 'electron') return {
      app: { isPackaged: false, getAppPath: () => root, getVersion: () => '1.0.9' },
      dialog: { showMessageBox: async options => { dialogs.push(options); return { response: 1 } } },
      Menu: { buildFromTemplate: template => { menu = template; return template } },
      Tray: class { setToolTip() {} on() {} setContextMenu() {} displayBalloon() {} isDestroyed() { return false } destroy() {} },
      nativeImage: { createFromPath: () => image }
    }
    throw new Error(`Unexpected tray dependency: ${id}`)
  }
})
const service = serviceModule.exports
service.createTray({
  isWindowShown: () => shown,
  showWindow: () => { shown = true }, hideWindow: () => { shown = false },
  getUpdateStatus: () => updateStatus,
  checkForUpdates: async () => checkResult,
  openView: view => openedViews.push(view),
  setPetEnabled: value => { prefs.petEnabled = value },
  toggleWindow() {}, quitApp() {}
})

async function verify() {
  for (const locale of ['zh-CN', 'en-US', 'ja-JP']) {
    language = locale
    for (const state of ['idle', 'checking', 'available', 'downloading', 'downloaded']) {
      updateStatus = { state, version: '1.0.9' }
      service.refreshTrayMenu()
      for (const item of menu.filter(item => item.label)) {
        assert(!item.label.startsWith('tray.'), `${locale}/${state} has a readable menu label`)
      }
      assert(menu.some(item => item.label === t('tray.petEnabled')))
      const key = state === 'downloaded' ? 'updateReady' : ['available', 'downloading'].includes(state) ? 'viewUpdate' : state === 'checking' ? 'checkingUpdate' : 'checkUpdate'
      const updateItem = menu.find(item => item.label === t(`tray.${key}`, versions))
      assert(updateItem, `${locale}/${state} has its update label`)
      if (state === 'checking') assert.equal(updateItem.enabled, false)
    }
    updateStatus = { state: 'idle' }
    service.refreshTrayMenu()
    menu.find(item => item.label === t('tray.petEnabled')).click({ checked: true })
    assert.equal(menu.find(item => item.label === t('tray.petEnabled')).checked, true)
    menu.find(item => item.label === t('tray.petCenter')).click()
    assert.equal(openedViews.at(-1), 'pet-center')
    for (const state of ['up-to-date', 'available', 'error', 'unsupported', 'throw']) {
      checkResult = state === 'throw' ? null : { state, version: '1.0.9', currentVersion: '1.0.9', error: 'Failure' }
      // A rejected updater is exercised through a throwing result getter.
      if (state === 'throw') checkResult = { get state() { throw new Error('Failure') } }
      await menu.find(item => item.label === t('tray.checkUpdate')).click()
      const dialog = dialogs.at(-1)
      assert(dialog && !dialog.title.startsWith('tray.') && !dialog.message.startsWith('tray.'))
      assert(dialog.buttons.every(button => !button.startsWith('tray.')))
    }
  }
  language = 'zh-CN'
  shown = true
  service.refreshTrayMenu()
  assert.equal(menu[0].label, '隐藏 LaunchPad')
  menu[0].click()
  assert.equal(shown, false)
  service.destroyTray()
  console.log(`PASS: ${keys.length} tray translations in three languages, five update menu states, update dialogs and menu actions`)
}
verify().catch(error => { console.error(error); process.exitCode = 1 })
