import { useState, useEffect } from 'react'
import { PencilSimple, PaperPlaneTilt, Check, Plus, X, Sparkle, ArrowSquareOut } from '@phosphor-icons/react'
import { updateLead, markFollowupSent, getAssets, logContactAsset, removeContactAsset, applyStageSuggestion, getFollowupTemplates, assetFileUrl, getContactSchedule } from '../api'
import { formatDate, toDateInput, fromDateInput } from '../format'
import { Panel } from './RecordParts'
import { TempBadge, TEMPS, DraftEditor, SendReview, SendChooser, EmailModal, ScheduleControl, relDay, ago, btn, primaryBtn, input } from './FollowUpParts'
import { AssetIcon } from './FollowUps'

const link = 'inline-flex items-center gap-1 text-[11px] font-medium text-emerald-600 dark:text-emerald-400 hover:underline'
const toLocalInput = (ts) => { if (!ts) return ''; const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16) }

// AI stage suggestion from the last reply: apply or dismiss
export function StageSuggestion({ contact, canEdit, showToast, onChange }) {
  if (!contact.stage_suggestion || !canEdit) return null
  const act = async (accept) => { try { onChange(await applyStageSuggestion(contact.id, accept)) } catch (e) { showToast(e.message, true) } }
  return (
    <div className="mb-4 rounded-xl border border-violet-200 dark:border-violet-900/50 bg-violet-50 dark:bg-violet-950/30 px-4 py-2.5 flex flex-wrap items-center gap-2 text-xs text-violet-800 dark:text-violet-200">
      <Sparkle size={14} /> From their last reply, the AI suggests moving them to <b>{contact.stage_suggestion_name || 'another stage'}</b>.
      <span className="ml-auto flex gap-2">
        <button onClick={() => act(true)} className="font-medium underline">Apply</button>
        <button onClick={() => act(false)} className="underline">Dismiss</button>
      </span>
    </div>
  )
}

