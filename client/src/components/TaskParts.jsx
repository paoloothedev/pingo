import { useState } from 'react'
import { CheckCircle, Circle, Trash, Plus } from '@phosphor-icons/react'
import { createTask, updateTask, deleteTask } from '../api'

const DAY = 24 * 3600 * 1000

export function dueText(ts) {
  if (!ts) return 'No date'
  const d = new Date(ts)
  const start = new Date(); start.setHours(0, 0, 0, 0)
  const diff = Math.floor((d - start) / DAY)
  const time = d.getHours() || d.getMinutes() ? ` ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })}` : ''
  if (diff === 0) return 'Today' + time
  if (diff === 1) return 'Tomorrow' + time
  if (diff === -1) return 'Yesterday' + time
  return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }) + time
}

const PRIORITY_DOT = { high: 'bg-red-500', normal: 'bg-zinc-300 dark:bg-zinc-600', low: 'bg-zinc-200 dark:bg-zinc-700' }
const SOURCE_LABEL = { ai: 'AI', sequence: 'Sequence', manual: '' }

// One task row: tick to complete, link to its record, delete.
export function TaskRow({ task, onChange, goView, showToast, showEntity = true }) {
  const overdue = !task.done && task.due_at && task.due_at < Date.now()
  const toggle = async () => {
    try { onChange(await updateTask(task.id, { done: !task.done })) } catch (err) { showToast?.(err.message, true) }
  }
  const remove = async () => {
    try { await deleteTask(task.id); onChange(null, task.id) } catch (err) { showToast?.(err.message, true) }
  }
  const link = { contact: 'contact', company: 'company', deal: 'deals' }[task.entity_type]
  return (
    <li className="group flex items-start gap-2.5 py-2">
      <button onClick={toggle} title={task.done ? 'Mark as not done' : 'Mark as done'} className="mt-0.5 text-zinc-400 hover:text-emerald-500 shrink-0">
        {task.done ? <CheckCircle size={16} weight="fill" className="text-emerald-500" /> : <Circle size={16} />}
      </button>
      <div className="min-w-0 flex-1">
        <p className={`text-xs ${task.done ? 'line-through text-zinc-400' : 'text-zinc-900 dark:text-zinc-100'}`} dir="auto">
          <span className={`inline-block w-1.5 h-1.5 rounded-full mr-1.5 align-middle ${PRIORITY_DOT[task.priority] || PRIORITY_DOT.normal}`} title={`${task.priority} priority`} />
          {task.title}
        </p>
        <p className="text-[11px] text-zinc-500 dark:text-zinc-400 flex flex-wrap gap-x-2">
          <span className={overdue ? 'text-red-600 dark:text-red-400 font-medium' : ''}>{task.done ? `Done ${dueText(task.done_at)}` : dueText(task.due_at)}</span>
          {showEntity && task.entity_name && (link && goView
            ? <button onClick={() => goView(link === 'deals' ? 'deals' : `${link}/${task.entity_id}`)} className="hover:text-emerald-600 dark:hover:text-emerald-400 truncate max-w-[200px]" dir="auto">{task.entity_name}</button>
            : <span dir="auto">{task.entity_name}</span>)}
          {SOURCE_LABEL[task.source] && <span className="text-violet-600 dark:text-violet-400">{SOURCE_LABEL[task.source]}</span>}
        </p>
        {task.notes && <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5 whitespace-pre-wrap" dir="auto">{task.notes}</p>}
      </div>
      <button onClick={remove} title="Delete" className="opacity-0 group-hover:opacity-100 text-zinc-400 hover:text-red-500 shrink-0"><Trash size={13} /></button>
    </li>
  )
}

// The browser interprets the selected date and time in the user’s local timezone.
const dateToTs = (date, time) => date ? new Date(`${date}T${time || '09:00'}`).getTime() : null
const tsToDate = (ts) => { const d = new Date(ts); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}` }

export function NewTask({ entityType, entityId, onCreated, showToast, compact = false }) {
  const [title, setTitle] = useState('')
  const [due, setDue] = useState(() => tsToDate(Date.now() + DAY))
  const [dueTime, setDueTime] = useState('09:00')
  const [priority, setPriority] = useState('normal')
  const [saving, setSaving] = useState(false)
  const submit = async (e) => {
    e.preventDefault()
    if (!title.trim()) return
    setSaving(true)
    try {
      const t = await createTask({ title: title.trim(), due_at: dateToTs(due, dueTime), priority, ...(entityType ? { entity_type: entityType, entity_id: entityId } : {}) })
      setTitle('')
      onCreated(t)
    } catch (err) { showToast?.(err.message, true) }
    setSaving(false)
  }
  const input = 'h-8 px-2.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40'
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
      <input value={title} onChange={e => setTitle(e.target.value)} placeholder={compact ? 'Follow-up task…' : 'What needs doing?'} className={`${input} flex-1 min-w-[160px]`} dir="auto" />
      <input type="date" aria-label="Due date" value={due} onChange={e => setDue(e.target.value)} className={`${input} [color-scheme:light] dark:[color-scheme:dark]`} />
      {due && <input type="time" aria-label="Reminder time" value={dueTime} onChange={e => setDueTime(e.target.value)}
        className={`${input} [color-scheme:light] dark:[color-scheme:dark]`} />}
      {!compact && (
        <select value={priority} onChange={e => setPriority(e.target.value)} className={input}>
          <option value="low">Low</option><option value="normal">Normal</option><option value="high">High</option>
        </select>
      )}
      <button type="submit" disabled={saving || !title.trim()}
        className="inline-flex items-center gap-1 h-8 px-3 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-40">
        <Plus size={12} weight="bold" /> Add
      </button>
    </form>
  )
}
