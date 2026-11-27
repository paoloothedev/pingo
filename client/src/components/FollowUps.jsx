import { useState, useEffect, useCallback, useRef } from 'react'
import { PencilSimple, PaperPlaneTilt, Check, Clock, XCircle, ArrowBendUpLeft, Plus, Trash, LinkSimple, UploadSimple, FilePdf, VideoCamera, Image as ImageIcon, File, CalendarBlank, ArrowSquareOut, DownloadSimple, Microphone, CalendarPlus } from '@phosphor-icons/react'
import {
  getFollowups, markFollowupSent, snoozeFollowup, markLost, applyStageSuggestion, getMeetings, getFollowupTemplates, createFollowupTemplate,
  updateFollowupTemplate, deleteFollowupTemplate, getAssets, createLinkAsset, uploadAsset, deleteAsset, assetFileUrl, getFunnelReport,
  getTemplateReport, getReplyTimeReport, MEETING_APP_URL, getScheduledFollowups, cancelScheduledFollowup, autoScheduleFollowups,
} from '../api'
import { can } from '../permissions'
import { formatDate } from '../format'
import RecordedMeetings from './RecordedMeetings'
import { TempBadge, DraftEditor, SendReview, SendChooser, EmailModal, ScheduleControl, SchedBadge, fmtTime, relDay, ago, btn, primaryBtn, input } from './FollowUpParts'

const TABS = [['today', 'Today'], ['scheduled', 'Scheduled'], ['meetings', 'Meetings'], ['templates', 'Templates'], ['assets', 'Assets'], ['reports', 'Reports']]
const card = 'rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900'

export default function FollowUps({ user, goView, showToast, onCountsChange, initialTab }) {
  const [tab, setTab] = useState(TABS.some(t => t[0] === initialTab) ? initialTab : 'today')
  return (
    <div className="max-w-5xl mx-auto">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl md:text-3xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">Follow-ups</h1>
          <p className="text-sm text-zinc-500 dark:text-zinc-400 mt-1">Who to write to today: follow-ups that are due, and people who answered and are waiting for you.</p>
        </div>
        <a href={MEETING_APP_URL} download title="Live subtitles and notes for any meeting on your Windows PC"
          className="inline-flex items-center gap-1.5 px-3 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 shrink-0">
          <Microphone size={14} /> Meeting Notes app (Windows) <DownloadSimple size={13} />
        </a>
      </div>
      <div className="flex flex-wrap items-center gap-1 mb-4 border-b border-zinc-200 dark:border-zinc-800">
        {TABS.map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)}
            className={`px-3 h-9 -mb-px text-xs font-medium border-b-2 transition-colors ${tab === k ? 'border-emerald-500 text-zinc-900 dark:text-zinc-100' : 'border-transparent text-zinc-500 dark:text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200'}`}>
            {l}
          </button>
        ))}
      </div>
      {tab === 'today' && <Queue user={user} goView={goView} showToast={showToast} onCountsChange={onCountsChange} />}
      {tab === 'scheduled' && <Scheduled user={user} goView={goView} showToast={showToast} />}
      {tab === 'meetings' && (
        <div className="space-y-6">
          <div><h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Upcoming</h2><Meetings goView={goView} showToast={showToast} /></div>
          <div><h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Recorded</h2><RecordedMeetings goView={goView} showToast={showToast} canEdit={can(user, 'leads.edit')} /></div>
        </div>
      )}
      {tab === 'templates' && <Templates canEdit={can(user, 'leads.edit')} showToast={showToast} />}
      {tab === 'assets' && <Assets canEdit={can(user, 'leads.edit')} showToast={showToast} />}
      {tab === 'reports' && <Reports showToast={showToast} />}
    </div>
  )
}

// ── Today's queue ───────────────────────────────────────────────

const REASON = {
  replied: { label: 'Replied, waiting for you', cls: 'text-emerald-700 dark:text-emerald-400' },
  overdue: { label: 'Overdue', cls: 'text-red-600 dark:text-red-400' },
  due: { label: 'Due today', cls: 'text-zinc-600 dark:text-zinc-300' },
}

