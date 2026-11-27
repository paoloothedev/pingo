export default function PingoBrand({ compact = false, markOnly = false }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-2.5">
      <img src="/brand/pingo-192.png" alt={markOnly ? 'Pingo' : ''} width={compact ? 32 : 48} height={compact ? 32 : 48}
        className={`shrink-0 ${compact ? 'rounded-lg' : 'rounded-xl'}`} />
      {!markOnly && <span className={`font-bold tracking-tight ${compact ? 'text-base' : 'text-2xl'}`}>Pingo</span>}
    </span>
  )
}
