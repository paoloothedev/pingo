// Lead score and "ready to contact" badges. The server computes both from facts on the contact (lib/leadQuality.js).

export function scoreTone(score) {
  if (score >= 60) return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400'
  if (score >= 35) return 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400'
  return 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400'
}

export function reasonsText(reasons) {
  return (reasons || []).map(r => r.points === null ? r.label : `${r.points > 0 ? '+' : ''}${r.points} ${r.label}`).join('\n')
}

export function ScoreBadge({ score, reasons }) {
  return (
    <span title={reasonsText(reasons)}
      className={`inline-flex items-center justify-center min-w-[28px] px-1.5 h-5 rounded text-[10px] font-semibold tabular-nums cursor-help ${scoreTone(score || 0)}`}>
      {score ?? 0}
    </span>
  )
}

export function ReadyBadge({ ready, reason }) {
  if (ready) return <span className="inline-flex items-center px-1.5 h-5 rounded text-[10px] font-medium bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-400 whitespace-nowrap">Ready</span>
  return <span title={reason || ''} className="inline-flex items-center px-1.5 h-5 rounded text-[10px] font-medium bg-zinc-100 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400 whitespace-nowrap max-w-[110px] truncate">{reason || 'Not ready'}</span>
}

export function WaStatus({ status }) {
  if (status === 'yes') return <span className="text-[10px] text-emerald-600 dark:text-emerald-400">On WhatsApp</span>
  if (status === 'no') return <span className="text-[10px] text-red-600 dark:text-red-400">Not on WhatsApp</span>
  return <span className="text-[10px] text-zinc-400 dark:text-zinc-500">WhatsApp not checked</span>
}

// The reasons as a list, for record pages.
export function ScoreReasons({ reasons }) {
  return (
    <ul className="space-y-0.5">
      {(reasons || []).map((r, i) => (
        <li key={i} className="flex items-start gap-2 text-xs text-zinc-600 dark:text-zinc-300">
          <span className={`w-9 shrink-0 text-right tabular-nums ${r.points > 0 ? 'text-emerald-600 dark:text-emerald-400' : r.points < 0 ? 'text-red-600 dark:text-red-400' : 'text-zinc-400'}`}>
            {r.points === null ? '' : `${r.points > 0 ? '+' : ''}${r.points}`}
          </span>
          <span dir="auto">{r.label}</span>
        </li>
      ))}
    </ul>
  )
}
