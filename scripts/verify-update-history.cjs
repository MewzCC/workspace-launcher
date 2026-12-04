// Real release history renderer with isolated storage, local fixtures and no network.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, session } = require('electron')
const { buildSync } = require('esbuild')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-history-test-'))
const repo = path.resolve(__dirname, '..')
app.setPath('appData', path.join(root, 'appData'))
app.setPath('userData', path.join(root, 'userData'))
app.disableHardwareAcceleration()
setTimeout(() => { console.error('History verification timed out'); app.exit(1) }, 45000).unref()

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
  buildSync({
    stdin: { contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import UpdateHistoryModal from './src/components/UpdateHistoryModal.jsx'
      import { useStore } from './src/store/useStore.js'
      import './src/styles/theme.css'
      import './src/styles/global.css'
      const root = createRoot(document.getElementById('root'))
      window.showHistory = () => root.render(<UpdateHistoryModal key={++window.__mount} onClose={() => root.render(null)} />)
      window.setHistoryLanguage = language => useStore.getState().setLanguage(language)
      window.showHistory()
    `, resolveDir: repo, loader: 'jsx' }, bundle: true, outfile: path.join(root, 'bundle.js'), define: { 'process.env.NODE_ENV': '"production"' }
  })
  const fixtures = [
    { version: '1.0.9', tag: 'v1.0.9', name: 'LaunchPad v1.0.9 — 快捷键集中管理', publishedAt: '2026-12-01', notes: '## 新增\n\n' + '- 完整更新内容，支持快捷键管理。\n'.repeat(36) + '\n```text\n' + 'LongUnbrokenText'.repeat(70) + '\n```\n\nHISTORY_END_MARKER', url: 'https://example.invalid/v1.0.9.exe' },
    { version: '1.0.8', tag: 'v1.0.8', name: 'LaunchPad v1.0.8 — 通知体验', publishedAt: '2026-11-30', notes: '## 修复\n\n- Toast 通知支持不同状态颜色。', url: 'https://example.invalid/v1.0.8.exe' },
    { version: '1.0.7', tag: 'v1.0.7', name: 'LaunchPad v1.0.7 — Live2D', publishedAt: '2026-11-03', notes: '## 新增\n\n- Live2D 动画与图片识别。', url: 'https://example.invalid/v1.0.7.exe' }
  ]
  fs.writeFileSync(path.join(root, 'index.html'), `<html class="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="bundle.css"></head><body><div id="root"></div><script>
    window.__mount=0; window.__historyMode='normal'; window.__downloads=[]; window.__fixtures=${JSON.stringify(fixtures)};
    window.api={version:'1.0.9',language:{set:async()=>({})},theme:{set:async()=>({})},update:{
      releases:async()=>{if(window.__historyMode==='error')throw Error('History load fixture');return window.__historyMode==='empty'?[]:window.__fixtures},
      downloadRelease:async(url)=>{window.__downloads.push(url);return {success:true}}
    }};
  </script><script src="bundle.js"></script></body></html>`)
  const win = new BrowserWindow({ show: false, width: 1100, height: 820, webPreferences: { offscreen: true, backgroundThrottling: false } })
  const errors = []
  win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message) })
  const evaluate = script => win.webContents.executeJavaScript(script)
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const wait = async script => {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) { if (await evaluate(script)) return; await delay(30) }
    throw new Error(`Timed out: ${script}; ${errors.join(' / ')}`)
  }
  const search = async query => {
    await evaluate(`(() => { const input=document.querySelector('.update-history-search input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,${JSON.stringify(query)});input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
    await delay(60)
  }
  const scrollOwners = () => evaluate(`Array.from(document.querySelector('.modal-panel').querySelectorAll('*')).filter(node => /auto|scroll/.test(getComputedStyle(node).overflowY) && node.scrollHeight > node.clientHeight + 1).map(node=>node.className)`)
  try {
    await win.loadFile(path.join(root, 'index.html'))
    await wait(`document.querySelectorAll('.update-history-item').length === 3`)
    assert.deepEqual(await scrollOwners(), ['modal-body update-history-body'], 'Only the modal body scrolls; release notes expand fully')
    assert(await evaluate(`Array.from(document.querySelectorAll('.update-history-notes')).every(node=>node.scrollHeight <= node.clientHeight+1)`), 'No release content is clipped or internally scrollable')
    assert(await evaluate(`Boolean(document.querySelector('.update-history-search input'))`), 'Release history has a search field')
    await evaluate(`document.querySelector('.modal-body').scrollTop=400`)
    await search('v1.0.8')
    await wait(`document.querySelectorAll('.update-history-item').length === 1 && document.querySelector('.update-history-version').textContent.includes('1.0.8')`)
    assert.equal(await evaluate(`document.querySelector('.modal-body').scrollTop`), 0, 'Searching returns to the first result')
    await evaluate(`document.querySelector('.update-history-item button').click()`)
    await wait(`window.__downloads.length === 1`)
    assert.equal(await evaluate('window.__downloads[0]'), fixtures[1].url, 'Filtered history retains its download action')
    await search('toast')
    await wait(`document.querySelectorAll('.update-history-item').length === 1 && document.querySelector('.update-history-notes').textContent.includes('Toast')`)
    await search('1.0.7 动画')
    await wait(`document.querySelectorAll('.update-history-item').length === 1 && document.querySelector('.update-history-version').textContent.includes('1.0.7')`)
    await search('2026-11')
    await wait(`document.querySelectorAll('.update-history-item').length === 2`)
    await search('no-such-release')
    await wait(`!document.querySelector('.update-history-item') && document.querySelector('.update-history-message').textContent.includes('no-such-release')`)
    await evaluate(`document.querySelector('.update-history-search button').click()`)
    await wait(`document.querySelectorAll('.update-history-item').length === 3`)
    assert.equal(await evaluate(`document.querySelectorAll('.update-history-current').length`), 1, 'Current version remains identified')
    assert(await evaluate(`!document.querySelector('.update-history-item').querySelector('button')`), 'Current version has no rollback download')
    const screenshots = path.join(repo, 'output/update-history')
    fs.mkdirSync(screenshots, { recursive: true })
    fs.writeFileSync(path.join(screenshots, 'desktop-dark.png'), (await win.webContents.capturePage()).toPNG())
    for (const [language, expected] of [['en-US', 'Search'], ['ja-JP', '検索'], ['zh-CN', '搜索']]) {
      await evaluate(`window.setHistoryLanguage(${JSON.stringify(language)})`)
      await wait(`document.querySelector('.update-history-search input').getAttribute('aria-label').includes(${JSON.stringify(expected)})`)
    }
    win.setSize(390, 680)
    await evaluate(`document.documentElement.className='light'`)
    await delay(180)
    assert.deepEqual(await scrollOwners(), ['modal-body update-history-body'])
    assert(await evaluate(`(() => {const panel=document.querySelector('.modal-panel');return panel.scrollWidth<=panel.clientWidth+1 && Array.from(panel.querySelectorAll('*')).every(node=>!(/auto|scroll/.test(getComputedStyle(node).overflowX)&&node.scrollWidth>node.clientWidth+1))})()`), 'Narrow layouts wrap long titles and code without horizontal scrollbars')
    fs.writeFileSync(path.join(screenshots, 'narrow-light.png'), (await win.webContents.capturePage()).toPNG())
    await evaluate(`document.querySelector('.modal-close').click();window.__historyMode='empty';window.showHistory()`)
    await wait(`document.querySelector('.update-history-message')?.textContent.includes('暂无发布记录')`)
    await evaluate(`document.querySelector('.modal-close').click();window.__historyMode='error';window.showHistory()`)
    await wait(`document.querySelector('.update-history-message.error')?.textContent.includes('History load fixture')`)
    assert.deepEqual(errors, [], 'No renderer errors')
    console.log('PASS: one scroll owner, fully expanded notes, version/title/content/date search, clear/no-results, downloads, current version, three languages, narrow wrapping and load failures')
  } finally { win.destroy() }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
