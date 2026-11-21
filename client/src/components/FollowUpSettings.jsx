import { useState, useEffect } from 'react'
import { getFollowupSettings, saveFollowupSettings, getStages, getEmailSettings, saveEmailSettings, testEmailSettings } from '../api'
import { btn, primaryBtn, input } from './FollowUpParts'

const card = 'rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 p-5'
const ROLES = [
  ['contacted', 'Contacted', 'A message, follow-up or email we send moves the contact here (only forward).'],
  ['interested', 'Interested', 'The AI suggests this stage when a reply sounds interested.'],
  ['lost', 'Lost', 'Opt-outs go here at once; "Lost" in the follow-up queue too; the AI suggests it for a no.'],
  ['won', 'Won / customer', 'Contacts here leave the follow-up queue.'],
]

// Settings → Follow-ups: when to follow up, which stages mean what, and the SMTP server for email.
export default function FollowUpSettings({ showToast }) {
  const [s, setS] = useState(null)
  const [stages, setStages] = useState([])
  const [intervals, setIntervals] = useState('')
  const [max, setMax] = useState(3)

  useEffect(() => {
    getStages().then(setStages).catch(() => {})
    getFollowupSettings().then(x => { setS(x); setIntervals(x.rules.intervals.join(', ')); setMax(x.rules.max) }).catch(e => showToast(e.message, true))
  }, [showToast])
  if (!s) return <p className="text-xs text-zinc-400">Loading…</p>

  const save = async (data) => {
    try { const x = await saveFollowupSettings(data); setS({ ...s, ...x }); setIntervals(x.rules.intervals.join(', ')); setMax(x.rules.max); showToast('Saved.') }
    catch (e) { showToast(e.message, true) }
  }

  return (
    <div className="space-y-4">
      <div className={card}>
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">When to follow up</h3>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 mb-3">
          Days to wait before each follow-up, counted from the last one (the first from the first message). After the last one, no more are planned.
        </p>
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-zinc-600 dark:text-zinc-300">Waits in days
            <input value={intervals} onChange={e => setIntervals(e.target.value)} placeholder="3, 7, 14" className={`${input} mt-1 w-40`} />
          </label>
          <label className="text-xs text-zinc-600 dark:text-zinc-300">At most
            <input type="number" min={1} max={20} value={max} onChange={e => setMax(e.target.value)} className={`${input} mt-1 w-20`} />
          </label>
          <button onClick={() => save({ rules: { intervals: intervals.split(/[,\s]+/).map(Number).filter(Boolean), max: Number(max) } })} className={primaryBtn}>Save</button>
        </div>
      </div>

      <div className={card}>
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Move stages automatically</h3>
          <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
            <input type="checkbox" checked={s.sync} onChange={e => save({ sync: e.target.checked })} className="accent-emerald-500" /> On
          </label>
        </div>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 mb-3">Which of your stages means what. Found by name when not set.</p>
        <div className="space-y-2">
          {ROLES.map(([role, label, help]) => (
            <div key={role} className="grid grid-cols-1 sm:grid-cols-[140px_200px_1fr] gap-2 items-center">
              <span className="text-xs font-medium text-zinc-700 dark:text-zinc-300">{label}</span>
              <select value={s.stages[role] || ''} onChange={e => save({ stages: { ...s.stages, [role]: e.target.value || null } })}
                className="h-8 px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs">
                <option value="">None</option>
                {stages.map(st => <option key={st.id} value={st.id}>{st.name}</option>)}
              </select>
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{help}</span>
            </div>
          ))}
        </div>
      </div>

      <EmailSettings showToast={showToast} />
    </div>
  )
}

function EmailSettings({ showToast }) {
  const [e, setE] = useState(null)
  const [pass, setPass] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { getEmailSettings().then(setE).catch(err => showToast(err.message, true)) }, [showToast])
  if (!e) return null
  const set = (k) => (ev) => setE({ ...e, [k]: ev.target.type === 'checkbox' ? ev.target.checked : ev.target.value })
  const save = async () => {
    setBusy(true)
    try { setE(await saveEmailSettings({ host: e.host, port: Number(e.port) || 587, secure: !!e.secure, user: e.user, from: e.from, ...(pass ? { pass } : {}) })); setPass(''); showToast('Saved.') }
    catch (err) { showToast(err.message, true) }
    setBusy(false)
  }
  const test = async () => {
    setBusy(true)
    try { await testEmailSettings(); showToast('The mail server accepted the login.') } catch (err) { showToast(err.message, true) }
    setBusy(false)
  }
  return (
    <div className={card}>
      <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Email (SMTP)</h3>
      <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 mb-3">For contacts who asked for email: send from their contact page, one at a time, logged on the timeline. Gmail needs an app password.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <input value={e.host} onChange={set('host')} placeholder="SMTP server, e.g. smtp.gmail.com" className={input} />
        <div className="flex gap-2 items-center">
          <input type="number" value={e.port} onChange={set('port')} placeholder="587" className={`${input} w-24`} />
          <label className="flex items-center gap-1.5 text-xs text-zinc-700 dark:text-zinc-300"><input type="checkbox" checked={!!e.secure} onChange={set('secure')} className="accent-emerald-500" /> SSL (port 465)</label>
        </div>
        <input value={e.user} onChange={set('user')} placeholder="Username" autoComplete="off" className={input} />
        <input type="password" value={pass} onChange={ev => setPass(ev.target.value)} placeholder={e.has_password ? 'Password saved (type to replace)' : 'Password'} autoComplete="new-password" className={input} />
        <input value={e.from} onChange={set('from')} placeholder='From, e.g. Yousef <you@company.com>' className={`${input} sm:col-span-2`} />
      </div>
      <div className="flex justify-end gap-2 mt-3">
        {e.host && <button onClick={test} disabled={busy} className={btn}>Test login</button>}
        <button onClick={save} disabled={busy} className={primaryBtn}>Save</button>
      </div>
    </div>
  )
}
