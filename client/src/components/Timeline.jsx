import { useState, useEffect, useCallback } from 'react'
import { NotePencil, Phone, UsersThree, EnvelopeSimple, Sparkle, Info, Trash } from '@phosphor-icons/react'
import { getActivities, addActivity, deleteActivity, getTasks } from '../api'
import { Panel } from './RecordParts'
import { TaskRow, NewTask } from './TaskParts'

const TYPES = {
  note: { label: 'Note', icon: NotePencil },
  call: { label: 'Call', icon: Phone },
  meeting: { label: 'Meeting', icon: UsersThree },
  email: { label: 'Email', icon: EnvelopeSimple },
  ai: { label: 'AI', icon: Sparkle },
  system: { label: 'Update', icon: Info },
}

const when = (ts) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// Open tasks of one record, plus a quick "add follow-up".
export function RecordTasks({ entityType, entityId, canEdit, showToast, goView }) {
  const [tasks, setTasks] = useState([])
  const load = useCallback(() => {
    getTasks({ entity_type: entityType, entity_id: entityId, status: 'open' }).then(setTasks).catch(() => {})
  }, [entityType, entityId])
  useEffect(() => { load() }, [load])
  return (
    <Panel title={`Tasks (${tasks.length})`}>
      {tasks.length > 0 && (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800 -mt-2 mb-2">
          {tasks.map(t => <TaskRow key={t.id} task={t} showEntity={false} goView={goView} showToast={showToast}
            onChange={(nt, removed) => setTasks(prev => prev.map(x => x.id === (nt?.id || removed) ? nt : x).filter(x => x && !x.done))} />)}
        </ul>
      )}
      {tasks.length === 0 && <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-2">No open tasks.</p>}
      {canEdit && <NewTask compact entityType={entityType} entityId={entityId} showToast={showToast} onCreated={t => setTasks(prev => [...prev, t])} />}
    </Panel>
  )
}

// Notes, calls and meetings you log, plus AI and system events, newest first.
export function RecordTimeline({ entityType, entityId, canEdit, showToast, user, refreshId }) {
  const [items, setItems] = useState([])
  const [type, setType] = useState('note')
  const [body, setBody] = useState('')
  const [saving, setSaving] = useState(false)
  const load = useCallback(() => { getActivities(entityType, entityId).then(setItems).catch(() => {}) }, [entityType, entityId])
  useEffect(() => { load() }, [load, refreshId])

  const save = async (e) => {
    e.preventDefault()
    if (!body.trim()) return
    setSaving(true)
    try {
      await addActivity({ entity_type: entityType, entity_id: entityId, type, body: body.trim() })
      setBody('')
      load()
    } catch (err) { showToast(err.message, true) }
    setSaving(false)
  }
  const remove = async (id) => {
    try { await deleteActivity(id); setItems(prev => prev.filter(x => x.id !== id)) } catch (err) { showToast(err.message, true) }
  }

  return (
    <Panel title="Timeline">
      {canEdit && (
        <form onSubmit={save} className="mb-4 space-y-2">
          <div className="flex gap-1">
            {['note', 'call', 'meeting'].map(t => {
              const Icon = TYPES[t].icon
              return (
                <button type="button" key={t} onClick={() => setType(t)}
                  className={`inline-flex items-center gap-1 px-2.5 h-7 rounded-md text-[11px] font-medium border ${type === t
                    ? 'border-emerald-500 text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/20'
                    : 'border-zinc-200 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300'}`}>
                  <Icon size={12} /> {TYPES[t].label}
                </button>
              )
            })}
          </div>
          <textarea value={body} onChange={e => setBody(e.target.value)} rows={2} dir="auto"
            placeholder={type === 'call' ? 'How did the call go?' : type === 'meeting' ? 'What was agreed?' : 'Write a note…'}
            className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40" />
          <div className="flex justify-end">
            <button type="submit" disabled={saving || !body.trim()}
              className="inline-flex items-center px-3 h-8 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-40">Save</button>
          </div>
        </form>
      )}
      {items.length === 0 ? <p className="text-xs text-zinc-500 dark:text-zinc-400">Nothing yet.</p> : (
        <ol className="space-y-3">
          {items.map(a => {
            const T = TYPES[a.type] || TYPES.note
            const Icon = T.icon
            return (
              <li key={a.id} className="group flex gap-2.5">
                <span className={`mt-0.5 w-6 h-6 rounded-full flex items-center justify-center shrink-0 ${a.type === 'ai' ? 'bg-violet-100 text-violet-600 dark:bg-violet-900/30 dark:text-violet-400' : 'bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400'}`}>
                  <Icon size={12} />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-xs text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap" dir="auto">{a.body}</p>
                  <p className="text-[11px] text-zinc-400 dark:text-zinc-500">{T.label}{a.author ? ` · ${a.author}` : ''} · {when(a.created_at)}</p>
                </div>
                {!a.readonly && ['note', 'call', 'meeting', 'email'].includes(a.type) && (a.account_id === user?.id || user?.role === 'admin') && (
                  <button onClick={() => remove(a.id)} title="Delete" className="opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-red-500 self-start"><Trash size={12} /></button>
                )}
              </li>
            )
          })}
        </ol>
      )}
    </Panel>
  )
}
