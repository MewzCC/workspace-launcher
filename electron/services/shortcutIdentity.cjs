// Electron accepts modifier aliases and any modifier order for the same binding.
module.exports = function shortcutId(value) {
  const aliases = { control: 'ctrl', commandorcontrol: process.platform === 'darwin' ? 'cmd' : 'ctrl', cmdorctrl: process.platform === 'darwin' ? 'cmd' : 'ctrl', command: 'cmd', option: 'alt', super: process.platform === 'darwin' ? 'cmd' : 'meta', win: 'meta', meta: process.platform === 'darwin' ? 'cmd' : 'meta' }
  return String(value || '').trim().toLowerCase().split('+').map(key => aliases[key.trim()] || key.trim()).sort().join('+')
}