// The follow-up side of a contact, next to the first-outreach Message panel.
export function FollowUpPanel({ contact, digits, user, canEdit, canSend, showToast, onChange }) {
  const [editing, setEditing] = useState(false)
  const [details, setDetails] = useState(false)
  const [reviewing, setReviewing] = useState(false)
  const [emailing, setEmailing] = useState(false)
  const [choosing, setChoosing] = useState(false)
  const [scheduled, setScheduled] = useState(null)
  const c = contact
  useEffect(() => { getContactSchedule(c.id).then(r => setScheduled(r.item)).catch(() => {}) }, [c.id, c.followups_sent])
  const draft = c.followup_message || ''
  const waitingForUs = c.last_inbound_at && c.last_inbound_at > (c.last_outbound_at || 0)
  const due = c.next_followup_at && c.next_followup_at <= new Date().setHours(23, 59, 59, 999)

  const markSent = async () => { try { onChange(await markFollowupSent(c.id)); showToast('Counted as sent.') } catch (e) { showToast(e.message, true) } }

  return (
    <Panel title={<span className="inline-flex items-center gap-2">Follow-up <TempBadge temp={c.temperature} /></span>}
      action={canEdit && !editing && <button onClick={() => setEditing(true)} className={link}><PencilSimple size={11} /> {draft ? 'Edit' : 'Write'}</button>}>
      <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-zinc-500 dark:text-zinc-400 mb-2">
        {waitingForUs && <span className="font-medium text-emerald-700 dark:text-emerald-400">They replied {ago(c.last_inbound_at)}: your turn</span>}
        <span className={due && !waitingForUs ? 'font-medium text-red-600 dark:text-red-400' : ''}>
          Next: {c.next_followup_at ? `${formatDate(c.next_followup_at)} (${relDay(c.next_followup_at)})` : 'not planned'}
        </span>
        <span>{c.followups_sent || 0} sent</span>
        {c.last_outbound_at && <span>We wrote {ago(c.last_outbound_at)}</span>}
        {c.last_inbound_at && <span>They wrote {ago(c.last_inbound_at)}</span>}
      </div>

      {editing
        ? <DraftEditor contact={c} showToast={showToast} onCancel={() => setEditing(false)} onSaved={(d) => { onChange({ ...c, ...d }); setEditing(false) }} />
        : draft
          ? <p dir="auto" className="text-xs text-zinc-700 dark:text-zinc-300 whitespace-pre-wrap break-words">{draft}</p>
          : <p className="text-xs text-zinc-500 dark:text-zinc-400">No follow-up draft. Write one, use a template, or let the AI write it from the chat.</p>}

      {!editing && (
        <div className="mt-3 flex flex-wrap gap-2">
          {draft && <button onClick={() => setChoosing(true)} className={primaryBtn}><PaperPlaneTilt size={13} /> Send</button>}
          {canEdit && <button onClick={markSent} className={btn} title="You sent it yourself: count it and plan the next one"><Check size={13} /> Mark sent</button>}
        </div>
      )}
      {!editing && <ScheduleControl contact={c} scheduled={scheduled} canSchedule={canSend} showToast={showToast} onChange={setScheduled} />}

      <div className="mt-4 pt-3 border-t border-zinc-100 dark:border-zinc-800">
        {details
          ? <DetailsForm contact={c} showToast={showToast} onSaved={(x) => { onChange(x); setDetails(false) }} onCancel={() => setDetails(false)} />
          : (
            <>
              <dl className="grid grid-cols-[110px_1fr] gap-x-3 gap-y-1.5 text-xs">
                <dt className="text-zinc-500 dark:text-zinc-400">Next step</dt><dd dir="auto" className="text-zinc-800 dark:text-zinc-200 break-words">{c.next_step || '–'}</dd>
                <dt className="text-zinc-500 dark:text-zinc-400">Offer quoted</dt><dd dir="auto" className="text-zinc-800 dark:text-zinc-200 break-words">{c.offer_quoted || '–'}</dd>
                <dt className="text-zinc-500 dark:text-zinc-400">Segment</dt><dd className="text-zinc-800 dark:text-zinc-200">{c.segment || '–'}</dd>
                <dt className="text-zinc-500 dark:text-zinc-400">Meeting</dt>
                <dd className="text-zinc-800 dark:text-zinc-200">
                  {c.meeting_at ? new Date(c.meeting_at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '–'}
                  {c.meeting_link && <a href={c.meeting_link} target="_blank" rel="noopener noreferrer" className="ml-2 inline-flex items-center gap-0.5 text-emerald-600 hover:underline"><ArrowSquareOut size={11} /> Join</a>}
                </dd>
              </dl>
              {canEdit && <button onClick={() => setDetails(true)} className={`${link} mt-2`}><PencilSimple size={11} /> Edit details</button>}
            </>
          )}
      </div>

      <AssetsSent contact={c} canEdit={canEdit} showToast={showToast} onChange={onChange} />

      {choosing && <SendChooser contact={c} text={draft} canSendWa={canSend} close={() => setChoosing(false)} showToast={showToast}
        onWhatsApp={() => setReviewing(true)} onEmail={() => setEmailing(true)} />}
      {reviewing && <SendReview contact={c} close={() => setReviewing(false)} showToast={showToast} onSent={(x) => onChange(x)} />}
      {emailing && <EmailModal contact={c} kind="followup" close={() => setEmailing(false)} showToast={showToast} onSent={(x) => onChange(x)} />}
    </Panel>
  )
}

function DetailsForm({ contact, showToast, onSaved, onCancel }) {
  const [f, setF] = useState({
    next_followup_at: toDateInput(contact.next_followup_at), temperature: contact.temperature || '', next_step: contact.next_step || '',
    offer_quoted: contact.offer_quoted || '', segment: contact.segment || '', followups_sent: contact.followups_sent || 0,
    meeting_at: toLocalInput(contact.meeting_at), meeting_link: contact.meeting_link || '',
  })
  const [segments, setSegments] = useState([])
  const [saving, setSaving] = useState(false)
  useEffect(() => { getFollowupTemplates().then(t => setSegments([...new Set(t.map(x => x.segment).filter(Boolean))])).catch(() => {}) }, [])
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value })
  const save = async () => {
    setSaving(true)
    try {
      const x = await updateLead(contact.id, {
        next_followup_at: fromDateInput(f.next_followup_at), temperature: f.temperature || null, next_step: f.next_step, offer_quoted: f.offer_quoted,
        segment: f.segment, followups_sent: Number(f.followups_sent) || 0, meeting_at: f.meeting_at ? new Date(f.meeting_at).getTime() : null, meeting_link: f.meeting_link,
      })
      onSaved(x)
      showToast('Saved.')
    } catch (e) { showToast(e.message, true) }
    setSaving(false)
  }
  const row = (label, el) => <label className="grid grid-cols-[110px_1fr] items-center gap-3 text-xs"><span className="text-zinc-500 dark:text-zinc-400">{label}</span>{el}</label>
  const small = `${input} py-1.5`
  return (
    <div className="space-y-2">
      {row('Next follow-up', <input type="date" value={f.next_followup_at} onChange={set('next_followup_at')} className={small} />)}
      {row('Temperature', (
        <select value={f.temperature} onChange={set('temperature')} className={small}>
          <option value="">–</option>
          {Object.entries(TEMPS).map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
        </select>
      ))}
      {row('Next step', <input value={f.next_step} onChange={set('next_step')} dir="auto" className={small} />)}
      {row('Offer quoted', <input value={f.offer_quoted} onChange={set('offer_quoted')} dir="auto" className={small} />)}
      {row('Segment', <><input value={f.segment} onChange={set('segment')} list="contact-segments" placeholder="e.g. agency_ksa" className={small} /><datalist id="contact-segments">{segments.map(s => <option key={s} value={s} />)}</datalist></>)}
      {row('Follow-ups sent', <input type="number" min={0} max={100} value={f.followups_sent} onChange={set('followups_sent')} className={small} />)}
      {row('Meeting', <input type="datetime-local" value={f.meeting_at} onChange={set('meeting_at')} className={small} />)}
      {row('Meeting link', <input value={f.meeting_link} onChange={set('meeting_link')} placeholder="https://meet.google.com/…" className={small} />)}
      <div className="flex justify-end gap-2 pt-1">
        <button onClick={onCancel} className={btn}>Cancel</button>
        <button onClick={save} disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </div>
  )
}

