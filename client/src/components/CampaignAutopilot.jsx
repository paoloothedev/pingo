import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { ArrowClockwise, ArrowSquareOut, Check, Sparkle, X } from '@phosphor-icons/react'
import { campaignReviewImage, getCampaignPreparation, getCampaignPreparations, reviewCampaignPreparation, startCampaignPreparation } from '../api'
import { canI } from '../permissions'

const panel = 'rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-5'
const input = 'w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100'
const primary = 'inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-800 disabled:opacity-45 dark:bg-emerald-600 dark:hover:bg-emerald-500'
const button = 'inline-flex items-center gap-2 rounded-lg border border-zinc-300 px-3 py-2 text-sm text-zinc-700 hover:bg-zinc-100 disabled:opacity-45 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800'
const stage = { queued: 'Queued', searching: 'Finding businesses', reviewing: 'Reviewing websites and preparing drafts', ready: 'Ready for review', failed: 'Preparation stopped' }
const working = run => run && ['queued', 'searching', 'reviewing'].includes(run.status)
const emptyPlan = { name: '', business_type: '', area: '', lead_limit: 10 }

function externalUrl(value) {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : null } catch { return null }
}

export default function CampaignAutopilot({ goView, showToast, refresh }) {
  const canEdit = ['campaigns.edit', 'leads.import', 'leads.edit'].every(permission => canI(permission))
  const [params] = useSearchParams()
  const requested = params.get('prep')
  const [runs, setRuns] = useState([])
  const [selected, setSelected] = useState('')
  const [run, setRun] = useState(null)
  const [error, setError] = useState('')
  const [goal, setGoal] = useState('')
  const [plan, setPlan] = useState(emptyPlan)
  const [structured, setStructured] = useState(false)
  const [starting, setStarting] = useState(false)

  useEffect(() => {
    let active = true
    getCampaignPreparations().then(values => {
      if (active) { setRuns(values); setSelected(current => values.some(v => v.id === requested) ? requested : current || values[0]?.id || '') }
    }).catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [requested])

  useEffect(() => {
    if (!selected) return
    let active = true, timer
    const load = async () => {
      try {
        const value = await getCampaignPreparation(selected)
        if (!active) return
        setRun(value)
        setRuns(current => current.map(item => item.id === value.id ? value : item))
        if (working(value)) timer = setTimeout(load, 4000)
      } catch (err) { if (active) setError(err.message) }
    }
    load()
    return () => { active = false; clearTimeout(timer) }
  }, [selected])

  const start = async event => {
    event.preventDefault()
    setStarting(true); setError('')
    try {
      const value = await startCampaignPreparation({ goal, ...(structured ? { plan } : {}) })
      setRuns(items => [value, ...items].slice(0, 20)); setRun(value); setSelected(value.id); setGoal('')
      refresh?.()
    } catch (err) { setError(err.message) }
    finally { setStarting(false) }
  }

  const save = async (runId, id, body) => {
    const next = await reviewCampaignPreparation(runId, id, body)
    setRun(current => current?.id === next.id ? next : current)
    setRuns(current => current.map(c => c.id === next.id ? next : c))
    refresh?.()
  }

  return (
    <section id="campaign-autopilot" className={panel}>
      <h2 className="flex items-center gap-2 text-lg font-semibold text-zinc-900 dark:text-zinc-100"><Sparkle size={20} /> Campaign autopilot</h2>
      <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">Find businesses, review their public websites, and prepare outreach drafts for your approval.</p>
      {canEdit && <form onSubmit={start} className="mt-4 space-y-3">
        {structured ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {[[ 'name', 'Campaign name', 120 ], [ 'business_type', 'Business type', 90 ], [ 'area', 'City or neighborhood', 120 ]].map(([key, label, limit]) => (
              <label key={key} className="text-sm text-zinc-700 dark:text-zinc-200">{label}
                <input className={`${input} mt-1`} required maxLength={limit} value={plan[key]} onChange={e => setPlan(current => ({ ...current, [key]: e.target.value }))} />
              </label>
            ))}
            <label className="text-sm text-zinc-700 dark:text-zinc-200">Maximum contacts
              <input type="number" className={`${input} mt-1`} min={1} max={20} required value={plan.lead_limit}
                onChange={e => setPlan(current => ({ ...current, lead_limit: e.target.value === '' ? '' : Number(e.target.value) }))} />
            </label>
          </div>
        ) : <label className="block text-sm text-zinc-700 dark:text-zinc-200">Describe your campaign
          <textarea value={goal} onChange={e => setGoal(e.target.value)} className={`${input} mt-1`} rows={3} required maxLength={1000}
            placeholder="Find 12 dentists in Cairo and prepare a website improvement campaign." dir="auto" />
        </label>}
        <div className="flex flex-wrap gap-2">
          <button className={primary} disabled={starting || runs.some(working)}>
            {starting ? <ArrowClockwise className="animate-spin" size={16} /> : <Sparkle size={16} />} {starting ? 'Starting…' : 'Prepare campaign'}
          </button>
          <button type="button" className={button} onClick={() => setStructured(value => !value)}>{structured ? 'Describe in words' : 'Enter search details'}</button>
        </div>
      </form>}
      {error && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {runs.length > 0 && <div className="mt-5 border-t border-zinc-200 pt-4 dark:border-zinc-800">
        <label className="block text-sm text-zinc-700 dark:text-zinc-200">Preparation history
          <select value={selected} onChange={e => { setRun(null); setError(''); setSelected(e.target.value) }} className={`${input} mt-1 sm:max-w-sm`}>
            {runs.map(item => <option key={item.id} value={item.id}>{item.campaign_name || `${item.business_type} · ${item.area}`}</option>)}
          </select>
        </label>
        {run && <div className="mt-4 space-y-3">
          <div role="status" className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <p className="font-semibold text-zinc-900 dark:text-zinc-100">{stage[run.status]}</p>
              <p className="text-xs text-zinc-600 dark:text-zinc-400">{run.reviewed} of {run.total} reviewed · {run.approved} approved · {run.skipped} skipped</p>
            </div>
            <button type="button" className={button} onClick={() => goView(`campaigns/${run.campaign_id}`)}>Open campaign <ArrowSquareOut size={15} /></button>
          </div>
          {run.error && <p className="text-sm text-amber-800 dark:text-amber-300">{run.error}</p>}
          {run.leads?.map(lead => <LeadReview key={lead.id} lead={lead} run={run} canEdit={canEdit} save={save} showToast={showToast} goView={goView} />)}
        </div>}
      </div>}
    </section>
  )
}

function LeadReview({ lead, run, canEdit, save, showToast, goView }) {
  const evidence = lead.audit
  return (
    <article className="rounded-xl border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="break-words font-semibold text-zinc-900 dark:text-zinc-100">{lead.name}</h3>
          <p className="text-xs text-zinc-600 dark:text-zinc-400">{lead.reason}</p>
        </div>
        <button type="button" className="text-sm font-medium text-emerald-700 hover:underline dark:text-emerald-300" onClick={() => goView(`contact/${lead.lead_id}`)}>Open contact</button>
      </div>
      {!evidence ? <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">Website review pending.</p> : <>
        <p className="mt-2 text-sm font-medium text-zinc-800 dark:text-zinc-200">
          {evidence.status === 'checked' ? 'Website checked' : evidence.status === 'missing' ? 'No website listed' : 'Website could not be checked'}
        </p>
        {evidence.pages?.length > 0 && <ul className="mt-2 flex flex-wrap gap-x-3 text-xs text-emerald-700 dark:text-emerald-300">
          {evidence.pages.map(page => externalUrl(page.url) && <li key={page.url}><a href={externalUrl(page.url)} target="_blank" rel="noreferrer" className="break-all underline">{page.title || page.url}</a></li>)}
        </ul>}
        {evidence.findings?.length > 0 && <ul className="mt-2 list-disc space-y-1 ps-4 text-sm text-zinc-700 dark:text-zinc-300">
          {evidence.findings.map((finding, index) => <li key={index}><span className="font-medium">{finding.title}</span> · {finding.evidence}</li>)}
        </ul>}
        {lead.has_screenshot && <details className="mt-2 text-sm text-zinc-700 dark:text-zinc-300">
          <summary className="cursor-pointer">Mobile preview</summary>
          <img className="mt-2 max-w-full rounded-lg border border-zinc-200 dark:border-zinc-700" alt="Mobile text preview of the public website, without its original styles and media"
            loading="lazy" src={campaignReviewImage(run.id, lead.id)} width={390} />
        </details>}
        {lead.sending && <p className="mt-2 text-xs text-zinc-600 dark:text-zinc-400">
          {lead.sending.ok ? 'Passes current local sending rules.' : lead.sending.reason}
          {lead.sending.next_check_at && ` Next check ${new Date(lead.sending.next_check_at).toLocaleString()}.`}
        </p>}
        <DraftReview lead={lead} run={run} canEdit={canEdit} save={save} showToast={showToast} />
      </>}
    </article>
  )
}

function DraftReview({ lead, run, canEdit, save, showToast }) {
  const [draft, setDraft] = useState(lead.draft)
  const [saving, setSaving] = useState(false)
  const decide = async decision => {
    setSaving(true)
    try { await save(run.id, lead.id, { decision, draft }) }
    catch (err) { showToast(err.message, true) }
    finally { setSaving(false) }
  }
  if (lead.decision !== 'pending') return <p className="mt-3 text-sm font-medium text-zinc-700 dark:text-zinc-300">{lead.decision === 'approved' ? 'Approved and added to the campaign' : 'Skipped'}</p>
  return (
    <div className="mt-3 space-y-2">
      <label className="block text-sm text-zinc-700 dark:text-zinc-300">Outreach draft
        <textarea className={`${input} mt-1`} rows={3} maxLength={1000} value={draft} dir="auto" readOnly={!canEdit || working(run)}
          onChange={event => setDraft(event.target.value)} />
      </label>
      {lead.draft_error && <p className="text-xs text-amber-800 dark:text-amber-300">{lead.draft_error}</p>}
      {canEdit && !working(run) && <div className="flex flex-wrap gap-2">
        <button className={primary} disabled={saving || !draft.trim()} type="button" onClick={() => decide('approved')}><Check size={16} /> Approve draft</button>
        <button className={button} disabled={saving} type="button" onClick={() => decide('skipped')}><X size={16} /> Skip lead</button>
      </div>}
    </div>
  )
}
