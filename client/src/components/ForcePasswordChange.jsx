import { useState } from 'react'
import { changePassword } from '../api'

// Shown instead of the app while the account still uses the default password: nothing else works until it changes.
export default function ForcePasswordChange({ user, onDone, onLogout }) {
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const submit = async (e) => {
    e.preventDefault()
    setError('')
    if (password.length < 8) return setError('Use at least 8 characters.')
    if (password !== confirm) return setError('The two passwords do not match.')
    setSaving(true)
    try {
      await changePassword(user.id, password)
      onDone()
    } catch (err) { setError(err.message || 'Could not change the password.') }
    setSaving(false)
  }

  const input = 'w-full h-10 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-sm text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40 focus:border-emerald-500'
  return (
    <div className="min-h-[100dvh] flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 px-4">
      <form onSubmit={submit} className="w-full max-w-sm rounded-xl border border-zinc-200 dark:border-zinc-800 p-6 bg-white dark:bg-zinc-900/50 space-y-3">
        <h1 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Set a new password</h1>
        <p className="text-xs text-zinc-500 dark:text-zinc-400 leading-relaxed">
          This account still uses the default password, so anyone who finds this site could sign in. Pick a new one to continue.
        </p>
        <input type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)} placeholder="New password (8+ characters)" className={input} autoFocus />
        <input type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} placeholder="Repeat it" className={input} />
        {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}
        <button type="submit" disabled={saving}
          className="w-full h-10 rounded-lg text-sm font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50 transition-colors">
          {saving ? 'Saving…' : 'Save and continue'}
        </button>
        <button type="button" onClick={onLogout} className="w-full text-xs text-zinc-500 dark:text-zinc-400 hover:underline">Sign out</button>
      </form>
    </div>
  )
}
