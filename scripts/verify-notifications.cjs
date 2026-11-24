const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow } = require('electron')
const { buildSync } = require('esbuild')

const repo = path.resolve(__dirname, '..')
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-notifications-'))
app.setPath('userData', path.join(testRoot, 'userData'))
app.disableHardwareAcceleration()
setTimeout(() => { console.error('Notification verification timed out'); app.exit(1) }, 30000).unref()

app.whenReady().then(async () => {
  let win
  try {
    assert(fs.existsSync(path.join(repo, 'src/components/ToastViewport.jsx')), 'A shared floating notification viewport exists')
    buildSync({
      stdin: { contents: `
        import React from 'react'
        import { createRoot } from 'react-dom/client'
        import ToastViewport from './src/components/ToastViewport.jsx'
        import SoftwareLibrary from './src/pages/SoftwareLibrary.jsx'
        import { ConfirmDialogProvider } from './src/components/ConfirmDialog.jsx'
        import { useStore } from './src/store/useStore.js'
        import { notify, useToastStore } from './src/store/useToastStore.js'
        import './src/styles/theme.css'
        import './src/styles/global.css'
        window.notify = notify
        window.clearNotices = () => useToastStore.setState({ items: [] })
        const root = createRoot(document.getElementById('root'))
        root.render(<><main style={{height:1200}}>Content</main><ToastViewport /></>)
        window.showSoftwareFixtures = () => {
          window.api.software = { delete: async () => { throw new Error('Software deletion fixture') }, getIcons: async () => ({}), getIcon: async () => null }
          window.api.batScript = {
            list: async () => [{ id: 1, name: 'Notification script', path: 'C:/fixture.cmd' }],
            delete: async () => ({error:'Script deletion fixture'}),
            update: async () => ({error:'Script save fixture'})
          }
          useStore.setState({software:[{id:1, name:'Notification software', path:'C:/fixture.exe'}], workspaces:[]})
          root.render(<ConfirmDialogProvider><SoftwareLibrary /><ToastViewport /></ConfirmDialogProvider>)
        }
      `, resolveDir: repo, loader: 'jsx' },
      bundle: true, outfile: path.join(testRoot, 'bundle.js'), define: { 'process.env.NODE_ENV': '"production"' }
    })
    fs.writeFileSync(path.join(testRoot, 'index.html'), '<html class="dark"><head><meta charset="utf-8"><link rel="stylesheet" href="bundle.css"></head><body style="margin:0"><div id="root"></div><script>window.api={version:"test"}</script><script src="bundle.js"></script></body></html>')
    win = new BrowserWindow({ show: false, width: 1000, height: 800, webPreferences: { offscreen: true, backgroundThrottling: false } })
    const errors = []
    win.webContents.on('console-message', (_event, level, message) => { if (level >= 3) errors.push(message) })
    await win.loadFile(path.join(testRoot, 'index.html'))
    const evaluate = code => win.webContents.executeJavaScript(code)
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
    const wait = async code => {
      const end = Date.now() + 3000
      while (Date.now() < end) { if (await evaluate(code)) return; await delay(30) }
      throw new Error(`Timed out: ${code}; ${errors.join(' / ')}`)
    }
    await wait('Boolean(window.notify && document.querySelector(".toast-viewport"))')
    await evaluate(`['success','error','warning','info'].forEach(type => window.notify[type](type + ' message', { duration: 0 }))`)
    await wait('document.querySelectorAll(".toast").length === 4')
    const colors = await evaluate(`Array.from(document.querySelectorAll('.toast')).map(item => getComputedStyle(item).getPropertyValue('--toast-accent').trim())`)
    assert.equal(new Set(colors).size, 4, 'Every status has its own color')
    assert(await evaluate(`document.querySelector('.toast--error').getAttribute('role') === 'alert' && document.querySelector('.toast--success').getAttribute('role') === 'status'`), 'Errors and results are announced accessibly')
    assert(await evaluate(`getComputedStyle(document.querySelector('.toast-viewport')).position === 'fixed' && document.querySelector('main').getBoundingClientRect().top === 0`), 'Notifications do not move page content')
    await evaluate(`window.notify.success('success message', { duration: 0 })`)
    await delay(60)
    assert.equal(await evaluate('document.querySelectorAll(".toast").length'), 4, 'Repeated results are deduplicated')
    assert.equal(await evaluate('document.querySelectorAll(".toast--success").length'), 1, 'Repeated success replaces only its matching result')
    await evaluate(`document.querySelector('.toast--success button').click()`)
    await wait('document.querySelectorAll(".toast").length === 3')
    await evaluate(`window.clearNotices(); window.notify.info('timed', { duration: 350 })`)
    await wait('Boolean(document.querySelector(".toast--info"))')
    await evaluate(`document.querySelector('.toast').dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))`)
    await delay(500)
    assert(await evaluate(`Boolean(document.querySelector('.toast--info'))`), 'Hover pauses dismissal')
    await evaluate(`document.querySelector('.toast').dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body }))`)
    await wait('!document.querySelector(".toast")')
    await evaluate(`window.notify.info('keyboard timed', { duration: 350 })`)
    await wait('Boolean(document.querySelector(".toast--info"))')
    await evaluate(`document.querySelector('.toast button').dispatchEvent(new FocusEvent('focusin', { bubbles: true }))`)
    await delay(500)
    assert(await evaluate(`Boolean(document.querySelector('.toast--info'))`), 'Keyboard focus pauses dismissal')
    await evaluate(`document.querySelector('.toast button').dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: document.body }))`)
    await wait('!document.querySelector(".toast")')
    await evaluate(`window.notify.error('Persistent failure')`)
    await evaluate(`window.notify.success('Default timeout')`)
    await wait('Boolean(document.querySelector(".toast--success"))')
    await delay(4700)
    assert(await evaluate(`!document.querySelector('.toast--success')`), 'Successful results expire by default')
    assert(await evaluate(`Boolean(document.querySelector('.toast--error'))`), 'Failures remain for manual dismissal')
    await evaluate(`window.clearNotices(); window.notify.warning('Long path: ' + 'C:/directory/'.repeat(45), { duration: 0 }); document.documentElement.className='light'`)
    win.setSize(360, 700)
    await delay(240)
    assert(await evaluate(`(() => { const rect = document.querySelector('.toast').getBoundingClientRect(); return rect.left >= 0 && rect.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth })()`), 'Long notifications fit narrow windows')
    const capture = path.join(repo, 'output', 'notifications-light.png')
    fs.mkdirSync(path.dirname(capture), { recursive: true })
    fs.writeFileSync(capture, (await win.webContents.capturePage()).toPNG())
    win.setSize(1000, 800)
    await evaluate(`document.documentElement.className='dark'; window.clearNotices(); ['success','error','warning','info'].forEach(type => window.notify[type](({success:'AI 对话设置已保存。',error:'保存失败，请检查设置后重试。',warning:'部分项目未能添加，请检查文件。',info:'扫描已取消。'})[type], {duration:0}))`)
    await delay(240)
    fs.writeFileSync(path.join(repo, 'output', 'notifications-dark.png'), (await win.webContents.capturePage()).toPNG())
    await evaluate('window.clearNotices(); window.showSoftwareFixtures()')
    await wait('Boolean(document.querySelector(".sw-actions .btn-danger"))')
    await evaluate(`document.querySelector('.sw-actions .btn-danger').click()`)
    await wait('Boolean(document.querySelector(".confirm-dialog__button--confirm"))')
    await evaluate(`document.querySelector('.confirm-dialog__button--confirm').click()`)
    await wait(`document.querySelector('.toast--error')?.textContent.includes('Software deletion fixture')`)
    assert(await evaluate(`Boolean(document.querySelector('.sw-actions'))`), 'A failed deletion keeps the software item')
    await evaluate(`window.clearNotices(); [...document.querySelectorAll('.library-tab')][1].click()`)
    await wait('Boolean(document.querySelector(".bat-script-card"))')
    await evaluate(`document.querySelector('.bat-script-card .software-row-delete').click()`)
    await wait('Boolean(document.querySelector(".confirm-dialog__button--confirm"))')
    await evaluate(`document.querySelector('.confirm-dialog__button--confirm').click()`)
    await wait(`document.querySelector('.toast--error')?.textContent.includes('Script deletion fixture')`)
    await evaluate(`window.clearNotices(); document.querySelectorAll('.bat-script-actions button')[1].click()`)
    await wait('Boolean(document.querySelector(".modal-footer"))')
    await evaluate(`document.querySelector('.modal-footer button:last-child').click()`)
    await wait(`document.querySelector('.toast--error')?.textContent.includes('Script save fixture')`)
    assert(await evaluate(`Boolean(document.querySelector('.modal-panel'))`), 'A failed save keeps the editor open')
    assert.deepEqual(errors, [], 'No renderer errors')
    console.log('PASS: notification states, colors, accessibility, layout, deduplication, close, timeout, pause, narrow light theme and software/script failures')
    app.exit(0)
  } catch (error) { console.error(error); app.exit(1) }
})
