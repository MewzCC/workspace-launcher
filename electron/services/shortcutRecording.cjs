const { BrowserWindow } = require('electron')
const recording = new WeakSet()
module.exports = {
  set(sender, value) { if (value) recording.add(sender); else recording.delete(sender) },
  active() { const window = BrowserWindow.getFocusedWindow(); return Boolean(window && recording.has(window.webContents)) }
}
