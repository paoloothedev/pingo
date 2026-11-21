import { useState, useEffect } from 'react'
import { Sparkle, ArrowClockwise, Spinner } from '@phosphor-icons/react'
import { getBrief } from '../api'

const LABEL = { interested: 'interested', question: 'asked a question', not_now: 'not now', not_interested: 'not interested', wrong_number: 'wrong number', opt_out: 'opted out', other: 'other' }

// Dashboard "Today": replies, hot conversations, tasks due, plus a short AI summary when the AI is set up.
export default function TodayBrief({ goView }) {
  const [b, setB] = useState(null)
  const [loading, setLoading] = useState(false)
  const load = async (refresh = false) => {
    setLoading(true)
    try { setB(await getBrief(refresh)) } catch {}
    setLoading(false)
  }
  useEffect(() => { load() }, [])
  if (!b) return null
  const labels = Object.entries(b.by_label || {})
  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-5 bg-white dark:bg-zinc-900/50 mb-6">
      <div className="flex items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Today</h2>
        {b.ai_enabled && (
          <button onClick={() => load(true)} disabled={loading} title="Write the summary again" className="text-zinc-400 hover:text-zinc-600 dark:hover:text-zinc-300">
            {loading ? <Spinner size={13} className="animate-spin" /> : <ArrowClockwise size={13} />}
          </button>
        )}
      </div>
      {b.summary && (
        <p className="mb-4 flex items-start gap-2 text-sm text-zinc-800 dark:text-zinc-200 leading-relaxed" dir="auto">
          <Sparkle size={15} className="text-violet-500 shrink-0 mt-0.5" />{b.summary}
        </p>
      )}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        <button onClick={() => goView('inbox')} className="text-left rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-3 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Replies, last 24 h</div>
          <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{b.replies}</div>
        </button>
        <button onClick={() => goView('inbox')} className="text-left rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-3 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Hot (interested or asking)</div>
          <div className="text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">{(b.by_label?.interested || 0) + (b.by_label?.question || 0)}</div>
        </button>
        <button onClick={() => goView('tasks')} className="text-left rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-3 py-2 hover:bg-zinc-100 dark:hover:bg-zinc-800">
          <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Tasks due today</div>
          <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{b.tasks_due}{b.tasks_overdue > 0 && <span className="text-xs text-red-600 dark:text-red-400 font-medium"> · {b.tasks_overdue} overdue</span>}</div>
        </button>
        <div className="rounded-lg bg-zinc-50 dark:bg-zinc-800/60 px-3 py-2">
          <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Sent, last 24 h</div>
          <div className="text-lg font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">{b.sent_24h}</div>
        </div>
      </div>
      {b.hot?.length > 0 && (
        <ul className="mt-3 space-y-1">
          {b.hot.map(h => (
            <li key={h.id}>
              <button onClick={() => goView(`inbox/${h.id}`)} className="text-xs text-left text-zinc-700 dark:text-zinc-300 hover:text-emerald-600 dark:hover:text-emerald-400" dir="auto">
                <span className="font-medium">{h.name || `+${h.phone}`}</span> · {LABEL[h.ai_label]}{h.ai_summary ? `: ${h.ai_summary}` : ''}
              </button>
            </li>
          ))}
        </ul>
      )}
      {labels.length > 0 && <p className="mt-3 text-[11px] text-zinc-400 dark:text-zinc-500">{labels.map(([k, n]) => `${n} ${LABEL[k] || k}`).join(' · ')}</p>}
      {!b.ai_enabled && (
        <p className="mt-3 text-[11px] text-zinc-500 dark:text-zinc-400">
          Add an AI key under <button onClick={() => goView('settings?tab=ai')} className="underline underline-offset-2">Settings → AI</button> to have replies labelled and a written summary here.
        </p>
      )}
      {b.ai_error && <p className="mt-2 text-[11px] text-amber-600 dark:text-amber-400">AI summary unavailable: {b.ai_error}</p>}
    </div>
  )
}
