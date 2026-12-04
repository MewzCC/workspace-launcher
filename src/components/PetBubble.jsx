import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GripVertical, RotateCcw } from 'lucide-react'
import { useT } from '../hooks/useT'
import { petApi } from '../lib/ipc'
import { renderMarkdown } from '../lib/markdown'
import './PetBubble.css'
import StudyControls from './StudyControls'

function PetBubble() {
  const t = useT()
  const instanceId = new URLSearchParams(window.location.hash.split('?')[1] || '').get('instance') || undefined
  const [payload, setPayload] = useState(null)
  const [placement, setPlacement] = useState('top')
  const [studyRuntime, setStudyRuntime] = useState(null)
  const studyVersion = useRef(0)
  const bubbleRef = useRef(null)
  const contentRef = useRef(null)
  const stickToBottomRef = useRef(true)
  const reportedSizeRef = useRef('')

  useEffect(() => {
    const unsubscribeContent = petApi.onBubbleContent(setPayload)
    const unsubscribePlacement = petApi.onBubblePlacement(setPlacement)
    const unsubscribeStudy = petApi.onStudyChanged(state => { if (state.petModelId === instanceId) { studyVersion.current += 1; setStudyRuntime(state.runtime) } })
    return () => {
      unsubscribeContent()
      unsubscribePlacement()
      unsubscribeStudy()
    }
  }, [instanceId])

  useEffect(() => {
    if (!payload?.study) return undefined
    let active = true
    const version = studyVersion.current
    petApi.studyGet(instanceId).then(state => { if (active && studyVersion.current === version) setStudyRuntime(state.runtime) }).catch(() => {})
    return () => { active = false }
  }, [instanceId, payload?.study?.token])

  useLayoutEffect(() => {
    if (!payload || !bubbleRef.current) return
    let cancelled = false
    const report = () => {
      const element = bubbleRef.current
      if (cancelled || !element) return
      // offsetWidth/offsetHeight 不受入场 scale 动画影响，也不会把 BrowserWindow
      // 当前的透明画布高度计入内容尺寸，避免“测量 → 扩窗 → 再测量”的反馈循环。
      const width = Math.ceil(element.offsetWidth + 12)
      const height = Math.ceil(element.offsetHeight + 12)
      const signature = `${width}x${height}`
      if (reportedSizeRef.current === signature) return
      reportedSizeRef.current = signature
      petApi.reportBubbleSize({ width, height }, instanceId)
    }
    const frame = requestAnimationFrame(report)
    const observer = new ResizeObserver(report)
    observer.observe(bubbleRef.current)
    document.fonts?.ready?.then(report).catch(() => {})
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [instanceId, payload])

  useLayoutEffect(() => {
    if (contentRef.current && payload?.study) contentRef.current.scrollTop = 0
    else if (contentRef.current && stickToBottomRef.current) contentRef.current.scrollTop = contentRef.current.scrollHeight
  }, [payload])

  if (!payload) return null
  return (
    <div ref={bubbleRef} className={`pet-floating-bubble pet-floating-bubble--${placement} ${payload.study ? 'pet-floating-bubble--study' : ''}`} style={{ '--pet-bubble-width': `${payload.width || 336}px`, '--pet-bubble-max-height': `${payload.study ? Math.max(180, payload.maxHeight || 400) : payload.maxHeight || 400}px` }}>
      <div className="pet-floating-bubble__toolbar">
        <button type="button" className="pet-floating-bubble__drag" title={t('petCenter.moveBubbleHint')} aria-label={t('petCenter.moveBubble')}
          onPointerDown={event => {
            if (event.button !== 0) return
            event.preventDefault()
            event.currentTarget.focus()
            event.currentTarget.setPointerCapture(event.pointerId)
            petApi.bubbleDragStart(instanceId)
          }}
          onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) petApi.bubbleDragMove(instanceId) }}
          onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
          onLostPointerCapture={() => petApi.bubbleDragEnd(instanceId)}
          onKeyDown={event => {
            const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
            if (!direction) return
            event.preventDefault()
            const step = event.shiftKey ? 30 : 10
            petApi.bubbleNudge({ x: direction[0] * step, y: direction[1] * step }, instanceId)
          }}
        ><GripVertical size={14} aria-hidden="true" /><span>{t('petCenter.moveBubble')}</span></button>
        <button type="button" className="pet-floating-bubble__reset" title={t('petCenter.resetBubblePosition')} aria-label={t('petCenter.resetBubblePosition')} onClick={() => petApi.resetBubblePosition(instanceId).catch(() => {})}><RotateCcw size={13} aria-hidden="true" /></button>
      </div>
      <div
        ref={contentRef}
        className="md-render pet-bubble-md"
        onScroll={(event) => { const node = event.currentTarget; stickToBottomRef.current = node.scrollHeight - node.clientHeight - node.scrollTop < 8 }}
        dangerouslySetInnerHTML={{ __html: renderMarkdown(payload.text) }}
      />
      {payload.study && <StudyControls compact instanceId={instanceId} runtime={{ ...studyRuntime, current: studyRuntime?.token === payload.study.token ? studyRuntime.current : null, token: payload.study.token }} />}
    </div>
  )
}

export default PetBubble
