import { useState, useEffect, useCallback } from 'react'
import { getTasks } from '../api'
import { TaskRow, NewTask } from './TaskParts'
import TaskReminders from './TaskReminders'

const TABS = [['overdue', 'Overdue'], ['today', 'Today'], ['week', 'Next 7 days'], ['all', 'All open'], ['done', 'Done']]

// Everything to do: follow-ups from the inbox, the AI and sequences, and your own reminders.
export default function TasksPage({ goView, showToast, onCountsChange }) {
  const [tab, setTab] = useState('today')
  const [mine, setMine] = useState(true)
  const [tasks, setTasks] = useState(null)

  const load = useCallback(async () => {
    const params = { status: tab === 'done' ? 'done' : 'open' }
    if (['overdue', 'today', 'week'].includes(tab)) params.when = tab
    if (mine) params.assignee = 'me'
    if (tab === 'done') { params.page = 1; params.limit = 100 }
    try {
      const r = await getTasks(params)
      setTasks(Array.isArray(r) ? r : r.items)
    } catch (err) { showToast(err.message, true); setTasks([]) }
  }, [tab, mine, showToast])
  useEffect(() => { load() }, [load])

  const changed = (t, removedId) => {
    setTasks(prev => (prev || []).map(x => x.id === (t?.id || removedId) ? t : x).filter(Boolean)
      .filter(x => (tab === 'done' ? x.done : !x.done)))
    onCountsChange?.()
  }

  return (
    <div className="max-w-3xl mx-auto">
      <div className="mb-6">
        <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">Tasks</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">Follow-ups and reminders: yours, and the ones the AI and sequences create.</p>
      </div>
      <TaskReminders />
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-4 mb-4">
        <NewTask onCreated={() => { load(); onCountsChange?.() }} showToast={showToast} />
      </div>
      <div className="flex flex-wrap items-center gap-1 mb-3 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 h-9 -mb-px text-xs font-medium border-b-2 transition-colors ${tab === k ? 'border-emerald-500 text-zinc-900 dark:text-zinc-100' : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'}`}>
            {l}
          </button>
        ))}
        <label className="ml-auto flex items-center gap-1.5 text-xs text-zinc-600 dark:text-zinc-300 pb-1">
          <input type="checkbox" checked={mine} onChange={e => setMine(e.target.checked)} className="accent-emerald-500" /> Mine and unassigned
        </label>
      </div>
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 px-4">
        {tasks === null ? <p className="py-6 text-xs text-zinc-400">Loading…</p>
          : tasks.length === 0 ? <p className="py-6 text-xs text-zinc-500 dark:text-zinc-400">Nothing here.</p>
          : <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">{tasks.map(t => <TaskRow key={t.id} task={t} onChange={changed} goView={goView} showToast={showToast} />)}</ul>}
      </div>
    </div>
  )
}
