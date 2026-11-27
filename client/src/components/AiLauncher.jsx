import { useEffect, useState } from 'react'
import { Sparkle, X } from '@phosphor-icons/react'
import { getAiSettings } from '../api'
import AiChat from './AiChat'

export default function AiLauncher({ open, onOpen, onClose, onCampaignPrepared, pageContext }) {
  const [config, setConfig] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    let active = true
    setError('')
    getAiSettings().then(value => { if (active) setConfig(value) }).catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [open])

  return (
    <div className="pointer-events-none fixed inset-x-4 bottom-4 z-40 flex flex-col items-end gap-2 sm:inset-x-auto sm:end-6 sm:bottom-6">
      <div className={`pointer-events-auto w-full rounded-2xl bg-white shadow-xl dark:bg-zinc-900 sm:w-[26rem] ${open ? '' : 'hidden'}`}
        role="region" aria-label="Floating assistant" onKeyDown={event => { if (event.key === 'Escape') onClose() }}>
        {config ? <AiChat pageContext={pageContext} onCampaignPrepared={onCampaignPrepared} enabled={config.enabled} usingPlan={config.provider === 'chatgpt' && config.enabled} />
          : <p className="p-4 text-sm text-zinc-600 dark:text-zinc-300">{error || 'Loading assistant…'}</p>}
      </div>
      <button type="button" aria-expanded={open} aria-label={open ? 'Close assistant' : 'Open assistant'} onClick={open ? onClose : onOpen}
        className="pointer-events-auto grid size-12 shrink-0 place-items-center rounded-full bg-emerald-700 text-white shadow-lg hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500">
        {open ? <X size={20} /> : <Sparkle size={22} weight="fill" />}
      </button>
    </div>
  )
}