function Queue({ user, goView, showToast, onCountsChange }) {
  const [data, setData] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [auto, setAuto] = useState(false)
  const canSchedule = can(user, 'campaigns.send')
  const load = useCallback(async () => {
    try { setData(await getFollowups()) } catch (e) { showToast(e.message, true); setData({ items: [], counts: {} }) }
  }, [showToast])
  useEffect(() => { load() }, [load])
  const changed = () => { load(); onCountsChange?.() }

  if (!data) return <p className="text-xs text-zinc-400">Loading…</p>
  const c = data.counts || {}
  return (
    <>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
        {[['Total', c.total], ['Replied', c.replied], ['Overdue', c.overdue], ['Due today', c.due]].map(([l, n]) => (
          <div key={l} className={`${card} px-3 py-2`}>
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{l}</div>
            <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{n || 0}</div>
          </div>
        ))}
      </div>
      {data.items.length === 0
        ? <div className={`${card} p-6 text-xs text-zinc-500 dark:text-zinc-400`}>Nothing due. Follow-up dates are set when you message someone, and from the contact page.</div>
        : <>
          {canSchedule && (
            <div className="mb-3 flex flex-wrap items-center gap-2">
              <button onClick={() => setAuto(a => !a)} className={primaryBtn}><CalendarPlus size={13} /> {selected.size ? `Auto-schedule ${selected.size} selected` : 'Auto-schedule all'}</button>
              {selected.size > 0 && <button onClick={() => setSelected(new Set())} className={btn}>Clear selection</button>}
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{data.items.filter(i => i.scheduled).length} of {data.items.length} already scheduled</span>
            </div>
          )}
          {auto && <AutoSchedule ids={selected.size ? [...selected] : null} close={() => setAuto(false)} showToast={showToast} onDone={() => { setAuto(false); setSelected(new Set()); changed() }} />}
          <ul className="space-y-3">{data.items.map(item => <QueueRow key={item.id} item={item} user={user} goView={goView} showToast={showToast} onChange={changed}
            selected={selected.has(item.id)} onSelect={canSchedule ? (on) => setSelected(prev => { const n = new Set(prev); if (on) n.add(item.id); else n.delete(item.id); return n }) : null} />)}</ul>
        </>}
    </>
  )
}

function Bubble({ who, msg }) {
  if (!msg) return <div className="text-[11px] text-zinc-400">{who}: nothing yet</div>
  return (
    <div className="min-w-0">
      <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{who} · {ago(msg.at)}</div>
      <p dir="auto" className="mt-0.5 text-xs text-zinc-700 dark:text-zinc-300 rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-2.5 py-1.5 whitespace-pre-wrap break-words line-clamp-4">{msg.text}</p>
    </div>
  )
}

