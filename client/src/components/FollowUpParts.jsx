import { useState, useEffect } from 'react'
import { Sparkle, Spinner, X, PaperPlaneTilt, Warning, WhatsappLogo, EnvelopeSimple, DeviceMobile, Copy, CalendarPlus, CalendarCheck } from '@phosphor-icons/react'
import { updateLead, aiFollowupDraft, fillFollowupTemplate, sendFollowup, getFollowupTemplates, emailContact, getFollowupSettings, getContactSchedule, scheduleFollowup, unscheduleFollowup } from '../api'
import { copyText } from '../clipboard'

export const TEMPS = {
  hot: { label: 'Hot', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  warm: { label: 'Warm', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  partner: { label: 'Partner', cls: 'bg-violet-100 text-violet-700 dark:bg-violet-900/30 dark:text-violet-300' },
  cold: { label: 'Cold', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300' },
}

export const btn = 'inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-xs font-medium border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 transition-colors disabled:opacity-50'
export const primaryBtn = 'inline-flex items-center gap-1.5 px-3 h-8 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50'
export const input = 'w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40 focus:border-emerald-500'

export function TempBadge({ temp }) {
  const t = TEMPS[temp]
  if (!t) return null
  return <span className={`inline-flex items-center px-1.5 h-5 rounded text-[10px] font-medium ${t.cls}`}>{t.label}</span>
}

// "in 3 days", "2 days ago", "today"
export function relDay(ts, now = Date.now()) {
  if (!ts) return ''
  const day = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
  const diff = Math.round((day(ts) - day(now)) / 86400000)
  if (diff === 0) return 'today'
  if (diff === 1) return 'tomorrow'
  if (diff === -1) return 'yesterday'
  return diff > 0 ? `in ${diff} days` : `${-diff} days ago`
}

export function ago(ts, now = Date.now()) {
  if (!ts) return ''
  const m = Math.round((now - ts) / 60000)
  if (m < 60) return `${Math.max(m, 1)} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  return relDay(ts, now)
}

// Edit a follow-up draft: type it, fill in a template, or let the AI write it from the chat history. Saves on the contact.
export function DraftEditor({ contact, onSaved, onCancel, showToast, aiEnabled = true }) {
  const [text, setText] = useState(contact.followup_message || '')
  const [templateId, setTemplateId] = useState(contact.followup_template_id || null)
  const [templates, setTemplates] = useState([])
  const [busy, setBusy] = useState(null)
  const [instructions, setInstructions] = useState('')

  useEffect(() => { getFollowupTemplates().then(setTemplates).catch(() => {}) }, [])
  const fits = templates.filter(t => !t.segment || t.segment === (contact.segment || ''))

  const useTemplate = async (id) => {
    setBusy('template')
    try { const r = await fillFollowupTemplate(contact.id, id || undefined); setText(r.text); setTemplateId(r.template_id) } catch (e) { showToast(e.message, true) }
    setBusy(null)
  }
  const ai = async () => {
    setBusy('ai')
    try { const r = await aiFollowupDraft(contact.id, instructions, templateId); setText(r.text); setTemplateId(r.template_id) } catch (e) { showToast(e.message, true) }
    setBusy(null)
  }
  const save = async () => {
    setBusy('save')
    try {
      await updateLead(contact.id, { followup_message: text, followup_template_id: text.trim() ? templateId : null })
      onSaved({ followup_message: text, followup_template_id: text.trim() ? templateId : null })
      showToast('Follow-up saved.')
    } catch (e) { showToast(e.message, true) }
    setBusy(null)
  }

  return (
    <div className="space-y-2">
      <textarea value={text} onChange={e => setText(e.target.value)} rows={5} dir="auto" autoFocus placeholder="The next message to send them…" className={input} />
      <div className="flex flex-wrap items-center gap-2">
        {fits.length > 0 && (
          <select value="" onChange={e => e.target.value && useTemplate(e.target.value)} disabled={!!busy}
            className="h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-700 dark:text-zinc-300 max-w-[200px]">
            <option value="">Use a template…</option>
            {fits.map(t => <option key={t.id} value={t.id}>{t.name}{t.step ? ` (#${t.step})` : ''}</option>)}
          </select>
        )}
        {aiEnabled && (
          <>
            <input value={instructions} onChange={e => setInstructions(e.target.value)} placeholder="AI: optional instructions" dir="auto"
              className="h-8 px-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-700 dark:text-zinc-300 flex-1 min-w-[140px]" />
            <button onClick={ai} disabled={!!busy} className={btn}>
              {busy === 'ai' ? <Spinner size={13} className="animate-spin" /> : <Sparkle size={13} className="text-violet-500" />} Write with AI
            </button>
          </>
        )}
      </div>
      <div className="flex gap-2 justify-end">
        {onCancel && <button onClick={onCancel} className={btn}>Cancel</button>}
        <button onClick={save} disabled={!!busy} className={primaryBtn}>{busy === 'save' ? 'Saving…' : 'Save draft'}</button>
      </div>
    </div>
  )
}

// Last look before a real WhatsApp message goes out. The server applies the anti-ban rules and says why if it refuses.
export function SendReview({ contact, close, showToast, onSent }) {
  const [text, setText] = useState(contact.followup_message || '')
  const [sending, setSending] = useState(false)
  const [refused, setRefused] = useState(null)
  const replying = contact.last_inbound_at && contact.last_inbound_at > (contact.last_outbound_at || 0)

  const send = async () => {
    setSending(true); setRefused(null)
    try {
      const templateId = text === (contact.followup_message || '') ? undefined : null
      const r = await sendFollowup(contact.id, text, templateId)
      showToast('Sent.')
      onSent(r.contact)
      close()
    } catch (e) { setRefused(e.message) }
    setSending(false)
  }

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={sending ? undefined : close}>
      <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 h-12 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate" dir="auto">Send to {contact.name}</h2>
          {!sending && <button onClick={close} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>}
        </div>
        <div className="p-5 space-y-3">
          {contact.last_in && (
            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
              They wrote {ago(contact.last_in.at)}:
              <p dir="auto" className="mt-1 text-xs text-zinc-700 dark:text-zinc-300 rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-2.5 py-1.5 whitespace-pre-wrap break-words">{contact.last_in.text}</p>
            </div>
          )}
          <textarea value={text} onChange={e => setText(e.target.value)} rows={6} dir="auto" className={input} />
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {replying
              ? 'A reply: goes out at once (with a short human pause while the number is paused), within the reply limit.'
              : 'A follow-up: the anti-ban rules apply (sending hours, limits, no more touches to people who keep ignoring us).'}
            {' '}Sending counts it as follow-up {(contact.followups_sent || 0) + 1} and plans the next one.
          </p>
          {refused && <p className="text-xs text-amber-700 dark:text-amber-400 flex gap-1.5"><Warning size={14} className="shrink-0 mt-px" /> {refused}</p>}
          <div className="flex justify-end gap-2">
            <button onClick={close} disabled={sending} className={btn}>Cancel</button>
            <button onClick={send} disabled={sending || !text.trim()} className={primaryBtn}>
              {sending ? <Spinner size={13} className="animate-spin" /> : <PaperPlaneTilt size={13} />} {sending ? 'Sending…' : 'Send on WhatsApp'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

// One "Send" button for any saved message: asks how to send it. WhatsApp from Pingo (anti-ban rules apply), email
// (when the contact has an address and SMTP is set up), the WhatsApp app on this device, or copy.
let emailEnabledCache = null
export function SendChooser({ contact, text, canSendWa, onWhatsApp, onEmail, close, showToast }) {
  const [emailOn, setEmailOn] = useState(emailEnabledCache)
  useEffect(() => {
    if (emailEnabledCache !== null) return
    getFollowupSettings().then(s => { emailEnabledCache = !!s.email?.enabled; setEmailOn(emailEnabledCache) }).catch(() => setEmailOn(false))
  }, [])
  const digits = String(contact.phone || '').replace(/\D/g, '')
  const dnc = !!contact.do_not_contact
  const options = [
    { key: 'wa', icon: WhatsappLogo, label: 'WhatsApp message', hint: dnc ? 'They opted out (do not contact)' : !digits ? 'No phone number' : !canSendWa ? 'You don\'t have permission to send' : 'Sent from Pingo, with the anti-ban rules', ok: !dnc && !!digits && canSendWa, run: onWhatsApp },
    { key: 'email', icon: EnvelopeSimple, label: 'Email', hint: dnc ? 'They opted out (do not contact)' : !contact.email ? 'No email address on this contact' : emailOn === false ? 'Set up email first: Settings → Follow-ups & email' : contact.email, ok: !dnc && !!contact.email && !!emailOn && canSendWa, run: onEmail },
    { key: 'phone', icon: DeviceMobile, label: 'Open in WhatsApp on this device', hint: 'You send it yourself, then press "Mark sent"', ok: !!digits && !dnc, run: () => { window.open(`https://wa.me/${digits}?text=${encodeURIComponent(text)}`, '_blank', 'noopener') } },
    { key: 'copy', icon: Copy, label: 'Copy the text', hint: 'Paste it anywhere', ok: true, run: async () => { if (await copyText(text)) showToast('Copied.'); else showToast('Could not copy — select the text and copy it manually.', true) } },
  ]
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={close}>
      <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-sm shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 h-12 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate" dir="auto">How do you want to send it?</h2>
          <button onClick={close} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>
        </div>
        <div className="p-3 space-y-1">
          <p dir="auto" className="mx-2 mb-2 text-[11px] text-zinc-500 dark:text-zinc-400 line-clamp-2">{text}</p>
          {options.map(o => (
            <button key={o.key} disabled={!o.ok} onClick={() => { close(); o.run() }}
              className="w-full flex items-start gap-3 px-3 py-2.5 rounded-lg text-left hover:bg-zinc-50 dark:hover:bg-zinc-800/60 disabled:opacity-45 disabled:hover:bg-transparent disabled:cursor-not-allowed">
              <o.icon size={18} className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span className="min-w-0">
                <span className="block text-xs font-medium text-zinc-900 dark:text-zinc-100">{o.label}</span>
                <span className="block text-[11px] text-zinc-500 dark:text-zinc-400 truncate">{o.hint}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}

export function EmailModal({ contact, kind = 'followup', close, showToast, onSent }) {
  const [subject, setSubject] = useState('')
  const draft = (kind === 'first' ? contact.message : contact.followup_message) || ''
  const [text, setText] = useState(draft)
  const [asFollowup, setAsFollowup] = useState(kind !== 'first')
  const [sending, setSending] = useState(false)
  const send = async () => {
    setSending(true)
    try {
      await emailContact(contact.id, { subject, text, followup: asFollowup, clear_draft: asFollowup && kind !== 'first' && text === contact.followup_message })
      showToast('Email sent.')
      onSent({ ...contact, ...(asFollowup ? { followups_sent: (contact.followups_sent || 0) + 1 } : {}), last_outbound_at: Date.now() })
      close()
    } catch (e) { showToast(e.message, true) }
    setSending(false)
  }
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={sending ? undefined : close}>
      <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 h-12 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate">Email {contact.email}</h2>
          {!sending && <button onClick={close} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>}
        </div>
        <div className="p-5 space-y-2">
          <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="Subject" dir="auto" className={input} />
          <textarea value={text} onChange={e => setText(e.target.value)} rows={8} dir="auto" className={input} />
          <label className={`flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300 ${kind === 'first' ? 'hidden' : ''}`}>
            <input type="checkbox" checked={asFollowup} onChange={e => setAsFollowup(e.target.checked)} className="accent-emerald-500" /> Count as a follow-up
          </label>
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">Sent from your own mail server (Settings → Email) and logged on the timeline.</p>
          <div className="flex justify-end gap-2">
            <button onClick={close} disabled={sending} className={btn}>Cancel</button>
            <button onClick={send} disabled={sending || !subject.trim() || !text.trim()} className={primaryBtn}>{sending ? <Spinner size={13} className="animate-spin" /> : <EnvelopeSimple size={13} />} Send email</button>
          </div>
        </div>
      </div>
    </div>
  )
}

// ── Scheduling ──────────────────────────────────────────────────

// "Thu 27 Nov, 14:30" in a time zone (the viewer's when tz is empty)
export function fmtTime(ts, tz) {
  try { return new Date(ts).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', ...(tz ? { timeZone: tz } : {}) }) }
  catch { return new Date(ts).toLocaleString() }
}
const toLocalInput = (ts) => { const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16) }

export const SCHED_STATUS = {
  scheduled: { label: 'Scheduled', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300' },
  sending: { label: 'Sending', cls: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300' },
  sent: { label: 'Sent', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  skipped: { label: 'Skipped', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300' },
  cancelled: { label: 'Cancelled', cls: 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300' },
  failed: { label: 'Failed', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
}
export function SchedBadge({ status }) {
  const s = SCHED_STATUS[status] || SCHED_STATUS.scheduled
  return <span className={`inline-flex items-center px-1.5 h-5 rounded text-[10px] font-medium ${s.cls}`}>{s.label}</span>
}

// Schedule this contact's follow-up draft to go out on its own, or show / change / cancel the open schedule.
// The time is picked in the viewer's clock; the contact's local time is shown next to it.
export function ScheduleControl({ contact, scheduled, canSchedule, showToast, onChange }) {
  const [open, setOpen] = useState(false)
  const [tz, setTz] = useState(null)
  const [when, setWhen] = useState('')
  const [busy, setBusy] = useState(false)
  const draft = contact.followup_message || ''

  const start = async () => {
    setOpen(true)
    const base = scheduled?.send_at || (() => { const d = new Date(Date.now() + 86400000); d.setHours(11, 0, 0, 0); return d.getTime() })()
    setWhen(toLocalInput(base))
    try { setTz((await getContactSchedule(contact.id)).timezone) } catch { setTz(null) }
  }
  const save = async () => {
    const t = new Date(when).getTime()
    if (!Number.isFinite(t)) return showToast('Pick a date and time', true)
    setBusy(true)
    try { const item = await scheduleFollowup(contact.id, t, draft); setOpen(false); showToast(`Scheduled for ${fmtTime(item.send_at)}.`); onChange?.(item) } catch (e) { showToast(e.message, true) }
    setBusy(false)
  }
  const cancel = async () => {
    if (!window.confirm('Cancel the scheduled follow-up? The draft stays.')) return
    try { await unscheduleFollowup(contact.id); showToast('Schedule cancelled.'); onChange?.(null) } catch (e) { showToast(e.message, true) }
  }
  const t = when ? new Date(when).getTime() : null

  return (
    <div className="mt-2">
      {scheduled && !open && (
        <div className="flex flex-wrap items-center gap-2 text-[11px] text-sky-700 dark:text-sky-300">
          <CalendarCheck size={14} /> <SchedBadge status={scheduled.status} />
          <span>goes out {fmtTime(scheduled.send_at)} ({relDay(scheduled.send_at)})</span>
          {scheduled.reason && <span className="text-amber-700 dark:text-amber-300" dir="auto">{scheduled.reason}</span>}
          {canSchedule && scheduled.status === 'scheduled' && <>
            <button onClick={start} className="font-medium underline">Change</button>
            <button onClick={cancel} className="underline">Cancel</button>
          </>}
        </div>
      )}
      {!scheduled && !open && canSchedule && (
        <button onClick={start} disabled={!draft} title={draft ? 'Send it on its own at a time you pick' : 'Write a draft first'} className={btn}><CalendarPlus size={13} /> Schedule</button>
      )}
      {open && (
        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 dark:border-zinc-700 bg-zinc-50 dark:bg-zinc-800/40 p-2">
          <input type="datetime-local" value={when} onChange={e => setWhen(e.target.value)} className="h-8 px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100" />
          {tz && t && <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Their time: {fmtTime(t, tz)} ({tz})</span>}
          <span className="ml-auto flex gap-2">
            <button onClick={() => setOpen(false)} className={btn}>Close</button>
            <button onClick={save} disabled={busy || !when} className={primaryBtn}><CalendarPlus size={13} /> {scheduled ? 'Reschedule' : 'Schedule'}</button>
          </span>
          <p className="basis-full text-[10px] text-zinc-500 dark:text-zinc-400">It goes out through the same anti-ban rules as Send: outside their sending hours or over a limit it waits and tries again; if they write first it is skipped.</p>
        </div>
      )}
    </div>
  )
}
