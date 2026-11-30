import { useCallback, useEffect, useRef, useState } from 'react'
import { aiApi } from '../lib/ipc'

export function useChatRequest() {
  const active = useRef(null)
  const busy = useRef(false)
  const mounted = useRef(true)
  const [chatting, setChatting] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [retryRequest, setRetryRequest] = useState(null)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      if (active.current) aiApi.cancelChat(active.current.id).catch(() => {})
      active.current = null
      busy.current = false
    }
  }, [])

  const run = useCallback(async (request) => {
    if (busy.current) throw new Error('A chat request is already running')
    const attempt = { id: crypto.randomUUID(), partial: '', stopRequested: false }
    active.current = attempt
    busy.current = true
    setChatting(true)
    setStopping(false)
    setRetryRequest(null)
    try {
      const result = await aiApi.chat({ ...request, requestId: attempt.id })
      if (!mounted.current) throw Object.assign(new Error('Chat view closed'), { silent: true })
      return result
    } catch (error) {
      if (!mounted.current || active.current !== attempt) error.silent = true
      else if (error.retryable !== false) {
        setRetryRequest({
          ...request,
          conversationId: error.conversationId || request.conversationId,
          retryMessageId: error.retryMessageId ?? request.retryMessageId,
          hasToolCalls: Boolean(request.hasToolCalls || error.hasToolCalls),
          cancelled: Boolean(error.cancelled)
        })
      }
      error.partialText = attempt.partial
      throw error
    } finally {
      if (active.current === attempt) {
        active.current = null
      }
    }
  }, [])

  const stop = useCallback(async () => {
    const attempt = active.current
    if (!attempt || attempt.stopRequested) return
    attempt.stopRequested = true
    setStopping(true)
    try { await aiApi.cancelChat(attempt.id) }
    catch (error) {
      if (active.current === attempt) {
        attempt.stopRequested = false
        if (mounted.current) setStopping(false)
      }
      throw error
    }
  }, [])

  const acceptDelta = useCallback((payload) => {
    const attempt = active.current
    if (!mounted.current || !attempt || attempt.stopRequested || payload?.requestId !== attempt.id) return false
    attempt.partial += payload.delta || ''
    return true
  }, [])

  const finish = useCallback(() => {
    if (active.current) return
    busy.current = false
    if (mounted.current) { setChatting(false); setStopping(false) }
  }, [])

  return { run, stop, finish, acceptDelta, chatting, stopping, retryRequest, isActive: () => busy.current, isMounted: () => mounted.current }
}