function QueueRow({ item, user, goView, showToast, onChange, selected, onSelect }) {
  const [editing, setEditing] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [snoozing, setSnoozing] = useState(false)
  const [draft, setDraft] = useState({ followup_message: item.followup_message, followup_template_id: item.followup_template_id })
  const contact = { ...item, ...draft }
  const canEdit = can(user, 'leads.edit')
  const r = REASON[item.reason]

  const act = async (fn, msg) => { try { await fn(); showToast(msg); onChange() } catch (e) { showToast(e.message, true) } }

  return (
    <li className={`${card} p-4`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            {onSelect && <input type="checkbox" checked={!!selected} onChange={e => onSelect(e.target.checked)} aria-label="Select for scheduling" className="h-3.5 w-3.5 accent-emerald-500" />}
            <button onClick={() => goView(`contact/${item.id}`)} dir="auto" className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 hover:text-emerald-600 dark:hover:text-emerald-400 text-left break-words">{item.name}</button>
            <TempBadge temp={item.temperature} />
            {item.stage_name && <span className="text-[11px] text-zinc-500 dark:text-zinc-400">{item.stage_name}</span>}
          </div>
          <div className="mt-0.5 flex flex-wrap gap-x-3 text-[11px] text-zinc-500 dark:text-zinc-400">
            <span className={`font-medium ${r.cls}`}>{r.label}{item.reason !== 'replied' && item.next_followup_at ? ` · ${relDay(item.next_followup_at)}` : ''}</span>
            <span>{item.followups_sent || 0} follow-up{item.followups_sent === 1 ? '' : 's'} sent</span>
            {item.next_step && <span dir="auto">Next: {item.next_step}</span>}
            {item.offer_quoted && <span dir="auto">Offer: {item.offer_quoted}</span>}
            {item.assets_sent?.length > 0 && <span dir="auto">Sent: {item.assets_sent.map(a => a.name).join(', ')}</span>}
          </div>
        </div>
      </div>

      {item.stage_suggestion && canEdit && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px] text-violet-700 dark:text-violet-300">
          AI suggests moving them to a new stage.
          <button onClick={() => act(() => applyStageSuggestion(item.id, true), 'Stage changed.')} className="font-medium underline">Apply</button>
          <button onClick={() => act(() => applyStageSuggestion(item.id, false), 'Dismissed.')} className="underline">Dismiss</button>
        </div>
      )}

      <div className="mt-3 grid grid-cols-1 md:grid-cols-2 gap-3">
        <Bubble who="They wrote" msg={item.last_in} />
        <Bubble who="We wrote" msg={item.last_out} />
      </div>

      <div className="mt-3">
        <div className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1">Follow-up draft</div>
        {editing
          ? <DraftEditor contact={contact} showToast={showToast} onCancel={() => setEditing(false)} onSaved={(d) => { setDraft(d); setEditing(false) }} />
          : contact.followup_message
            ? <p dir="auto" className="text-xs text-zinc-800 dark:text-zinc-200 whitespace-pre-wrap break-words rounded-lg border border-dashed border-zinc-300 dark:border-zinc-700 px-2.5 py-1.5">{contact.followup_message}</p>
            : <p className="text-xs text-zinc-400">No draft yet.</p>}
      </div>

      {!editing && <ScheduleControl contact={contact} scheduled={item.scheduled} canSchedule={can(user, 'campaigns.send')} showToast={showToast} onChange={() => onChange()} />}

      {!editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          {canEdit && <button onClick={() => setEditing(true)} className={btn}><PencilSimple size={13} /> {contact.followup_message ? 'Edit draft' : 'Write draft'}</button>}
          <button onClick={() => setChoosing(true)} disabled={!contact.followup_message} className={primaryBtn} title={contact.followup_message ? '' : 'Write a draft first'}>
            {item.reason === 'replied' ? <ArrowBendUpLeft size={13} /> : <PaperPlaneTilt size={13} />} Send
          </button>
          {canEdit && <button onClick={() => act(() => markFollowupSent(item.id), 'Counted as sent.')} className={btn}><Check size={13} /> Mark sent</button>}
          {canEdit && (
            <span className="relative">
              <button onClick={() => setSnoozing(s => !s)} className={btn}><Clock size={13} /> Snooze</button>
              {snoozing && (
                <span className="absolute z-10 mt-1 left-0 flex flex-col rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 shadow-lg py-1 min-w-[110px]">
                  {[[1, 'Tomorrow'], [3, '3 days'], [7, '1 week'], [30, '1 month']].map(([d, l]) => (
                    <button key={d} onClick={() => { setSnoozing(false); act(() => snoozeFollowup(item.id, d), `Snoozed: ${l.toLowerCase()}.`) }}
                      className="px-3 h-7 text-left text-xs text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800">{l}</button>
                  ))}
                </span>
              )}
            </span>
          )}
          {canEdit && <button onClick={() => window.confirm(`Mark ${item.name} as lost? They leave the follow-up queue.`) && act(() => markLost(item.id, 'from the follow-up queue'), 'Marked lost.')} className={btn}><XCircle size={13} /> Lost</button>}
        </div>
      )}
      {choosing && <SendChooser contact={contact} text={contact.followup_message} canSendWa={can(user, 'campaigns.send')} close={() => setChoosing(false)} showToast={showToast}
        onWhatsApp={() => setReviewing(true)} onEmail={() => setEmailing(true)} />}
      {emailing && <EmailModal contact={contact} kind="followup" close={() => setEmailing(false)} showToast={showToast} onSent={() => onChange()} />}
      {reviewing && <SendReview contact={contact} close={() => setReviewing(false)} showToast={showToast} onSent={() => onChange()} />}
    </li>
  )
}

