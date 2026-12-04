// A recreated main window receives its destination after App subscribes to navigation.
const pending = new WeakMap()
const ready = new WeakSet()
module.exports = {
  loading(sender) { ready.delete(sender) },
  request(sender, view) {
    if (!sender || sender.isDestroyed()) return
    if (ready.has(sender)) sender.send('app:navigate', view)
    else pending.set(sender, view)
  },
  ready(sender) {
    if (!sender || sender.isDestroyed()) return
    ready.add(sender)
    const view = pending.get(sender)
    pending.delete(sender)
    if (view && !sender.isDestroyed()) sender.send('app:navigate', view)
  }
}
