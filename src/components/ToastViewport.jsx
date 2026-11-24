import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CircleCheck, CircleAlert, TriangleAlert, Info, X } from 'lucide-react'
import { notify, useToastStore } from '../store/useToastStore'
import { useStore } from '../store/useStore'
import { useT } from '../hooks/useT'
import './ToastViewport.css'

const icons = { success: CircleCheck, error: CircleAlert, warning: TriangleAlert, info: Info }

function Toast({ item }) {
  const t = useT()
  const Icon = icons[item.type]
  const remaining = useRef(item.duration)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const [hidden, setHidden] = useState(document.hidden)
  const paused = hovered || focused || hidden

  useEffect(() => {
    const onVisibility = () => setHidden(document.hidden)
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [])

  useEffect(() => {
    if (!item.duration || paused) return undefined
    const started = Date.now()
    const timer = window.setTimeout(() => notify.dismiss(item.id), remaining.current)
    return () => {
      window.clearTimeout(timer)
      remaining.current = Math.max(0, remaining.current - (Date.now() - started))
    }
  }, [item.id, item.duration, paused])

  return (
    <div
      className={`toast toast--${item.type}`}
      role={item.type === 'error' ? 'alert' : 'status'}
      aria-atomic="true"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false) }}
      style={{ '--toast-duration': `${item.duration}ms`, '--toast-play-state': paused ? 'paused' : 'running' }}
    >
      <span className="toast__icon" aria-hidden="true"><Icon size={20} strokeWidth={1.8} /></span>
      <div className="toast__copy">
        <strong>{t(`notifications.${item.type}`)}</strong>
        <p>{item.message}</p>
      </div>
      <button className="toast__close" type="button" aria-label={t('common.close')} onClick={() => notify.dismiss(item.id)}><X size={16} aria-hidden="true" /></button>
      {item.duration > 0 && <span className="toast__progress" aria-hidden="true" />}
    </div>
  )
}

export default function ToastViewport() {
  const items = useToastStore(state => state.items)
  const animationsEnabled = useStore(state => state.animationsEnabled)
  const t = useT()
  return createPortal(
    <section className="toast-viewport" aria-label={t('notifications.label')} data-motion={animationsEnabled}>
      {items.map(item => <Toast key={item.id} item={item} />)}
    </section>,
    document.body
  )
}
