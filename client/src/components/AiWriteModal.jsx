import { useState } from 'react'
import { Sparkle, Spinner, X } from '@phosphor-icons/react'
import { aiWriteMessages, aiFitScore } from '../api'

// Runs an AI job over many contacts in small chunks, with progress. mode: 'write' (first messages) or 'fit' (fit score).
export default function AiWriteModal({ leadIds, mode = 'write', close, showToast, onDone }) {
  const [instructions, setInstructions] = useState('')
  const [overwrite, setOverwrite] = useState(false)
  const [progress, setProgress] = useState(null)
  const [result, setResult] = useState(null)
  const write = mode === 'write'
  const chunk = write ? 10 : 25

  const run = async () => {
    const total = { written: 0, skipped: 0, scored: 0, problems: [] }
    setProgress({ done: 0, total: leadIds.length })
    try {
      for (let i = 0; i < leadIds.length; i += chunk) {
        const ids = leadIds.slice(i, i + chunk)
        const r = write ? await aiWriteMessages(ids, instructions, overwrite) : await aiFitScore(ids)
        total.written += r.written || 0; total.skipped += r.skipped || 0; total.scored += r.scored || 0
        total.problems.push(...(r.problems || []))
        setProgress({ done: Math.min(leadIds.length, i + chunk), total: leadIds.length })
      }
      setResult(total)
      onDone?.()
    } catch (err) { showToast(err.message, true); setProgress(null) }
  }

  const running = progress && !result
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={running ? undefined : close}>
      <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-5 h-12 border-b border-zinc-200 dark:border-zinc-800">
          <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 flex items-center gap-1.5">
            <Sparkle size={14} className="text-violet-500" /> {write ? 'Write messages with AI' : 'AI fit score'} · {leadIds.length}
          </h2>
          {!running && <button onClick={close} className="text-zinc-400 hover:text-zinc-600"><X size={16} /></button>}
        </div>
        <div className="p-5 space-y-3">
          {!progress && (
            <>
              <p className="text-xs text-zinc-600 dark:text-zinc-300">
                {write
                  ? 'Writes one personal first message per contact from its Google Maps details and your business description. Messages are saved as drafts on each contact; nothing is sent.'
                  : 'Scores how well each business fits what you sell (Settings → AI → Your business). The score is added to the lead score.'}
              </p>
              {write && (
                <>
                  <textarea value={instructions} onChange={e => setInstructions(e.target.value)} rows={3} dir="auto" maxLength={1000}
                    placeholder="Optional: tone, language, what to mention. e.g. Saudi dialect, mention our free website audit."
                    className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40" />
                  <label className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
                    <input type="checkbox" checked={overwrite} onChange={e => setOverwrite(e.target.checked)} className="accent-emerald-500" /> Replace messages that are already written
                  </label>
                </>
              )}
              <button onClick={run} className="w-full h-9 rounded-lg text-xs font-medium bg-violet-600 text-white hover:bg-violet-500">Start</button>
            </>
          )}
          {running && (
            <div>
              <p className="text-xs text-zinc-600 dark:text-zinc-300 flex items-center gap-1.5"><Spinner size={13} className="animate-spin" /> Working… {progress.done} / {progress.total}</p>
              <div className="h-1.5 mt-2 bg-zinc-100 dark:bg-zinc-800 rounded-full overflow-hidden"><div className="h-full bg-violet-500 transition-all" style={{ width: `${(progress.done / progress.total) * 100}%` }} /></div>
            </div>
          )}
          {result && (
            <div className="text-xs text-zinc-700 dark:text-zinc-300 space-y-1">
              <p className="font-medium">{write ? `${result.written} messages written` : `${result.scored} contacts scored`}{result.skipped ? `, ${result.skipped} already had one` : ''}.</p>
              {result.problems.length > 0 && (
                <details><summary className="cursor-pointer text-amber-700 dark:text-amber-400">{result.problems.length} not saved (broke the first-message rules)</summary>
                  <ul className="mt-1 space-y-0.5 max-h-40 overflow-y-auto">{result.problems.map(p => <li key={p.id} dir="auto">{p.name}: {p.problem}</li>)}</ul>
                </details>
              )}
              <button onClick={close} className="mt-2 w-full h-9 rounded-lg text-xs font-medium border border-zinc-300 dark:border-zinc-700">Close</button>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
