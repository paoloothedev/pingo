import { useState, useSyncExternalStore } from 'react'
import { DownloadSimple } from '@phosphor-icons/react'
import { canInstall, installPingo, subscribeToInstall } from '../pwa'

export default function InstallPingo({ className = '', iconOnly = false }) {
  const canPrompt = useSyncExternalStore(subscribeToInstall, canInstall)
  const [showHelp, setShowHelp] = useState(false)
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const showAppleInstall = window.isSecureContext && appleMobile && !navigator.standalone
    && !window.matchMedia('(display-mode: standalone)').matches

  if (!canPrompt && !showAppleInstall && !showHelp) return null

  async function install() {
    if (canPrompt) {
      try {
        await installPingo()
      } catch {
        setShowHelp(true)
      }
      return
    }
    setShowHelp(open => !open)
  }

  return (
    <div className="relative">
      <button type="button" onClick={install} aria-label="Install Pingo" title="Install Pingo"
        aria-expanded={canPrompt ? undefined : showHelp}
        className={`inline-flex items-center gap-2 rounded-lg font-medium ${className}`}>
        <DownloadSimple size={18} className="shrink-0" />
        {!iconOnly && <span>Install Pingo</span>}
      </button>
      {showHelp && (
        <p role="status" className="absolute right-0 top-full z-20 mt-2 w-52 rounded-xl border border-zinc-200 bg-white p-3 text-xs text-zinc-700 shadow-lg dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200">
          {appleMobile ? 'In Safari, tap Share, then Add to Home Screen.' : 'Open your browser menu and choose the option to install Pingo.'}
        </p>
      )}
    </div>
  )
}
