import { useEffect, useRef, useState } from 'react'
import { Keyboard, Monitor } from 'lucide-react'
import { petApi, shortcutApi, workspaceApi } from '../lib/ipc'
import { useT } from '../hooks/useT'
import { useStore } from '../store/useStore'
import { notify } from '../store/useToastStore'
import ShortcutInput from './ShortcutInput'
import GlowButton from './ui/GlowButton'
import './ShortcutSettings.css'
import CustomShortcutEditor from './CustomShortcutEditor'

function ShortcutRow({ title, description, value, onSave, initialError = '', className = '' }) {
  const t = useT()
  const [draft, setDraft] = useState(value || '')
  const [result, setResult] = useState({ status: initialError ? 'error' : 'idle', message: initialError })
  const version = useRef(0)
  const queue = useRef(Promise.resolve())
  useEffect(() => () => { version.current += 1 }, [])
  const change = next => {
    const request = ++version.current
    setDraft(next)
    setResult({ status: 'checking', message: t('workspaces.shortcutChecking') })
    // Serialize recordings so a slow validation cannot overwrite the last choice.
    queue.current = queue.current.catch(() => {}).then(() => onSave(next)).then(() => {
      if (request === version.current) setResult({ status: 'valid', message: t(next ? 'shortcutSettings.saved' : 'shortcutSettings.cleared') })
    }).catch(error => {
      if (request === version.current) setResult({ status: 'error', message: error.message })
    })
  }
  return <div className={`shortcut-settings__row ${className}`}>
    <div className="shortcut-settings__label"><strong>{title}</strong><p>{description}</p></div>
    <ShortcutInput value={draft} onChange={change} validationStatus={result.status} validationMessage={result.message} ariaLabel={title} hint="" />
  </div>
}

export default function ShortcutSettings({ instanceId, models }) {
  const t = useT()
  const setWorkspaces = useStore(state => state.setWorkspaces)
  const [data, setData] = useState(null)
  const [loadError, setLoadError] = useState('')
  const [studyPet, setStudyPet] = useState(instanceId)
  const [study, setStudy] = useState(null)
  const [studyError, setStudyError] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([petApi.getConfig(instanceId), workspaceApi.list(), shortcutApi.status(), shortcutApi.getCustom()]).then(([config, workspaces, statuses, custom]) => {
      if (active) setData({ visibility: config.settings.visibilityShortcut, workspaces, statuses, custom })
    }).catch(error => { if (active) setLoadError(error.message) })
    return () => { active = false }
  }, [instanceId])
  useEffect(() => {
    let active = true
    setStudy(null)
    setStudyError('')
    petApi.studyGet(studyPet).then(result => { if (active) setStudy(result.settings) })
      .catch(error => { if (active) setStudyError(error.message) })
    return () => { active = false }
  }, [studyPet])

  const saveStudy = async (kind, accelerator) => {
    await petApi.studyUpdateSettings({ [kind === 'quickAdd' ? 'quickAddShortcut' : 'modeSwitchShortcut']: accelerator }, studyPet)
  }
  const saveWorkspace = async (id, accelerator) => {
    await shortcutApi.update(id, accelerator)
    setWorkspaces(await workspaceApi.list())
  }
  if (loadError) return <div className="pet-settings-card" role="alert">{loadError}</div>
  if (!data) return <div className="pet-settings-card" role="status">{t('shortcutSettings.loading')}</div>
  return <div className="shortcut-settings">
    <section className="pet-settings-card">
      <div className="pet-section-title"><div><span>SHORTCUTS</span><h2>{t('shortcutSettings.title')}</h2></div><Keyboard size={20} /></div>
      <p className="shortcut-settings__intro">{t('shortcutSettings.description')}</p>
      <div className="shortcut-settings__group-title"><h3>{t('shortcutSettings.global')}</h3><GlowButton variant="ghost" size="sm" onClick={() => petApi.toggleVisibility().catch(error => notify.error(error.message))}><Monitor size={15} />{t('petCenter.toggleDesktopDialogs')}</GlowButton></div>
      <ShortcutRow className="pet-visibility-shortcut" title={t('petCenter.visibilityShortcut')} description={t('petCenter.visibilityShortcutDesc')} value={data.visibility?.accelerator} onSave={petApi.setVisibilityShortcut} initialError={data.visibility?.accelerator && !data.visibility.registered ? t('petCenter.visibilityShortcutUnavailable') : ''} />
    </section>
    <section className="pet-settings-card shortcut-settings__study">
      <div className="shortcut-settings__group-title"><h3>{t('shortcutSettings.study')}</h3><label>{t('shortcutSettings.pet')}<select aria-label={t('shortcutSettings.pet')} value={studyPet} onChange={event => setStudyPet(event.target.value)}>{models.map(model => <option key={model.id} value={model.id}>{model.displayName}</option>)}</select></label></div>
      <p className="shortcut-settings__intro">{t('shortcutSettings.studyScope')}</p>
      {studyError && <p role="alert">{studyError}</p>}
      {!study && !studyError && <p role="status">{t('shortcutSettings.loading')}</p>}
      {study && <div key={studyPet}>
        <ShortcutRow title={t('petStudy.shortcut')} description={t('petStudy.shortcutHint')} value={study.quickAddShortcut} onSave={value => saveStudy('quickAdd', value)} />
        <ShortcutRow title={t('petStudy.modeSwitchShortcut')} description={t('petStudy.modeSwitchHint')} value={study.modeSwitchShortcut} onSave={value => saveStudy('modeSwitch', value)} />
      </div>}
    </section>
    <section className="pet-settings-card shortcut-settings__workspaces">
      <div className="shortcut-settings__group-title"><h3>{t('shortcutSettings.workspaces')}</h3></div>
      {data.workspaces.length === 0 && <p className="shortcut-settings__intro">{t('shortcutSettings.noWorkspaces')}</p>}
      {data.workspaces.map(workspace => <ShortcutRow key={workspace.id} title={workspace.name} description={t('shortcutSettings.launchWorkspace')} value={workspace.shortcut} onSave={value => saveWorkspace(workspace.id, value)} initialError={workspace.shortcut && !data.statuses.find(status => status.workspaceId === workspace.id)?.registered ? t('petCenter.visibilityShortcutUnavailable') : ''} />)}
    </section>
    <section className="pet-settings-card shortcut-settings__custom">
      <CustomShortcutEditor initialItems={data.custom} models={models} workspaces={data.workspaces} />
    </section>
  </div>
}
