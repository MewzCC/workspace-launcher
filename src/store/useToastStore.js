import { create } from 'zustand'

export const useToastStore = create(() => ({ items: [] }))

let sequence = 0
const durations = { success: 4500, info: 4500, warning: 7000, error: 0 }

function show(type, message, { duration = durations[type] } = {}) {
  if (!message) return
  const item = { id: ++sequence, type, message: String(message), duration }
  useToastStore.setState(({ items }) => ({
    items: [...items.filter(existing => existing.type !== type || existing.message !== item.message), item].slice(-4)
  }))
  return item.id
}

export const notify = {
  success: (message, options) => show('success', message, options),
  error: (message, options) => show('error', message, options),
  warning: (message, options) => show('warning', message, options),
  info: (message, options) => show('info', message, options),
  dismiss: (id) => useToastStore.setState(({ items }) => ({ items: items.filter(item => item.id !== id) }))
}
