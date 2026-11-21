import { useState, useEffect, useCallback } from 'react'
import { Microphone, Sparkle, Spinner, Trash, ArrowLeft, Check, DownloadSimple } from '@phosphor-icons/react'
import { getRecordedMeetings, getRecordedMeeting, updateRecordedMeeting, summarizeMeeting, applyMeetingNotes, deleteRecordedMeeting, getContacts } from '../api'
import RecordPicker from './RecordPicker'
import { btn, primaryBtn } from './FollowUpParts'

const card = 'rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900'
const STATUS = {
  recording: ['Recording…', 'text-red-600 dark:text-red-400'], ended: ['Ended', 'text-zinc-500'], summarizing: ['Writing notes…', 'text-violet-600 dark:text-violet-400'],
  summarized: ['Notes ready', 'text-emerald-700 dark:text-emerald-400'],
}
const when = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const mins = (m) => (m.ended_at ? `${Math.max(1, Math.round((m.ended_at - m.started_at) / 60000))} min` : '')

// Meetings recorded with the Meeting Notes desktop app: list, transcript, AI notes. `leadId` narrows to one contact.
export default function RecordedMeetings({ leadId = null, goView, showToast, canEdit, compact = false }) {
  const [list, setList] = useState(null)
  const [open, setOpen] = useState(null)
  const load = useCallback(() => getRecordedMeetings(leadId ? { lead_id: leadId } : {}).then(setList).catch(e => { showToast(e.message, true); setList([]) }), [leadId, showToast])
  useEffect(() => { load() }, [load])
  if (open) return <MeetingDetail id={open} back={() => { setOpen(null); load() }} goView={goView} showToast={showToast} canEdit={canEdit} />
  if (!list) return <p className="text-xs text-zinc-400">Loading…</p>
  return (
    <div className="space-y-2">
      {!compact && (
        <div className={`${card} p-4 flex flex-wrap items-center gap-3`}>
          <Microphone size={18} className="text-emerald-600 shrink-0" />
          <p className="text-xs text-zinc-600 dark:text-zinc-300 flex-1 min-w-[220px]">
            Record any meeting on your Windows PC (Google Meet, Zoom, Teams, WhatsApp or Discord calls) with the Pingo Meeting Notes app: live subtitles while you talk, notes on the contact afterwards. Speech is turned into text on your own PC; only the text comes to Pingo. Connect it with a token from Settings → AI assistants.
          </p>
          <a href="/downloads/Pingo-Meeting-Notes-win32-x64.zip" download className={btn}><DownloadSimple size={13} /> Get the Windows app</a>
        </div>
      )}
      {list.length === 0 ? <p className={`text-xs text-zinc-500 dark:text-zinc-400 ${compact ? '' : `${card} p-6`}`}>No recorded meetings yet.</p> : (
        <ul className={compact ? 'space-y-1.5' : `${card} divide-y divide-zinc-100 dark:divide-zinc-800`}>
          {list.map(m => {
            const [label, cls] = STATUS[m.status] || STATUS.ended
            return (
              <li key={m.id}>
                <button onClick={() => setOpen(m.id)} className={`w-full text-left ${compact ? '' : 'px-4 py-3'} hover:bg-zinc-50 dark:hover:bg-zinc-800/40 rounded-lg`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span dir="auto" className="text-xs font-medium text-zinc-900 dark:text-zinc-100">{m.title || m.url || 'Meeting'}</span>
                    <span className={`text-[11px] ${cls}`}>{label}</span>
                    {m.notes_error && <span className="text-[11px] text-amber-600">notes failed</span>}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{when(m.started_at)} {mins(m) && `· ${mins(m)}`} · {m.segment_count} lines{!leadId && ` · ${m.contact_name || 'no contact'}`}</div>
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function MeetingDetail({ id, back, goView, showToast, canEdit }) {
  const [m, setM] = useState(null)
  const [busy, setBusy] = useState(null)
  const load = useCallback(() => getRecordedMeeting(id).then(setM).catch(e => showToast(e.message, true)), [id, showToast])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (m?.status === 'summarizing' || m?.status === 'recording') { const t = setInterval(load, 4000); return () => clearInterval(t) } }, [m?.status, load])
  if (!m) return <p className="text-xs text-zinc-400">Loading…</p>
  const act = async (name, fn, ok) => { setBusy(name); try { setM({ ...m, ...(await fn()) }); if (ok) showToast(ok) } catch (e) { showToast(e.message, true) } setBusy(null); load() }
  const n = m.notes
  const List = ({ title, items }) => items?.length ? <div><div className="text-[11px] font-medium text-zinc-500 mb-1">{title}</div><ul className="list-disc ps-4 space-y-0.5">{items.map((x, i) => <li key={i} dir="auto">{x}</li>)}</ul></div> : null

  return (
    <div className="space-y-3">
      <button onClick={back} className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200"><ArrowLeft size={12} /> Meetings</button>
      <div className={`${card} p-4`}>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 dir="auto" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">{m.title || m.url || 'Meeting'}</h2>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">{when(m.started_at)} {mins(m) && `· ${mins(m)}`} · {(STATUS[m.status] || STATUS.ended)[0]}</p>
          </div>
          {canEdit && <button onClick={async () => { if (!window.confirm('Delete this meeting and its transcript?')) return; try { await deleteRecordedMeeting(m.id); back() } catch (e) { showToast(e.message, true) } }} className="text-zinc-400 hover:text-red-600"><Trash size={14} /></button>}
        </div>
        <div className="mt-3 grid grid-cols-1 sm:grid-cols-[90px_1fr] gap-2 items-center text-xs">
          <span className="text-zinc-500">Contact</span>
          {m.lead_id
            ? <button onClick={() => goView(`contact/${m.lead_id}`)} className="text-left text-emerald-700 dark:text-emerald-400 hover:underline" dir="auto">{m.contact_name}</button>
            : canEdit ? <RecordPicker value={null} placeholder="Link a contact…" onChange={(v) => v && act('link', () => updateRecordedMeeting(m.id, { lead_id: v.id }), 'Linked.')}
                search={async (q) => { const r = await getContacts({ search: q, limit: 8 }); return (r.items || r).map(c => ({ id: c.id, name: c.name, sub: c.phone })) }} />
              : <span className="text-zinc-400">none</span>}
        </div>
      </div>

      <div className={`${card} p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
          <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Notes</h3>
          <div className="flex gap-2">
            {canEdit && m.status !== 'recording' && (
              <button onClick={() => act('ai', () => summarizeMeeting(m.id), 'Notes written.')} disabled={!!busy || m.status === 'summarizing'} className={btn}>
                {busy === 'ai' || m.status === 'summarizing' ? <Spinner size={13} className="animate-spin" /> : <Sparkle size={13} className="text-violet-500" />} {n ? 'Write again' : 'Write notes with AI'}
              </button>
            )}
            {canEdit && n && m.lead_id && !m.applied_at && <button onClick={() => act('apply', () => applyMeetingNotes(m.id), 'Added to the contact.')} className={primaryBtn}><Check size={13} /> Add to contact</button>}
          </div>
        </div>
        {m.notes_error && <p className="text-xs text-amber-700 dark:text-amber-400 mb-2">{m.notes_error}</p>}
        {n ? (
          <div className="space-y-3 text-xs text-zinc-700 dark:text-zinc-300">
            <p dir="auto" className="whitespace-pre-wrap">{n.summary}</p>
            <List title="Key points" items={n.key_points} />
            <List title="Decisions" items={n.decisions} />
            <List title="Prices / offers" items={n.prices_or_offers} />
            <List title="Action items" items={(n.action_items || []).map(a => `${a.owner === 'them' ? '(them) ' : ''}${a.task}${a.due_in_days != null ? ` · in ${a.due_in_days} days` : ''}`)} />
            {n.next_step && <p dir="auto"><span className="text-zinc-500">Next step:</span> {n.next_step}</p>}
            {n.followup_message && <div><div className="text-[11px] font-medium text-zinc-500 mb-1">Follow-up draft</div><p dir="auto" className="rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 px-2.5 py-1.5 whitespace-pre-wrap">{n.followup_message}</p></div>}
            <p className="text-[11px] text-zinc-400">{m.applied_at ? 'Added to the contact: timeline, tasks, next step and follow-up draft.' : m.lead_id ? '' : 'Link a contact to add these notes to it.'}</p>
          </div>
        ) : <p className="text-xs text-zinc-500 dark:text-zinc-400">{m.status === 'summarizing' ? 'The AI is writing the notes…' : 'No notes yet. Write them with the AI (Settings → AI), or ask your AI assistant: "write the notes of this meeting".'}</p>}
      </div>

      <div className={`${card} p-4`}>
        <h3 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Transcript</h3>
        {!m.segments?.length ? <p className="text-xs text-zinc-500">Nothing was transcribed.</p> : (
          <ul className="space-y-1.5 max-h-[520px] overflow-y-auto pe-1">
            {m.segments.map((s, i) => {
              const t = Math.max(0, Math.round((s.at - m.started_at) / 1000))
              return (
                <li key={i} className="text-xs flex gap-2">
                  <span className="text-[10px] text-zinc-400 tabular-nums w-10 shrink-0 pt-0.5">{String(Math.floor(t / 60)).padStart(2, '0')}:{String(t % 60).padStart(2, '0')}</span>
                  <span className={`shrink-0 font-medium ${String(s.speaker).toLowerCase() === 'me' ? 'text-emerald-700 dark:text-emerald-400' : 'text-sky-700 dark:text-sky-400'}`}>{s.speaker || '—'}</span>
                  <span dir="auto" className="text-zinc-700 dark:text-zinc-300 break-words">{s.text}</span>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    </div>
  )
}
