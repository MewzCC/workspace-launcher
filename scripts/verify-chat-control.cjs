const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const { app, BrowserWindow, session } = require('electron')

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'launchpad-chat-control-'))
const repo = path.resolve(__dirname, '..')
process.env.PORTABLE_EXECUTABLE_DIR = root
app.setPath('appData', path.join(root, 'appData'))
app.setPath('userData', path.join(root, 'userData'))
app.disableHardwareAcceleration()
app.on('window-all-closed', () => {})
setTimeout(() => { console.error('Chat control verification timed out'); app.exit(1) }, 60000).unref()

app.whenReady().then(async () => {
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] }, (_request, callback) => callback({ cancel: true }))
  const db = require('../electron/db/index.cjs')
  assert(require('../electron/services/storageService.cjs').getDatabasePath().startsWith(root + path.sep))
  const service = require('../electron/services/aiService.cjs')
  const routes = require('../electron/ipc/routers/aiRouter.cjs')
  const cancel = routes.find(route => route.channel === 'ai:chat:cancel')
  assert(cancel, 'A scoped chat cancellation route exists')
  const chat = routes.find(route => route.channel === 'ai:chat')
  const petId = 'builtin-launchbot'
  service.saveConfig({ provider: 'custom', apiFormat: 'chat-completions', baseUrl: 'http://127.0.0.1/v1', model: 'fixture', apiKey: 'fixture-key', memoryMode: 'off' }, petId)
  db.settingsDao.set('petInteractionSettings', { shareOwnerContext: false, autoEnabled: false })
  let stopOnTool = false
  const owner = Object.assign(new EventEmitter(), { id: 9001, isDestroyed: () => false, send: (...args) => {
    events.push(args)
    if (stopOnTool && args[0] === 'ai:chatTool') cancel.handler({ sender: owner }, args[1].requestId)
  } })
  const stranger = Object.assign(new EventEmitter(), { id: 9002, isDestroyed: () => false, send() {} })
  const events = []
  let mode = 'pending'
  let signal
  let body
  global.fetch = async (_url, options) => {
    signal = options.signal
    body = JSON.parse(options.body)
    if (mode === 'failed') throw new Error('Offline fixture')
    if (['streaming', 'stream-failed', 'tool'].includes(mode)) {
      const delta = mode === 'tool' ? { tool_calls: [{ index: 0, id: 'fixture-tool', function: { name: 'list_workspaces', arguments: '{}' } }] } : { content: 'Received partial reply' }
      const payload = body.input ? { type: 'response.output_text.delta', delta: 'Received partial reply' } : { choices: [{ delta }] }
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`))
        if (mode === 'tool') controller.close()
        else if (mode === 'stream-failed') setTimeout(() => controller.error(new Error('Interrupted stream fixture')), 200)
        else signal.addEventListener('abort', () => controller.error(signal.reason), { once: true })
      } }))
    }
    if (mode === 'pending') return new Promise((_resolve, reject) => {
      if (signal.aborted) return reject(signal.reason)
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
    return { ok: true, json: async () => body.input ? { output_text: 'Fixture reply' } : ({ choices: [{ message: { content: 'Fixture reply' } }] }) }
  }
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
  const wait = async check => {
    const deadline = Date.now() + 8000
    while (Date.now() < deadline) { if (await check()) return; await delay(40) }
    throw new Error(`Timed out: ${check}`)
  }
  const conversation = service.createConversation('Cancellation fixture', petId).conversation
  const request = { requestId: 'cancel-fixture', petModelId: petId, conversationId: conversation.id, content: 'Original question' }
  const pending = chat.handler({ sender: owner }, request)
  await wait(() => Boolean(signal))
  assert.equal(cancel.handler({ sender: stranger }, request.requestId).cancelled, false, 'A window cannot stop another window’s request')
  assert(!signal.aborted)
  assert.equal(cancel.handler({ sender: owner }, request.requestId).cancelled, true)
  const stopped = await pending
  assert(signal.aborted, 'Stop aborts the network request')
  assert.equal(stopped.cancelled, true)
  assert(stopped.retryMessageId > 0)
  mode = 'complete'
  const retried = await chat.handler({ sender: owner }, { ...request, requestId: 'retry-fixture', retryMessageId: stopped.retryMessageId })
  assert.equal(retried.text, 'Fixture reply')
  assert.equal(db.conversationDao.listMessages(conversation.id).filter(message => message.role === 'user').length, 1, 'Retry does not duplicate the original question')
  assert(events.some(([channel, payload]) => channel === 'ai:chatDelta' && payload.requestId === 'retry-fixture'))
  assert.equal(owner.listenerCount('destroyed'), 0, 'Completed requests release their lifecycle listener')
  assert.equal(cancel.handler({ sender: owner }, 'retry-fixture').cancelled, false, 'Completed requests leave no cancellation entry')
  mode = 'failed'
  const failed = await chat.handler({ sender: owner }, { ...request, requestId: 'failure-fixture', content: 'Retry after failure' })
  assert.equal(failed.cancelled, false)
  assert.equal(failed.error, 'Offline fixture')
  mode = 'complete'
  await chat.handler({ sender: owner }, { ...request, requestId: 'retry-failure-fixture', content: 'Retry after failure', retryMessageId: failed.retryMessageId })
  const stale = await chat.handler({ sender: owner }, { ...request, requestId: 'stale-fixture', retryMessageId: stopped.retryMessageId })
  assert(stale.error, 'An obsolete retry cannot duplicate a completed turn')
  mode = 'tool'; stopOnTool = true
  const interruptedTool = await chat.handler({ sender: owner }, { ...request, requestId: 'tool-stop-fixture', content: 'Tool action fixture' })
  assert(interruptedTool.cancelled && interruptedTool.hasToolCalls, 'Retry reports when a prior attempt started tool actions')
  stopOnTool = false
  service.saveConfig({ apiFormat: 'responses' }, petId)
  const responsesConversation = service.createConversation('Responses API fixture', petId).conversation
  mode = 'pending'; signal = null
  const responsesRequest = { ...request, conversationId: responsesConversation.id, requestId: 'responses-stop-fixture' }
  const responsesPending = chat.handler({ sender: owner }, responsesRequest)
  await wait(() => Boolean(signal))
  const busy = await chat.handler({ sender: stranger }, { ...responsesRequest, requestId: 'concurrent-fixture' })
  assert(busy.error && busy.retryable === false, 'Another window cannot duplicate an active conversation turn')
  cancel.handler({ sender: owner }, responsesRequest.requestId)
  const responsesStopped = await responsesPending
  assert(responsesStopped.cancelled)
  mode = 'complete'
  await chat.handler({ sender: owner }, { ...responsesRequest, requestId: 'responses-retry-fixture', retryMessageId: responsesStopped.retryMessageId })
  assert.equal(db.conversationDao.listMessages(responsesConversation.id).filter(message => message.role === 'user').length, 1, 'Responses API retries reuse the original turn')
  mode = 'pending'; signal = null
  const destroyedPending = chat.handler({ sender: owner }, { ...responsesRequest, requestId: 'destroyed-window-fixture', content: 'Cancel on window destruction' })
  await wait(() => Boolean(signal))
  owner.emit('destroyed')
  assert((await destroyedPending).cancelled && signal.aborted, 'Destroying a renderer cancels its outstanding request')
  assert.equal(owner.listenerCount('destroyed'), 0)
  service.saveConfig({ apiFormat: 'chat-completions' }, petId)

  db.settingsDao.set('petEnabled', false)
  require('../electron/ipc/handlers.cjs').registerIpcHandlers()
  require('../electron/services/petService.cjs').init({})
  const win = new BrowserWindow({ show: false, width: 1440, height: 960, webPreferences: { preload: path.join(repo, 'out/preload/index.cjs'), contextIsolation: true, offscreen: true, backgroundThrottling: false } })
  const evaluate = script => win.webContents.executeJavaScript(script)
  await win.loadFile(path.join(repo, 'out/renderer/index.html'))
  await wait(() => evaluate(`Boolean(document.querySelector('.nav-group-trigger'))`))
  win.webContents.send('app:navigate', 'pet-center')
  await wait(() => evaluate(`Boolean(document.querySelector('.pet-chat-compose textarea'))`))
  await evaluate(`(() => { const input=document.querySelector('.pet-chat-compose textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Preserve this draft'); input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
  mode = 'streaming'; signal = null
  await evaluate(`document.querySelector('.pet-chat-compose').requestSubmit()`)
  await wait(() => Boolean(signal))
  await wait(() => evaluate(`Boolean(document.querySelector('[aria-label="停止生成"]'))`))
  await wait(() => evaluate(`document.querySelector('.pet-chat-messages').textContent.includes('Received partial reply')`))
  await evaluate(`document.querySelector('[aria-label="停止生成"]').click()`)
  await wait(() => evaluate(`document.querySelector('.pet-chat-compose textarea').value === 'Preserve this draft' && Boolean(document.querySelector('[aria-label="重试上一条消息"]'))`))
  assert(signal.aborted)
  assert(await evaluate(`document.querySelector('.pet-chat-messages').textContent.includes('Received partial reply')`), 'Stop retains received content')
  mode = 'complete'
  await evaluate(`document.querySelector('[aria-label="重试上一条消息"]').click()`)
  await wait(() => evaluate(`!document.querySelector('[aria-label="重试上一条消息"]') && !document.querySelector('[aria-label="停止生成"]')`))
  assert(JSON.stringify(body).includes('Preserve this draft'))
  const uiConversation = service.getConversation(undefined, petId).conversation.id
  assert.equal(db.conversationDao.listMessages(uiConversation).filter(message => message.content === 'Preserve this draft').length, 1)
  mode = 'stream-failed'
  await evaluate(`(() => { const input=document.querySelector('.pet-chat-compose textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Failure with partial output'); input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
  await evaluate(`document.querySelector('.pet-chat-compose').requestSubmit()`)
  await wait(() => evaluate(`Boolean(document.querySelector('[aria-label="重试上一条消息"]')) && document.querySelector('.pet-message-stopped')?.textContent.includes('回复未完成')`))
  assert(await evaluate(`document.querySelector('.pet-chat-messages').textContent.includes('Received partial reply')`), 'A disconnected stream also retains the received reply')
  const screenshotDirectory = path.join(repo, 'output', 'chat-control')
  fs.mkdirSync(screenshotDirectory, { recursive: true })
  await delay(240)
  fs.writeFileSync(path.join(screenshotDirectory, 'workbench-retry.png'), (await win.webContents.capturePage()).toPNG())
  mode = 'pending'; signal = null
  await evaluate(`(() => { const input=document.querySelector('.pet-chat-compose textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(input,'Cancel on navigation'); input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
  await evaluate(`document.querySelector('.pet-chat-compose').requestSubmit()`)
  await wait(() => Boolean(signal))
  win.webContents.send('app:navigate', 'settings')
  await wait(() => signal.aborted)
  win.destroy()

  service.createConversation('Floating chat fixture', petId)
  const floating = new BrowserWindow({ show: false, width: 640, height: 160, webPreferences: { preload: path.join(repo, 'out/preload/index.cjs'), contextIsolation: true, offscreen: true, backgroundThrottling: false } })
  const floatingEvaluate = script => floating.webContents.executeJavaScript(script)
  await floating.loadFile(path.join(repo, 'out/renderer/index.html'), { hash: `/pet-chat?instance=${petId}` })
  await wait(() => floatingEvaluate(`Boolean(document.querySelector('.pet-chat-input__tool'))`))
  await floatingEvaluate(`(() => { const input=document.querySelector('.pet-chat-input__row input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Floating original'); input.dispatchEvent(new Event('input',{bubbles:true})); const canvas=document.createElement('canvas'); canvas.width=canvas.height=2; canvas.getContext('2d').fillRect(0,0,2,2); const transfer=new DataTransfer(); transfer.items.add(new File([Uint8Array.from(atob(canvas.toDataURL().split(',')[1]),c=>c.charCodeAt(0))],'fixture.png',{type:'image/png'})); const file=document.querySelector('input[type=file]'); file.files=transfer.files; file.dispatchEvent(new Event('change',{bubbles:true})) })()`)
  await wait(() => floatingEvaluate(`document.querySelectorAll('.pet-chat-input__attachment').length === 1`))
  mode = 'failed'
  await floatingEvaluate(`document.querySelector('.pet-chat-input').requestSubmit()`)
  await wait(() => floatingEvaluate(`Boolean(document.querySelector('[aria-label="重试上一条消息"]'))`))
  assert(await floatingEvaluate(`document.querySelector('.pet-chat-input__row input').value === 'Floating original' && document.querySelectorAll('.pet-chat-input__attachment').length === 1`), 'Failed floating chat preserves text and images')
  service.saveConfig({ visionEnabled: false }, petId)
  await floatingEvaluate(`document.querySelector('[aria-label="重试上一条消息"]').click()`)
  await wait(() => floatingEvaluate(`Boolean(document.querySelector('[aria-label="重试上一条消息"]')) && !document.querySelector('[aria-label="停止生成"]') && !document.querySelector('.pet-chat-input__feedback').textContent.includes('Offline fixture')`))
  service.saveConfig({ visionEnabled: true }, petId)
  mode = 'pending'; signal = null
  await floatingEvaluate(`document.querySelector('[aria-label="重试上一条消息"]').click()`)
  await wait(() => Boolean(signal))
  await floatingEvaluate(`document.querySelector('[aria-label="停止生成"]').click()`)
  await wait(() => floatingEvaluate(`Boolean(document.querySelector('[aria-label="重试上一条消息"]'))`))
  assert(signal.aborted)
  await floatingEvaluate(`(() => { const input=document.querySelector('.pet-chat-input__row input'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(input,'Next unsent draft'); input.dispatchEvent(new Event('input',{bubbles:true})) })()`)
  mode = 'complete'
  await floatingEvaluate(`document.querySelector('[aria-label="重试上一条消息"]').click()`)
  await wait(() => floatingEvaluate(`!document.querySelector('[aria-label="重试上一条消息"]') && !document.querySelector('[aria-label="停止生成"]')`))
  assert(await floatingEvaluate(`document.querySelector('.pet-chat-input__row input').value === 'Next unsent draft'`), 'Retry does not overwrite a newer draft')
  assert(JSON.stringify(body).includes('Floating original') && JSON.stringify(body).includes('image_url'), 'Retry sends the original text and image')
  const floatingMessages = db.conversationDao.listMessages(service.getConversation(undefined, petId).conversation.id)
  assert.equal(floatingMessages.filter(message => message.role === 'user').length, 1, 'Repeated failure and stop still leave only one user turn')
  const originalSend = floating.webContents.send
  floating.webContents.send = function(channel, payload, ...args) {
    if (channel === 'ai:chatTool') cancel.handler({ sender: floating.webContents }, payload.requestId)
    return originalSend.call(this, channel, payload, ...args)
  }
  await floatingEvaluate(`window.__retryWarnings=0; window.confirm=()=>{ window.__retryWarnings++; return true }; void 0`)
  mode = 'tool'
  await floatingEvaluate(`document.querySelector('.pet-chat-input').requestSubmit()`)
  await wait(() => floatingEvaluate(`Boolean(document.querySelector('[aria-label="重试上一条消息"]'))`))
  mode = 'failed'
  await floatingEvaluate(`document.querySelector('[aria-label="重试上一条消息"]').click()`)
  await wait(() => floatingEvaluate(`document.querySelector('.pet-chat-input__feedback').textContent.includes('Offline fixture') && !document.querySelector('[aria-label="停止生成"]')`))
  assert.equal(await floatingEvaluate(`window.__retryWarnings`), 1)
  await floatingEvaluate(`window.confirm=()=>{ window.__retryWarnings++; return false }; document.querySelector('[aria-label="重试上一条消息"]').click()`)
  assert.equal(await floatingEvaluate(`window.__retryWarnings`), 2, 'Tool warnings survive subsequent failures before a tool call')
  floating.setSize(640, 84)
  await delay(240)
  fs.writeFileSync(path.join(screenshotDirectory, 'floating-retry.png'), (await floating.webContents.capturePage()).toPNG())
  floating.webContents.send = originalSend
  mode = 'pending'; signal = null
  await floatingEvaluate(`document.querySelector('.pet-chat-input').requestSubmit()`)
  await wait(() => Boolean(signal))
  await floatingEvaluate(`document.querySelector('.pet-chat-input__close').click()`)
  await wait(() => signal.aborted)
  floating.destroy()
  // Renderer cancellation can still have queued IPC replies. Keep the isolated
  // connection alive until app.exit below closes the process and its handles.
  console.log('PASS: scoped network cancellation, tool warning, retry without duplicates, partial replies, text/image recovery, new drafts, workbench/floating controls and cleanup')
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1) })
