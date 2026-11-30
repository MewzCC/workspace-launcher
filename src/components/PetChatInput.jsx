import React, { useEffect, useRef, useState } from 'react'
import { GripVertical, ImagePlus, Monitor, RefreshCw, Send, Square, X } from 'lucide-react'
import { aiApi, petApi } from '../lib/ipc'
import { useChatRequest } from '../hooks/useChatRequest'
import { useT } from '../hooks/useT'
import { MAX_CHAT_IMAGES, clipboardImageFiles, fileToChatImage } from '../lib/chatImages'
import './PetChatInput.css'

const BASE_HEIGHT = 48
const ATTACHMENT_HEIGHT = 106

function PetChatInput() {
  const instanceId = new URLSearchParams(window.location.hash.split('?')[1] || '').get('instance') || undefined
  const t = useT()
  const [draft, setDraft] = useState('')
  const [messages, setMessages] = useState([])
  const [conversation, setConversation] = useState(null)
  const chatRequest = useChatRequest()
  const { chatting, stopping, retryRequest } = chatRequest
  const [retryFeedback, setRetryFeedback] = useState('')
  const [attachments, setAttachments] = useState([])
  const [imageBusy, setImageBusy] = useState(false)
  const [visionEnabled, setVisionEnabled] = useState(false)
  const [dialogOnly, setDialogOnly] = useState(false)
  const inputRef = useRef(null)
  const imageInputRef = useRef(null)
  const streamBufferRef = useRef('')
  const displayRef = useRef('')
  const typeTimerRef = useRef(null)

  const flushTypewriter = () => {
    const chunk = streamBufferRef.current.slice(0, 3)
    if (!chunk) return
    streamBufferRef.current = streamBufferRef.current.slice(3)
    displayRef.current += chunk
    petApi.showBubble(displayRef.current, undefined, instanceId).catch(() => {})
  }

  const startTypewriter = () => {
    if (typeTimerRef.current) return
    typeTimerRef.current = setInterval(flushTypewriter, 80)
  }

  const stopTypewriter = () => {
    if (typeTimerRef.current) clearInterval(typeTimerRef.current)
    typeTimerRef.current = null
    streamBufferRef.current = ''
  }

  const close = () => {
    chatRequest.stop().catch(() => {})
    stopTypewriter()
    displayRef.current = ''
    setAttachments([])
    petApi.setChatOpen(false, instanceId).catch(() => {})
  }

  useEffect(() => {
    inputRef.current?.focus()
    const loadConversation = (id) => aiApi.getConversation(id, instanceId).then((result) => {
      setConversation(result.conversation)
      setMessages(result.messages || [])
    }).catch(() => {})
    loadConversation()
    const updateMode = config => setDialogOnly(Boolean(config.settings.dialogOnly || config.settings.avatarVisible === false))
    petApi.getConfig(instanceId).then(updateMode).catch(() => {})
    const unsubscribeConfig = petApi.onConfigChanged(updateMode)
    aiApi.getConfig(instanceId)
      .then((config) => setVisionEnabled(config?.visionEnabled !== false))
      .catch(() => setVisionEnabled(false))
    const unsubscribe = aiApi.onConversationChanged((payload) => {
      if (!chatRequest.isActive() && (!payload?.petModelId || payload.petModelId === instanceId)) loadConversation(payload?.conversationId)
    })
    const unsubscribeDelta = typeof aiApi.onChatDelta === 'function'
      ? aiApi.onChatDelta((payload) => {
          if (!chatRequest.acceptDelta(payload)) return
          const { delta } = payload
          if (!delta) return
          streamBufferRef.current += delta
          startTypewriter()
        })
      : () => {}
    const handleKeyDown = (event) => { if (event.key === 'Escape') close() }
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      unsubscribe()
      unsubscribeConfig()
      unsubscribeDelta()
      window.removeEventListener('keydown', handleKeyDown)
      stopTypewriter()
    }
  }, [])

  // 有附件时临时增高浮窗，发送或移除后恢复默认高度。
  useEffect(() => {
    petApi.setChatHeight((attachments.length ? ATTACHMENT_HEIGHT : BASE_HEIGHT) + (retryRequest ? 36 : 0), instanceId).catch(() => {})
  }, [attachments.length, retryRequest])

  const appendImages = async (files) => {
    const list = Array.from(files || []).slice(0, MAX_CHAT_IMAGES - attachments.length)
    if (!list.length || imageBusy) return
    setImageBusy(true)
    try {
      const next = []
      for (const file of list) {
        const dataUrl = await fileToChatImage(file)
        if (dataUrl) next.push(dataUrl)
      }
      if (next.length) setAttachments((items) => [...items, ...next].slice(0, MAX_CHAT_IMAGES))
    } catch (error) {
      petApi.showBubble(error.message || String(error), undefined, instanceId).catch(() => {})
    } finally {
      setImageBusy(false)
    }
  }

  const handlePasteImages = (event) => {
    if (!visionEnabled) return
    const files = clipboardImageFiles(event)
    if (!files.length) return
    event.preventDefault()
    appendImages(files).catch(() => {})
  }

  const captureScreen = async () => {
    if (!visionEnabled || imageBusy || attachments.length >= MAX_CHAT_IMAGES) return
    setImageBusy(true)
    try {
      const result = await aiApi.captureScreen()
      if (result?.dataUrl) setAttachments((items) => [...items, result.dataUrl].slice(0, MAX_CHAT_IMAGES))
    } catch (error) {
      petApi.showBubble(error.message, undefined, instanceId).catch(() => {})
    } finally {
      setImageBusy(false)
    }
  }

  const stopChat = () => {
    stopTypewriter()
    chatRequest.stop().catch(error => petApi.showBubble(error.message, undefined, instanceId).catch(() => {}))
  }

  const retryChat = () => {
    if (!retryRequest || chatting) return
    if (retryRequest.hasToolCalls && !window.confirm(t('petCenter.retryToolWarning'))) return
    send(undefined, retryRequest)
  }

  const send = async (event, retry = null) => {
    event?.preventDefault()
    const request = retry || { conversationId: conversation?.id, content: draft.trim(), images: [...attachments], petModelId: instanceId }
    const { content, images = [] } = request
    if ((!content && images.length === 0) || chatRequest.isActive() || imageBusy) return
    setDraft(value => !retry || value === content ? '' : value)
    setAttachments(value => !retry || (value.length === images.length && value.every((image, index) => image === images[index])) ? [] : value)
    setRetryFeedback('')
    stopTypewriter()
    displayRef.current = ''
    petApi.performAction({ state: 'working', duration: 12000 }, instanceId)
    petApi.showBubble(t('petCenter.bubbleThinking'), undefined, instanceId).catch(() => {})
    try {
      const result = await chatRequest.run(request)
      stopTypewriter()
      displayRef.current = ''
      const snapshot = await aiApi.getConversation(result.conversation.id, instanceId).catch(() => null)
      if (!chatRequest.isMounted()) return
      setConversation(snapshot?.conversation || result.conversation)
      if (snapshot) setMessages(snapshot.messages || [])
      petApi.performAction({ state: 'wave', duration: 1800 }, instanceId)
      if (result.text) await petApi.showBubble(result.text, undefined, instanceId).catch(() => {})
    } catch (error) {
      stopTypewriter()
      if (error.silent || !chatRequest.isMounted()) return
      if (error.conversationId) setConversation(value => ({ ...value, id: error.conversationId }))
      setDraft(value => value || content)
      setAttachments(value => value.length ? value : images)
      const message = error.cancelled ? t('petCenter.chatStopped') : t('petCenter.aiConnectFailed', { message: error.message })
      setRetryFeedback(message)
      petApi.performAction({ state: error.cancelled ? 'idle' : 'failed', duration: 2200 }, instanceId)
      await petApi.showBubble(error.partialText || message, undefined, instanceId).catch(() => {})
    } finally {
      chatRequest.finish()
      if (chatRequest.isMounted()) inputRef.current?.focus()
    }
  }

  return (
    <form className="pet-chat-input" onSubmit={send}>
      {retryRequest && <div className="pet-chat-input__feedback" data-tone={retryRequest.cancelled ? 'info' : 'error'} role={retryRequest.cancelled ? 'status' : 'alert'}><span title={retryFeedback}>{retryFeedback}</span><button type="button" disabled={chatting || imageBusy} onClick={retryChat} aria-label={t('petCenter.retryMessage')}><RefreshCw size={12} />{t('petCenter.retry')}</button></div>}
      {attachments.length > 0 && (
        <div className="pet-chat-input__attachments">
          {attachments.map((url, index) => (
            <div className="pet-chat-input__attachment" key={index}>
              <img src={url} alt="" />
              <button
                type="button"
                onClick={() => setAttachments((items) => items.filter((_, itemIndex) => itemIndex !== index))}
                aria-label={t('petCenter.removeImage')}
              >
                <X size={10} />
              </button>
            </div>
          ))}
        </div>
      )}
      <div className="pet-chat-input__row">
        {dialogOnly && (
          <button
            className="pet-chat-input__drag"
            type="button"
            title={t('petCenter.moveDesktopChat')}
            aria-label={t('petCenter.moveDesktopChat')}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              petApi.dragStart(instanceId)
            }}
            onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) petApi.dragMove(instanceId) }}
            onPointerUp={(event) => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId) }}
            onLostPointerCapture={() => petApi.dragEnd(instanceId)}
            onKeyDown={(event) => {
              const direction = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key]
              if (!direction) return
              event.preventDefault()
              petApi.getConfig(instanceId).then(config => {
                const position = config.settings.position || { x: window.screenX + window.outerWidth / 2 - config.settings.dimensions.width / 2, y: window.screenY }
                const step = event.shiftKey ? 30 : 10
                petApi.move(position.x + direction[0] * step, position.y + direction[1] * step, instanceId)
                petApi.savePosition(instanceId)
              }).catch(() => {})
            }}
          >
            <GripVertical size={16} aria-hidden="true" />
          </button>
        )}
        {visionEnabled && (
          <>
            <button
              className="pet-chat-input__tool"
              type="button"
              onClick={() => imageInputRef.current?.click()}
              disabled={chatting || imageBusy || attachments.length >= MAX_CHAT_IMAGES}
              title={t('petCenter.attachImage')}
              aria-label={t('petCenter.attachImage')}
            >
              <ImagePlus size={14} />
            </button>
            <button
              className="pet-chat-input__tool"
              type="button"
              onClick={captureScreen}
              disabled={chatting || imageBusy || attachments.length >= MAX_CHAT_IMAGES}
              title={t('petCenter.captureScreen')}
              aria-label={t('petCenter.captureScreen')}
            >
              <Monitor size={14} />
            </button>
          </>
        )}
        <input
          ref={inputRef}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onPaste={handlePasteImages}
          placeholder={t('petCenter.desktopChatPlaceholder')}
          aria-label={t('petCenter.desktopChatPlaceholder')}
          maxLength={1000}
        />
        {chatting
          ? <button className="pet-chat-input__stop" type="button" disabled={stopping} onClick={stopChat} aria-label={t('petCenter.stopGeneration')} title={t(stopping ? 'petCenter.stopping' : 'petCenter.stopGeneration')}><Square size={15} /></button>
          : <button className="pet-chat-input__send" type="submit" disabled={(!draft.trim() && attachments.length === 0) || imageBusy} aria-label={t('petCenter.send')}><Send size={15} /></button>}
        <button className="pet-chat-input__close" type="button" onClick={close} aria-label={t('common.close')}>
          <X size={14} />
        </button>
      </div>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(event) => {
          appendImages(event.target.files).catch(() => {})
          event.target.value = ''
        }}
      />
    </form>
  )
}

export default PetChatInput