// What was already sent to them (video, PDF, demo link…), from the library or described by hand
function AssetsSent({ contact, canEdit, showToast, onChange }) {
  const [adding, setAdding] = useState(false)
  const [library, setLibrary] = useState([])
  const [pick, setPick] = useState('')
  const [manual, setManual] = useState({ name: '', kind: 'other' })
  const list = contact.assets_sent || []
  useEffect(() => { if (adding) getAssets().then(setLibrary).catch(() => {}) }, [adding])

  const add = async () => {
    try {
      const item = await logContactAsset(contact.id, pick ? { asset_id: pick } : manual)
      onChange({ ...contact, assets_sent: [item, ...list] })
      setAdding(false); setPick(''); setManual({ name: '', kind: 'other' })
    } catch (e) { showToast(e.message, true) }
  }
  const remove = async (id) => {
    try { await removeContactAsset(contact.id, id); onChange({ ...contact, assets_sent: list.filter(a => a.id !== id) }) } catch (e) { showToast(e.message, true) }
  }
  const chosen = library.find(a => a.id === pick)

  return (
    <div className="mt-4 pt-3 border-t border-zinc-100 dark:border-zinc-800">
      <div className="flex items-center justify-between mb-1.5">
        <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">Sent so far</span>
        {canEdit && !adding && <button onClick={() => setAdding(true)} className={link}><Plus size={11} weight="bold" /> Attach</button>}
      </div>
      {adding && (
        <div className="space-y-2 mb-2">
          <select value={pick} onChange={e => setPick(e.target.value)} className={`${input} py-1.5`}>
            <option value="">Describe it instead…</option>
            {library.map(a => <option key={a.id} value={a.id}>{a.name} ({a.kind})</option>)}
          </select>
          {!pick && (
            <div className="flex gap-2">
              <input value={manual.name} onChange={e => setManual({ ...manual, name: e.target.value })} placeholder="What, e.g. 3 portfolio screenshots" dir="auto" className={`${input} py-1.5`} />
              <select value={manual.kind} onChange={e => setManual({ ...manual, kind: e.target.value })} className="h-8 px-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs">
                {['other', 'video', 'pdf', 'link', 'image'].map(k => <option key={k} value={k}>{k}</option>)}
              </select>
            </div>
          )}
          {chosen && (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Send it yourself: <a href={chosen.has_file ? assetFileUrl(chosen.id) : chosen.url} target="_blank" rel="noopener noreferrer" className="text-emerald-600 hover:underline">{chosen.has_file ? 'open the file' : chosen.url}</a>, then log it here.
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button onClick={() => setAdding(false)} className={btn}>Cancel</button>
            <button onClick={add} disabled={!pick && !manual.name.trim()} className={primaryBtn}>Log as sent</button>
          </div>
        </div>
      )}
      {list.length === 0 ? <p className="text-xs text-zinc-400">Nothing logged.</p> : (
        <ul className="space-y-1">
          {list.map(a => (
            <li key={a.id} className="flex items-center gap-2 text-xs">
              <AssetIcon kind={a.kind} size={13} />
              {a.url ? <a href={a.url} target="_blank" rel="noopener noreferrer" dir="auto" className="min-w-0 flex-1 truncate text-zinc-700 dark:text-zinc-300 hover:text-emerald-600">{a.name}</a>
                : <span dir="auto" className="min-w-0 flex-1 truncate text-zinc-700 dark:text-zinc-300">{a.name}</span>}
              <span className="text-[11px] text-zinc-400 shrink-0">{formatDate(a.sent_at)}</span>
              {canEdit && <button onClick={() => remove(a.id)} className="text-zinc-300 hover:text-red-500 shrink-0" title="Remove from the log"><X size={12} /></button>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