// ── Auto-schedule ───────────────────────────────────────────────

// Spread follow-ups (the selected ones, or everyone in the queue with a draft) over the coming days: preview first, then save.
function AutoSchedule({ ids, close, showToast, onDone }) {
  const [perDay, setPerDay] = useState(10)
  const [plan, setPlan] = useState(null)
  const [busy, setBusy] = useState(false)
  const body = (dry) => ({ ...(ids ? { lead_ids: ids } : { all: true }), per_day: perDay, dry_run: dry })
  const preview = async () => { setBusy(true); try { setPlan(await autoScheduleFollowups(body(true))) } catch (e) { showToast(e.message, true) } setBusy(false) }
  const save = async () => {
    setBusy(true)
    try { const r = await autoScheduleFollowups(body(false)); showToast(`Scheduled ${r.scheduled.length}${r.skipped.length ? `, ${r.skipped.length} left out` : ''}.`); onDone() } catch (e) { showToast(e.message, true) }
    setBusy(false)
  }
  useEffect(() => { setPlan(null) }, [perDay])
  return (
    <div className={`${card} p-4 mb-3 space-y-3`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Auto-schedule {ids ? `${ids.length} selected` : 'all with a draft'}</span>
        <label className="ml-auto flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">Per day
          <input type="number" min={1} max={40} value={perDay} onChange={e => setPerDay(Math.min(40, Math.max(1, Number(e.target.value) || 1)))} className="w-16 h-8 px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs" />
        </label>
      </div>
      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Spread 25–45 min apart inside each contact's sending hours, not before the anti-ban rules allow another message to them. Contacts who already ignored too many messages, opted out or are Lost are left out.</p>
      {plan && (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {Object.entries(plan.days).map(([d, n]) => (
              <span key={d} className="text-[11px] px-2 h-6 inline-flex items-center rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300 tabular-nums">{new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}: {n}</span>
            ))}
            {!plan.scheduled.length && <span className="text-xs text-zinc-500">Nothing to schedule.</span>}
          </div>
          {plan.skipped.length > 0 && (
            <details className="text-[11px] text-zinc-500 dark:text-zinc-400">
              <summary className="cursor-pointer">{plan.skipped.length} left out</summary>
              <ul className="mt-1 space-y-0.5">{plan.skipped.map(s => <li key={s.id} dir="auto">{s.name}: {s.reason}</li>)}</ul>
            </details>
          )}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <button onClick={close} className={btn}>Cancel</button>
        <button onClick={preview} disabled={busy} className={btn}>Preview</button>
        <button onClick={save} disabled={busy || !plan?.scheduled.length} className={primaryBtn}><CalendarPlus size={13} /> Schedule {plan ? plan.scheduled.length : ''}</button>
      </div>
    </div>
  )
}

// ── Scheduled ───────────────────────────────────────────────────

function Scheduled({ user, goView, showToast }) {
  const [list, setList] = useState(null)
  const [filter, setFilter] = useState('open')
  const load = useCallback(() => getScheduledFollowups(filter === 'all' ? '' : filter).then(setList).catch(e => { showToast(e.message, true); setList([]) }), [filter, showToast])
  useEffect(() => { load() }, [load])
  const canSchedule = can(user, 'campaigns.send')
  const cancel = async (r) => {
    if (!window.confirm(`Cancel the follow-up to ${r.lead_name}?`)) return
    try { await cancelScheduledFollowup(r.id); showToast('Cancelled.'); load() } catch (e) { showToast(e.message, true) }
  }
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1">
        {[['open', 'Waiting'], ['sent', 'Sent'], ['skipped', 'Skipped'], ['failed', 'Failed'], ['cancelled', 'Cancelled'], ['all', 'All']].map(([k, l]) => (
          <button key={k} onClick={() => setFilter(k)} className={`px-2.5 h-7 rounded-md text-xs ${filter === k ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}>{l}</button>
        ))}
      </div>
      {!list ? <p className="text-xs text-zinc-400">Loading…</p> : list.length === 0
        ? <div className={`${card} p-6 text-xs text-zinc-500 dark:text-zinc-400`}>Nothing here. Schedule follow-ups from the Today tab or a contact page.</div>
        : (
          <ul className={`${card} divide-y divide-zinc-100 dark:divide-zinc-800`}>
            {list.map(r => (
              <li key={r.id} className="p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <button onClick={() => goView(`contact/${r.lead_id}`)} dir="auto" className="text-sm font-medium text-zinc-900 dark:text-zinc-100 hover:text-emerald-600 text-left break-words">{r.lead_name}</button>
                  <SchedBadge status={r.status} />
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400 tabular-nums">
                    {r.status === 'sent' && r.sent_at ? `sent ${fmtTime(r.sent_at)}` : `${fmtTime(r.send_at)} (${relDay(r.send_at)})`} · their time {fmtTime(r.status === 'sent' && r.sent_at ? r.sent_at : r.send_at, r.timezone)}
                  </span>
                  {canSchedule && r.status === 'scheduled' && <button onClick={() => cancel(r)} className="ml-auto text-[11px] underline text-zinc-500 hover:text-red-600">Cancel</button>}
                </div>
                {r.reason && <p dir="auto" className="mt-1 text-[11px] text-amber-700 dark:text-amber-300">{r.reason}</p>}
                <p dir="auto" className="mt-1.5 text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words line-clamp-3">{r.text}</p>
              </li>
            ))}
          </ul>
        )}
    </div>
  )
}

// ── Meetings ────────────────────────────────────────────────────

function Meetings({ goView, showToast }) {
  const [list, setList] = useState(null)
  useEffect(() => { getMeetings(60).then(setList).catch(e => { showToast(e.message, true); setList([]) }) }, [showToast])
  if (!list) return <p className="text-xs text-zinc-400">Loading…</p>
  return (
    <div className={`${card} px-4`}>
      {list.length === 0 ? <p className="py-6 text-xs text-zinc-500 dark:text-zinc-400">No meetings in the next 60 days. Set one on a contact or a deal.</p> : (
        <ul className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {list.map(m => (
            <li key={`${m.type}${m.id}`} className="py-3 flex flex-wrap items-center gap-3">
              <CalendarBlank size={16} className="text-zinc-400 shrink-0" />
              <div className="min-w-0 flex-1">
                <button onClick={() => goView(m.type === 'deal' ? `deals?deal=${m.id}` : `contact/${m.id}`)} dir="auto" className="text-sm font-medium text-zinc-900 dark:text-zinc-100 hover:text-emerald-600 text-left">{m.title}</button>
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {new Date(m.meeting_at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })} · {relDay(m.meeting_at)}
                  {m.type === 'deal' && m.contact_name ? ` · ${m.contact_name}` : ''}
                </div>
              </div>
              {m.meeting_link && <a href={m.meeting_link} target="_blank" rel="noopener noreferrer" className={btn}><ArrowSquareOut size={13} /> Join</a>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ── Templates ───────────────────────────────────────────────────

const VARS = ['{{first_name}}', '{{name}}', '{{category}}', '{{offer}}', '{{next_step}}', '{{last_asset}}', '{{followup_number}}']

function Templates({ canEdit, showToast }) {
  const [list, setList] = useState(null)
  const [editing, setEditing] = useState(null)
  const load = useCallback(() => getFollowupTemplates().then(setList).catch(e => showToast(e.message, true)), [showToast])
  useEffect(() => { load() }, [load])
  const segments = [...new Set((list || []).map(t => t.segment).filter(Boolean))]

  const save = async () => {
    try {
      if (editing.id) await updateFollowupTemplate(editing.id, editing)
      else await createFollowupTemplate(editing)
      setEditing(null); load(); showToast('Template saved.')
    } catch (e) { showToast(e.message, true) }
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-500 dark:text-zinc-400">
        One template per segment (and optionally per follow-up number). Set a contact's segment on their page; "Use a template" and "Write with AI"
        pick the matching one. Variables: {VARS.join(' ')}.
      </p>
      {canEdit && !editing && <button onClick={() => setEditing({ name: '', segment: '', step: null, body: '' })} className={btn}><Plus size={13} /> New template</button>}
      {editing && (
        <div className={`${card} p-4 space-y-2`}>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input value={editing.name} onChange={e => setEditing({ ...editing, name: e.target.value })} placeholder="Name, e.g. Agency KSA · 1st follow-up" className={input} />
            <input value={editing.segment} onChange={e => setEditing({ ...editing, segment: e.target.value })} placeholder="Segment (empty = any)" list="ftpl-segments" className={input} />
            <input type="number" min={1} max={20} value={editing.step ?? ''} onChange={e => setEditing({ ...editing, step: e.target.value ? Number(e.target.value) : null })} placeholder="Follow-up # (empty = any)" className={input} />
          </div>
          <datalist id="ftpl-segments">{segments.map(s => <option key={s} value={s} />)}</datalist>
          <textarea value={editing.body} onChange={e => setEditing({ ...editing, body: e.target.value })} rows={5} dir="auto" placeholder="Hi {{first_name}}, …" className={input} />
          <div className="flex justify-end gap-2">
            <button onClick={() => setEditing(null)} className={btn}>Cancel</button>
            <button onClick={save} className={primaryBtn}>Save</button>
          </div>
        </div>
      )}
      {list && list.length === 0 && !editing && <div className={`${card} p-6 text-xs text-zinc-500 dark:text-zinc-400`}>No templates yet.</div>}
      {list && list.length > 0 && (
        <ul className={`${card} divide-y divide-zinc-100 dark:divide-zinc-800`}>
          {list.map(t => (
            <li key={t.id} className="p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium text-zinc-900 dark:text-zinc-100" dir="auto">{t.name}</span>
                <span className="text-[11px] px-1.5 h-5 inline-flex items-center rounded bg-zinc-100 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300">{t.segment || 'any segment'}</span>
                {t.step && <span className="text-[11px] text-zinc-500">follow-up #{t.step}</span>}
                {canEdit && (
                  <span className="ml-auto flex gap-2">
                    <button onClick={() => setEditing({ ...t })} className="text-zinc-400 hover:text-emerald-600"><PencilSimple size={14} /></button>
                    <button onClick={async () => { if (!window.confirm(`Delete "${t.name}"?`)) return; try { await deleteFollowupTemplate(t.id); load() } catch (e) { showToast(e.message, true) } }} className="text-zinc-400 hover:text-red-600"><Trash size={14} /></button>
                  </span>
                )}
              </div>
              <p dir="auto" className="mt-1 text-xs text-zinc-600 dark:text-zinc-300 whitespace-pre-wrap break-words">{t.body}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// ── Assets ──────────────────────────────────────────────────────

const KIND_ICON = { pdf: FilePdf, video: VideoCamera, image: ImageIcon, link: LinkSimple, other: File }
export const AssetIcon = ({ kind, size = 14 }) => { const I = KIND_ICON[kind] || File; return <I size={size} className="text-zinc-400 shrink-0" /> }

function Assets({ canEdit, showToast }) {
  const [list, setList] = useState(null)
  const [link, setLink] = useState({ name: '', url: '', kind: 'link' })
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef(null)
  const load = useCallback(() => getAssets().then(setList).catch(e => showToast(e.message, true)), [showToast])
  useEffect(() => { load() }, [load])

  const addLink = async () => {
    try { await createLinkAsset(link); setLink({ name: '', url: '', kind: 'link' }); load(); showToast('Added.') } catch (e) { showToast(e.message, true) }
  }
  const upload = async (f) => {
    if (!f) return
    setUploading(true)
    try { await uploadAsset(f); load(); showToast('Uploaded.') } catch (e) { showToast(e.message, true) }
    setUploading(false)
    if (fileRef.current) fileRef.current.value = ''
  }

  return (
    <div className="space-y-3">
      <p className="text-xs text-zinc-500 dark:text-zinc-400">PDFs, videos and demo links you send to contacts. Attach one from a contact page to log that it was sent; sending itself stays in your hands.</p>
      {canEdit && (
        <div className={`${card} p-4 space-y-2`}>
          <div className="grid grid-cols-1 sm:grid-cols-[1fr_1.4fr_auto_auto] gap-2">
            <input value={link.name} onChange={e => setLink({ ...link, name: e.target.value })} placeholder="Name, e.g. Live demo" className={input} />
            <input value={link.url} onChange={e => setLink({ ...link, url: e.target.value })} placeholder="https://…" className={input} />
            <select value={link.kind} onChange={e => setLink({ ...link, kind: e.target.value })} className="h-9 px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs">
              {['link', 'video', 'pdf', 'image', 'other'].map(k => <option key={k} value={k}>{k}</option>)}
            </select>
            <button onClick={addLink} disabled={!link.name || !link.url} className={primaryBtn}><Plus size={13} /> Add link</button>
          </div>
          <div className="flex items-center gap-2">
            <input ref={fileRef} type="file" className="hidden" onChange={e => upload(e.target.files?.[0])} />
            <button onClick={() => fileRef.current?.click()} disabled={uploading} className={btn}><UploadSimple size={13} /> {uploading ? 'Uploading…' : 'Upload a file'}</button>
            <span className="text-[11px] text-zinc-500">Up to 50 MB. Long videos: put them on YouTube or Drive and add the link.</span>
          </div>
        </div>
      )}
      {list && (list.length === 0
        ? <div className={`${card} p-6 text-xs text-zinc-500 dark:text-zinc-400`}>No assets yet.</div>
        : (
          <ul className={`${card} divide-y divide-zinc-100 dark:divide-zinc-800`}>
            {list.map(a => (
              <li key={a.id} className="px-4 py-3 flex items-center gap-3 min-w-0">
                <AssetIcon kind={a.kind} size={18} />
                <div className="min-w-0 flex-1">
                  <a href={a.has_file ? assetFileUrl(a.id) : a.url} target="_blank" rel="noopener noreferrer" dir="auto" className="text-sm text-zinc-900 dark:text-zinc-100 hover:text-emerald-600 break-words">{a.name}</a>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400 truncate">{a.kind} · {a.has_file ? a.file_name : a.url} · sent {a.times_sent}×</div>
                </div>
                {canEdit && <button onClick={async () => { if (!window.confirm(`Delete "${a.name}"? What was already sent stays in each contact's history.`)) return; try { await deleteAsset(a.id); load() } catch (e) { showToast(e.message, true) } }} className="text-zinc-400 hover:text-red-600"><Trash size={14} /></button>}
              </li>
            ))}
          </ul>
        ))}
    </div>
  )
}

