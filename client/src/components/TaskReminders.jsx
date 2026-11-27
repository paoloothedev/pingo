import { useEffect, useState } from 'react'
import { Bell } from '@phosphor-icons/react'
import { getCurrentProjectId, getTaskReminderSettings, saveTaskReminderDevice, removeTaskReminderDevice } from '../api'

const supported = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

const decodeKey = key => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0))
async function endpointId(endpoint) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(endpoint))
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('')
}

export default function TaskReminders() {
  const [device, setDevice] = useState(null)
  const [enabled, setEnabled] = useState(false)
  const [busy, setBusy] = useState(supported)
  const [error, setError] = useState('')
  const available = supported()

  useEffect(() => {
    if (!available) return
    let active = true
    const load = async () => {
      try {
        const [registration, settings] = await Promise.all([navigator.serviceWorker.getRegistration(), getTaskReminderSettings()])
        const s = await registration?.pushManager.getSubscription()
        const current = !!s && settings.devices.includes(await endpointId(s.endpoint)) && Notification.permission === 'granted'
        if (active) { setDevice(s || null); setEnabled(current) }
      } catch (err) { if (active) setError(err.message) }
      finally { if (active) setBusy(false) }
    }
    load()
    return () => { active = false }
  }, [available])

  const toggle = async () => {
    const project = getCurrentProjectId()
    setBusy(true)
    setError('')
    try {
      if (enabled && device) {
        await removeTaskReminderDevice(device.endpoint)
        setEnabled(false)
        return
      }
      const permission = await Notification.requestPermission()
      if (permission !== 'granted') throw new Error('Allow notifications in your browser or device settings, then try again.')
      if (project !== getCurrentProjectId()) return
      const settings = await getTaskReminderSettings()
      await navigator.serviceWorker.register('/sw.js')
      const registration = await navigator.serviceWorker.ready
      const key = decodeKey(settings.public_key)
      let s = await registration.pushManager.getSubscription()
      const currentKey = s?.options.applicationServerKey
      if (s && currentKey && new Uint8Array(currentKey).toString() !== key.toString()) {
        await s.unsubscribe()
        s = null
      }
      s ||= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      if (project !== getCurrentProjectId()) return
      await saveTaskReminderDevice(s)
      setDevice(s)
      setEnabled(true)
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  return (
    <section className="mb-4 rounded-xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2 className="flex items-center gap-2 text-sm font-semibold text-zinc-900 dark:text-zinc-100"><Bell size={17} /> Task reminders</h2>
          <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
            {available ? 'Get a notification on this device when a task is due or a campaign you started is ready to review.' :
              'Open Pingo over HTTPS in a browser with web push. On iPhone or iPad, open the app from your Home Screen.'}
          </p>
        </div>
        {available && <button type="button" onClick={toggle} disabled={busy} aria-pressed={enabled}
          className="min-h-9 rounded-lg border border-zinc-300 px-3 text-xs font-medium text-zinc-800 hover:bg-zinc-100 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200 dark:hover:bg-zinc-800">
          {busy ? 'Checking…' : enabled ? 'Turn off on this device' : 'Enable notifications'}
        </button>}
      </div>
      {enabled && <p role="status" className="mt-2 text-xs text-emerald-700 dark:text-emerald-300">Enabled for this workspace on this device.</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
    </section>
  )
}
