import { useEffect, useRef, useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { shortcutApi } from '../lib/ipc'
import { useT } from '../hooks/useT'
import ShortcutInput from './ShortcutInput'
import { SHORTCUT_EVENT_GROUPS, STUDY_SHORTCUT_EVENTS } from '../lib/shortcutEvents'
import GlowButton from './ui/GlowButton'

export default function CustomShortcutEditor({ initialItems, models, workspaces }) {
  const t = useT()
  const [items, setItems] = useState(initialItems || [])
  const itemsRef = useRef(items)
  const [status, setStatus] = useState({ type: 'idle', message: '' })
  const version = useRef(0)
  const queue = useRef(Promise.resolve())
  useEffect(() => () => { version.current += 1 }, [])
  const save = next => {
    itemsRef.current = next; setItems(next)
    const request = ++version.current
    setStatus({ type: 'checking', message: t('workspaces.shortcutChecking') })
    queue.current = queue.current.catch(() => {}).then(() => shortcutApi.setCustom(next))
      .then(() => { if (version.current === request) setStatus({ type: 'valid', message: t('shortcutSettings.saved') }) })
      .catch(error => { if (version.current === request) setStatus({ type: 'error', message: error.message }) })
  }
  const update = (id, patch) => save(itemsRef.current.map(item => item.id === id ? { ...item, ...patch } : item))
  const label = action => t(STUDY_SHORTCUT_EVENTS.includes(action) ? `petStudy.action_${action}` : `shortcutSettings.event_${action}`)
  return <div className="custom-shortcut-editor">
    <div className="shortcut-settings__group-title"><h3>{t('shortcutSettings.customTitle')}</h3><GlowButton variant="ghost" size="sm" disabled={items.length >= 32} onClick={() => save([...itemsRef.current, { id: crypto.randomUUID(), action: 'toggleMainWindow', accelerator: '', targetId: '' }])}><Plus size={14} />{t('shortcutSettings.addCustom')}</GlowButton></div>
    <p className="shortcut-settings__intro">{t('shortcutSettings.customHint')}</p>
    {items.map((item, index) => <div className="custom-shortcut-editor__row" key={item.id}>
      <div className="custom-shortcut-editor__event">
        <select aria-label={t('shortcutSettings.selectEvent', { index: index+1 })} value={item.action} onChange={event => update(item.id, { action: event.target.value, targetId: '' })}>{SHORTCUT_EVENT_GROUPS.map(([group, actions]) => <optgroup key={group} label={t(`shortcutSettings.group_${group}`)}>{actions.map(action => <option key={action} value={action}>{label(action)}</option>)}</optgroup>)}</select>
        {STUDY_SHORTCUT_EVENTS.includes(item.action) && <select aria-label={t('shortcutSettings.customPet', { index: index+1 })} value={item.targetId || ''} onChange={event => update(item.id, { targetId: event.target.value })}><option value="">{t('shortcutSettings.currentStudyPet')}</option>{models.map(model => <option key={model.id} value={model.id}>{model.displayName}</option>)}</select>}
        {item.action === 'launchWorkspace' && <select aria-label={t('shortcutSettings.customWorkspace', { index: index+1 })} value={item.targetId || ''} onChange={event => update(item.id, { targetId: event.target.value })}><option value="">{t('shortcutSettings.chooseWorkspace')}</option>{workspaces.map(workspace => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select>}
      </div>
      <ShortcutInput value={item.accelerator} onChange={accelerator => update(item.id, { accelerator })} ariaLabel={t('shortcutSettings.customCombination', { index: index+1 })} hint="" />
      <button type="button" className="custom-shortcut-editor__delete" aria-label={t('shortcutSettings.deleteCustom', { index: index+1 })} onClick={() => save(itemsRef.current.filter(value => value.id !== item.id))}><Trash2 size={16} /></button>
    </div>)}
    {!items.length && <p className="shortcut-settings__intro">{t('shortcutSettings.customEmpty')}</p>}
    <p className="custom-shortcut-editor__status" data-tone={status.type} role={status.type === 'error' ? 'alert' : 'status'}>{status.message}</p>
  </div>
}
