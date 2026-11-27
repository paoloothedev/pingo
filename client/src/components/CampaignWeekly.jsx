import { useEffect, useState } from 'react'
import { getCampaignWeeklyReport } from '../api'

const BREAKDOWNS = [['campaign', 'Campaign'], ['category', 'Business type'], ['country', 'Country'], ['opening', 'Opening line']]
const METRICS = [['sent', 'Contacted'], ['delivered', 'Delivered'], ['replied', 'Replied'], ['meeting', 'Meetings'], ['won', 'Won']]
const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' })
const numberFormat = new Intl.NumberFormat()

export default function CampaignWeekly() {
  const [report, setReport] = useState(null)
  const [by, setBy] = useState('campaign')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let active = true
    setError('')
    getCampaignWeeklyReport().then(data => { if (active) setReport(data) })
      .catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [attempt])

  const suggestion = report?.suggestion
  return (
    <section className="mb-6 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900 sm:p-5">
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold text-zinc-900 dark:text-zinc-100">Weekly campaign report</h2>
        {report && <span className="text-xs text-zinc-500 dark:text-zinc-400">
          {dateFormat.formatRange(new Date(report.start), new Date(report.end))}
        </span>}
      </div>
      {error ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300">
          <p role="alert">{error}</p>
          <button type="button" onClick={() => setAttempt(n => n + 1)} className="font-semibold text-emerald-700 underline dark:text-emerald-400">Retry</button>
        </div>
      ) : !report ? <p className="text-sm text-zinc-500 dark:text-zinc-400">Loading report…</p>
        : report.total.sent === 0 ? <p className="text-sm text-zinc-500 dark:text-zinc-400">No campaign messages were sent in the past 7 days.</p>
          : <>
              <dl className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {METRICS.map(([key, label]) => <div key={key} className="rounded-xl bg-zinc-50 p-2.5 dark:bg-zinc-800/70">
                  <dt className="text-xs text-zinc-500 dark:text-zinc-400">{label}</dt>
                  <dd className="mt-1 text-lg font-semibold text-zinc-900 dark:text-zinc-100">{numberFormat.format(report.total[key])}</dd>
                </div>)}
              </dl>
              <div className="mt-4 rounded-xl bg-emerald-50/70 p-3 text-xs text-emerald-950 dark:bg-emerald-950/40 dark:text-emerald-100">
                <h3 className="font-semibold">Next campaign idea</h3>
                {suggestion ? (
                  <p className="mt-1 break-words">Try another batch of {suggestion.category} contacts in {suggestion.country}. This group recorded
                    {' '}{suggestion.replied} replies, {suggestion.meeting} meetings and {suggestion.won} wins from {suggestion.sent} contacts this week.</p>
                ) : <p className="mt-1">A suggestion appears after at least three contacts in one known business type and country produce a reply, meeting or win.</p>}
              </div>
              <label className="mt-4 flex flex-wrap items-center gap-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                Break down by
                <select value={by} onChange={e => setBy(e.target.value)} className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-950">
                  {BREAKDOWNS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                </select>
              </label>
              <div className="mt-2 overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
                <table className="w-full text-left text-xs text-zinc-700 dark:text-zinc-300">
                  <thead className="bg-zinc-50 dark:bg-zinc-800/70">
                    <tr>
                      <th scope="col" className="px-3 py-2">{BREAKDOWNS.find(([key]) => key === by)[1]}</th>
                      {METRICS.map(([key, label]) => <th key={key} scope="col" className="px-3 py-2 text-right">{label}</th>)}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {report.breakdowns[by].map(row => (
                      <tr key={row.id}>
                        <th scope="row" dir="auto" className="min-w-28 break-words px-3 py-2 font-medium">{row.label}</th>
                        {METRICS.map(([key]) => <td key={key} className="px-3 py-2 text-right tabular-nums">{numberFormat.format(row[key])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">Shows up to ten groups by contacts reached. Outcomes use each contact’s latest campaign send in this period. Country is estimated from the contact’s phone number.</p>
            </>}
    </section>
  )
}
