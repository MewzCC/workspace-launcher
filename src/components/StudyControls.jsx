import { useRef, useState } from 'react'
import { Pause, Play, SkipForward } from 'lucide-react'
import { petApi } from '../lib/ipc'
import { useT } from '../hooks/useT'
import './StudyControls.css'

export const STUDY_ACTIONS = ['reviewAgain', 'reviewHard', 'reviewGood', 'reviewEasy', 'next', 'togglePause', 'quickAdd', 'switchMode']

export default function StudyControls({ instanceId, runtime, compact = false }) {
  const t = useT()
  const busyRef = useRef(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState(null)
  const perform = async action => {
    if (busyRef.current) return
    busyRef.current = true; setBusy(true)
    const card = runtime?.current
    try {
      const result = await petApi.studyAction(action, instanceId, action.startsWith('review') ? runtime?.token : undefined)
      setFeedback(result.success
        ? { text: action.startsWith('review') ? t(compact ? 'petStudy.feedbackRecordedCompact' : 'petStudy.feedbackRecorded', { term: card?.term || '', rating: t(`petStudy.action_${action}`) }) : '', tone: 'success' }
        : { text: t(result.reason === 'stale' ? 'petStudy.feedbackStale' : 'petStudy.carouselInactive'), tone: 'info' })
    } catch (error) { setFeedback({ text: error.message, tone: 'error' }) }
    finally { busyRef.current = false; setBusy(false) }
  }
  return <div className={`study-controls ${compact ? 'study-controls--compact' : ''}`}>
    <div className="study-controls__ratings">
      {STUDY_ACTIONS.slice(0, 4).map((action, index) => <button key={action} type="button" data-rating={index+1} disabled={busy || !runtime?.active || !runtime?.current || !runtime?.token} onClick={() => perform(action)} title={t(`petStudy.rating${['Again', 'Hard', 'Good', 'Easy'][index]}`)} aria-label={t(`petStudy.action_${action}`)}>{t(compact ? `petStudy.rating${['Again', 'Hard', 'Good', 'Easy'][index]}Short` : `petStudy.action_${action}`)}</button>)}
    </div>
    <div className="study-controls__transport">
      <button type="button" disabled={busy || !runtime?.active} onClick={() => perform('next')}><SkipForward size={13} />{t('petStudy.action_next')}</button>
      <button type="button" disabled={busy || !runtime?.active} onClick={() => perform('togglePause')}>{runtime?.paused ? <Play size={13} /> : <Pause size={13} />}{t(runtime?.paused ? 'petStudy.resumeCarousel' : 'petStudy.pauseCarousel')}</button>
    </div>
    <p className="study-controls__feedback" data-tone={feedback?.tone} role="status" aria-live="polite">{feedback?.text || ''}</p>
  </div>
}
