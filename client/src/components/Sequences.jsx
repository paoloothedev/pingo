import { useState, useEffect, useCallback } from 'react'
import { Plus, Trash, X, Spinner, ArrowsClockwise, Warning } from '@phosphor-icons/react'
import { getSequences, getSequence, createSequence, updateSequence, deleteSequence, stopEnrollment, enrollInSequence } from '../api'
import { canI } from '../permissions'

const input = 'w-full h-9 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40'
const STATUS = { active: 'Waiting for next step', replied: 'Replied (stopped)', completed: 'All steps sent', stopped: 'Stopped', failed: 'Failed' }
const when = (ts) => ts ? new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—'

function Modal({ title, close, children, wide }) {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={close}>
      <div className={`bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full ${wide ? 'max-w-2xl' : 'max-w-lg'} max-h-[85vh] flex flex-col shadow-xl`} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 h-12 border-b border-zinc-200 dark:border-zinc-800 shrink-0">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate" dir="auto">{title}</h2>
          <button onClick={close} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
        </div>
        <div className="p-5 overflow-y-auto">{children}</div>
      </div>
    </div>
  )
}

function Editor({ seq, close, onSaved, showToast }) {
  const [name, setName] = useState(seq?.name || '')
  const [steps, setSteps] = useState(seq?.steps || [{ message: '', delay_days: 0 }, { message: '', delay_days: 3 }])
  const [saving, setSaving] = useState(false)
  const setStep = (i, patch) => setSteps(s => s.map((x, j) => j === i ? { ...x, ...patch } : x))
  const save = async () => {
    setSaving(true)
    try {
      const body = { name, steps: steps.map(s => ({ message: s.message, delay_days: Number(s.delay_days) || 0 })) }
      const r = seq ? await updateSequence(seq.id, body) : await createSequence(body)
      if (r.warnings?.length) showToast(r.warnings.join(' '), true)
      else showToast('Sequence saved.')
      onSaved(); close()
    } catch (err) { showToast(err.message, true) }
    setSaving(false)
  }
  return (
    <Modal title={seq ? 'Edit sequence' : 'New follow-up sequence'} close={close} wide>
      <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-4 leading-relaxed">
        Each step is sent as a normal broadcast, so sending hours, daily limits and the anti-ban pacing all apply.
        As soon as a contact replies, their sequence stops and nothing more is sent to them. Use <span className="font-mono">{'{{message}}'}</span> in step 1 to send each contact their own saved message.
      </p>
      <input value={name} onChange={e => setName(e.target.value)} placeholder="Name, e.g. Cafes in Riyadh: 3 touches" className={`${input} mb-4`} dir="auto" />
      <ol className="space-y-3">
        {steps.map((s, i) => (
          <li key={i} className="rounded-lg border border-zinc-200 dark:border-zinc-800 p-3">
            <div className="flex items-center gap-2 mb-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span className="font-semibold text-zinc-800 dark:text-zinc-200">Step {i + 1}</span>
              <span>{i === 0 ? 'send' : 'if no reply, send'}</span>
              <input type="number" min={i === 0 ? 0 : 1} max={90} value={s.delay_days} onChange={e => setStep(i, { delay_days: e.target.value })}
                className="w-14 h-7 px-2 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs" />
              <span>{i === 0 ? 'days after they are added' : 'days after the previous step'}</span>
              {steps.length > 1 && <button onClick={() => setSteps(st => st.filter((_, j) => j !== i))} className="ml-auto text-zinc-400 hover:text-red-500"><Trash size={13} /></button>}
            </div>
            <textarea value={s.message} onChange={e => setStep(i, { message: e.target.value })} rows={3} dir="auto"
              placeholder={i === 0 ? 'First message: no links or prices, end with a question.' : 'Short follow-up, e.g. Just checking in, did you see my message?'}
              className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40" />
          </li>
        ))}
      </ol>
      {steps.length < 10 && (
        <button onClick={() => setSteps(s => [...s, { message: '', delay_days: 3 }])} className="mt-3 inline-flex items-center gap-1 px-3 h-8 rounded-lg text-[11px] font-medium border border-dashed border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300">
          <Plus size={12} weight="bold" /> Add step
        </button>
      )}
      <div className="flex gap-2 mt-5">
        <button onClick={close} className="flex-1 h-9 rounded-lg text-xs font-medium border border-zinc-300 dark:border-zinc-700">Cancel</button>
        <button onClick={save} disabled={saving} className="flex-1 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50">{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Modal>
  )
}

function Detail({ id, close, showToast, onChange, goView }) {
  const [s, setS] = useState(null)
  const load = useCallback(() => getSequence(id).then(setS).catch(err => showToast(err.message, true)), [id, showToast])
  useEffect(() => { load() }, [load])
  if (!s) return null
  return (
    <Modal title={s.name} close={close} wide>
      {s.warnings?.length > 0 && <p className="mb-3 flex gap-1.5 text-xs text-amber-700 dark:text-amber-400"><Warning size={14} className="shrink-0" />{s.warnings.join(' ')}</p>}
      <ol className="mb-4 space-y-1.5">
        {s.steps.map((st, i) => (
          <li key={i} className="text-xs text-zinc-700 dark:text-zinc-300" dir="auto"><span className="font-semibold">Step {i + 1}</span> <span className="text-zinc-400">(+{st.delay_days} d)</span>: {st.message}</li>
        ))}
      </ol>
      <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-2">Contacts ({s.enrollments.length})</p>
      {s.enrollments.length === 0 ? <p className="text-xs text-zinc-500">Nobody yet. Add contacts from Contacts (select → Add to sequence) or from a campaign.</p> : (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {s.enrollments.map(e => (
            <li key={e.id} className="py-2 flex items-center gap-3 text-xs">
              <button onClick={() => { close(); goView(`contact/${e.lead_id}`) }} className="flex-1 min-w-0 truncate text-left text-zinc-800 dark:text-zinc-200 hover:text-emerald-600" dir="auto">{e.lead_name || e.lead_phone}</button>
              <span className="text-zinc-500 dark:text-zinc-400 whitespace-nowrap">{e.status === 'active' ? `Step ${e.step_index + 1} · ${when(e.next_at)}` : STATUS[e.status]}</span>
              {e.last_error && <span title={e.last_error} className="text-red-500"><Warning size={13} /></span>}
              {e.status === 'active' && canI('campaigns.send') && (
                <button onClick={async () => { try { await stopEnrollment(s.id, e.id); load(); onChange() } catch (err) { showToast(err.message, true) } }} className="text-[11px] text-red-600 dark:text-red-400 hover:underline">Stop</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Modal>
  )
}

// Campaigns page section: follow-up sequences that stop when the contact replies.
export default function Sequences({ showToast, goView, refreshId }) {
  const [list, setList] = useState(null)
  const [editing, setEditing] = useState(null)
  const [open, setOpen] = useState(null)
  const load = useCallback(() => getSequences().then(setList).catch(() => setList([])), [])
  useEffect(() => { load() }, [load, refreshId])
  const canEdit = canI('campaigns.send')
  return (
    <div className="mb-8">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Follow-up sequences</h2>
        {canEdit && <button onClick={() => setEditing({})} className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:underline"><Plus size={12} weight="bold" /> New sequence</button>}
      </div>
      {list === null ? null : list.length === 0 ? (
        <p className="rounded-xl border border-dashed border-zinc-300 dark:border-zinc-700 px-4 py-4 text-xs text-zinc-500 dark:text-zinc-400">
          A sequence sends a first message and then follow-ups a few days apart, and stops for anyone who replies. Create one, then add contacts to it.
        </p>
      ) : (
        <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 divide-y divide-zinc-100 dark:divide-zinc-800">
          {list.map(s => (
            <div key={s.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <button onClick={() => setOpen(s.id)} className="flex-1 min-w-[160px] text-left">
                <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100" dir="auto">{s.name}</span>
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{s.steps.length} steps · {s.counts.active} waiting · {s.counts.replied} replied · {s.counts.completed} finished</span>
              </button>
              {canEdit && (
                <>
                  <label className="flex items-center gap-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                    <input type="checkbox" checked={s.active} className="accent-emerald-500" onChange={async e => { try { await updateSequence(s.id, { active: e.target.checked }); load() } catch (err) { showToast(err.message, true) } }} />
                    {s.active ? 'On' : 'Paused'}
                  </label>
                  <button onClick={() => setEditing(s)} className="text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200">Edit</button>
                  <button onClick={async () => { if (!confirm(`Delete "${s.name}"? Waiting contacts get no more messages from it.`)) return; try { await deleteSequence(s.id); load() } catch (err) { showToast(err.message, true) } }}
                    className="text-zinc-400 hover:text-red-500"><Trash size={13} /></button>
                </>
              )}
            </div>
          ))}
        </div>
      )}
      {editing && <Editor seq={editing.id ? editing : null} close={() => setEditing(null)} onSaved={load} showToast={showToast} />}
      {open && <Detail id={open} close={() => setOpen(null)} showToast={showToast} onChange={load} goView={goView} />}
    </div>
  )
}

// Pick a sequence and add these contacts to it.
export function EnrollModal({ leadIds, close, showToast, onDone }) {
  const [list, setList] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { getSequences().then(l => setList(l.filter(s => s.active))).catch(() => setList([])) }, [])
  const go = async (id) => {
    setBusy(true)
    try {
      const r = await enrollInSequence(id, leadIds)
      showToast(`${r.enrolled} added${r.skipped.length ? `, ${r.skipped.length} skipped (opted out or already in a sequence)` : ''}. The first step goes out with the anti-ban pacing.`)
      onDone?.(); close()
    } catch (err) { showToast(err.message, true) }
    setBusy(false)
  }
  return (
    <Modal title={`Add ${leadIds.length} contacts to a sequence`} close={close}>
      {list === null ? <Spinner className="animate-spin" /> : list.length === 0
        ? <p className="text-xs text-zinc-500">No active sequences. Create one under Campaigns → Follow-up sequences.</p>
        : <ul className="space-y-2">{list.map(s => (
            <li key={s.id}>
              <button disabled={busy} onClick={() => go(s.id)} className="w-full text-left rounded-lg border border-zinc-200 dark:border-zinc-800 px-3 py-2 hover:border-emerald-500 disabled:opacity-50">
                <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100" dir="auto">{s.name}</span>
                <span className="text-[11px] text-zinc-500">{s.steps.length} steps, every {s.steps.slice(1).map(x => x.delay_days).join(', ') || '—'} days</span>
              </button>
            </li>
          ))}</ul>}
    </Modal>
  )
}
