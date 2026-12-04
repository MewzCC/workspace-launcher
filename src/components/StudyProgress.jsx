import { useEffect, useState } from 'react'
import { Activity } from 'lucide-react'
import { useT } from '../hooks/useT'
import StudyControls from './StudyControls'
import './StudyProgress.css'

const RATING_KEYS = ['Again', 'Hard', 'Good', 'Easy']
export default function StudyProgress({ instanceId, data }) {
  const t = useT()
  const [now, setNow] = useState(Date.now())
  useEffect(() => { setNow(Date.now()) }, [data.runtime?.nextAt])
  useEffect(() => {
    if (!data.runtime?.active || data.runtime.paused) return undefined
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [data.runtime?.active, data.runtime?.paused])
  const progress = data.progress || { days: [], total: 0, mastered: 0, new: 0, learning: 0, masteryPercent: 0 }
  const state = data.runtime
  const max = Math.max(1, ...progress.days.map(day => day.total))
  const stateLabel = !state?.active ? t('petStudy.carouselInactive') : state.paused ? t('petStudy.carouselPaused') : t('petStudy.carouselRunning')
  return <section className="study-progress" aria-label={t('petStudy.progressTitle')}>
    <div className="study-progress__heading"><strong><Activity size={16} />{t('petStudy.progressTitle')}</strong><span className="study-progress__status" data-active={state?.active && !state.paused}>{stateLabel}</span></div>
    <div className="study-progress__mastery"><strong>{progress.masteryPercent}%</strong><span>{t('petStudy.masterySummary', { mastered: progress.mastered, total: progress.total })}</span><span>{t('petStudy.dueSummary', { count: data.stats.due })}</span></div>
    <div className="study-progress__meter" role="img" aria-label={t('petStudy.masterySummary', { mastered: progress.mastered, total: progress.total })}>
      {[['mastered', 'mastered'], ['learning', 'learning'], ['new', 'new']].map(([key, tone]) => <span key={key} data-state={tone} style={{ width: `${progress.total ? progress[key] / progress.total * 100 : 0}%` }} />)}
    </div>
    <div className="study-progress__states">{['mastered', 'learning', 'new'].map(key => <span key={key} data-state={key}>{t(`petStudy.progress_${key}`)} <b>{progress[key]}</b></span>)}</div>
    <div className="study-progress__chart-heading"><span>{t('petStudy.recentReviews')}</span><span>{t('petStudy.reviewCountUnit')}</span></div>
    <svg className="study-progress__chart" viewBox="0 0 420 112" role="img" aria-label={t('petStudy.recentReviews')}>
      <line x1="8" x2="412" y1="87" y2="87" className="study-progress__baseline" />
      {progress.days.map((day, index) => {
        let height = 0
        const description = `${day.date} · ${day.total} · ${day.ratings.map((count, rating) => `${t(`petStudy.rating${RATING_KEYS[rating]}`)} ${count}`).join(' / ')}`
        return <g key={day.date}><title>{description}</title>
          {day.ratings.map((count, rating) => {
            const size = count / max * 65; height += size
            return <rect key={rating} x={index*58+21} y={87-height} width="31" height={size} data-rating={rating+1} />
          })}
          <text x={index*58+37} y={82-height} textAnchor="middle">{day.total}</text>
          <text x={index*58+37} y="107" textAnchor="middle">{day.date.slice(5).replace('-', '/')}</text>
        </g>
      })}
    </svg>
    <div className="study-progress__legend">{RATING_KEYS.map((key, index) => <span key={key} data-rating={index+1}>{t(`petStudy.rating${key}Short`)}</span>)}</div>
    <div className="study-progress__current">
      <div className="study-progress__current-head"><span>{t('petStudy.currentCarousel')}</span><span>{state?.active && !state.paused && state.nextAt ? t('petStudy.nextIn', { seconds: Math.max(0, Math.ceil((state.nextAt-now)/1000)) }) : ''}</span></div>
      <strong>{state?.current?.term || t('petStudy.noCurrentWord')}</strong>
      {state?.current?.meaning && <p>{state.current.meaning}</p>}
      <StudyControls instanceId={instanceId} runtime={state} />
    </div>
  </section>
}