// ── Reports ─────────────────────────────────────────────────────

const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '–')

function Reports({ showToast }) {
  const [by, setBy] = useState('segment')
  const [funnel, setFunnel] = useState(null)
  const [templates, setTemplates] = useState(null)
  const [replyTime, setReplyTime] = useState(null)
  useEffect(() => { getFunnelReport(by).then(setFunnel).catch(e => showToast(e.message, true)) }, [by, showToast])
  useEffect(() => {
    getTemplateReport().then(r => setTemplates(r.rows)).catch(() => {})
    getReplyTimeReport().then(setReplyTime).catch(() => {})
  }, [])
  const labels = { sent: 'Sent', delivered: 'Delivered', replied: 'Replied', interested: 'Interested', meeting: 'Meeting', won: 'Won' }
  const hours = (h) => h === null || h === undefined ? '–' : h < 48 ? `${h} h` : `${Math.round(h / 24 * 10) / 10} days`

  return (
    <div className="space-y-4">
      <div className={`${card} p-4`}>
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Funnel</h2>
          <div className="flex gap-1">
            {[['segment', 'Segment'], ['country', 'Country'], ['opening', 'Opening line']].map(([k, l]) => (
              <button key={k} onClick={() => setBy(k)} className={`px-2.5 h-7 rounded-md text-xs ${by === k ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 font-medium' : 'text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200'}`}>{l}</button>
            ))}
          </div>
        </div>
        {funnel && (
          <>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 mb-4">
              {funnel.steps.map(s => (
                <div key={s} className="rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-2.5 py-2">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">{labels[s]}</div>
                  <div className="text-base font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{funnel.total[s]}</div>
                  <div className="text-[10px] text-zinc-500 tabular-nums">{s === 'sent' ? ' ' : pct(funnel.total[s], funnel.total.sent)}</div>
                </div>
              ))}
            </div>
            <div className="overflow-x-auto -mx-4 px-4">
              <table className="w-full text-xs min-w-[520px]">
                <thead><tr className="text-left text-[11px] text-zinc-500 dark:text-zinc-400"><th className="py-1.5 pr-2 font-medium">{by === 'opening' ? 'Opening' : by === 'country' ? 'Country' : 'Segment'}</th>{funnel.steps.map(s => <th key={s} className="py-1.5 px-2 font-medium text-right">{labels[s]}</th>)}</tr></thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {funnel.rows.map(r => (
                    <tr key={r.key}>
                      <td dir="auto" className="py-1.5 pr-2 text-zinc-800 dark:text-zinc-200 max-w-[220px] truncate">{r.key}</td>
                      {funnel.steps.map(s => <td key={s} className="py-1.5 px-2 text-right tabular-nums text-zinc-700 dark:text-zinc-300">{r[s]}{s !== 'sent' && r.sent ? <span className="text-zinc-400"> · {pct(r[s], r.sent)}</span> : ''}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className={`${card} p-4`}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Reply rate per follow-up template</h2>
          {!templates?.length ? <p className="text-xs text-zinc-500 dark:text-zinc-400">No follow-ups sent yet.</p> : (
            <ul className="space-y-1.5">
              {templates.map(t => (
                <li key={t.template_id || t.name} className="flex items-center gap-2 text-xs">
                  <span dir="auto" className="flex-1 min-w-0 truncate text-zinc-800 dark:text-zinc-200">{t.name}{t.segment ? <span className="text-zinc-400"> · {t.segment}</span> : ''}</span>
                  <span className="tabular-nums text-zinc-500">{t.replied}/{t.sent}</span>
                  <span className="tabular-nums font-medium w-10 text-right text-zinc-900 dark:text-zinc-100">{pct(t.replied, t.sent)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div className={`${card} p-4`}>
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-2">Time to first reply</h2>
          {replyTime && (
            <>
              <p className="text-xs text-zinc-600 dark:text-zinc-300">
                {replyTime.replies} of {replyTime.contacted} contacted replied · median <b>{hours(replyTime.median_hours)}</b> · average {hours(replyTime.average_hours)}
              </p>
              <ul className="mt-2 space-y-1">
                {replyTime.buckets.map(b => {
                  const max = Math.max(1, ...replyTime.buckets.map(x => x.count))
                  return (
                    <li key={b.label} className="flex items-center gap-2 text-[11px]">
                      <span className="w-24 text-zinc-500 dark:text-zinc-400">{b.label}</span>
                      <span className="flex-1 h-2 rounded bg-zinc-100 dark:bg-zinc-800 overflow-hidden"><span className="block h-full bg-emerald-500" style={{ width: `${(b.count / max) * 100}%` }} /></span>
                      <span className="w-6 text-right tabular-nums text-zinc-700 dark:text-zinc-300">{b.count}</span>
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

