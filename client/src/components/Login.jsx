import InstallPingo from './InstallPingo'
import PingoBrand from './PingoBrand'
import { useState } from 'react'

export default function Login({ onLogin }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
        credentials: 'include',
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Login failed')
      onLogin(data)
    } catch (err) {
      setError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="min-h-[100dvh] flex items-center justify-center pingo-signin bg-zinc-50 dark:bg-zinc-950 px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-3 mb-8 justify-center">
          <PingoBrand />
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 sm:p-8">
          <h1 className="text-xl font-semibold tracking-tight text-zinc-900 dark:text-zinc-100 mb-1">Sign in</h1>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mb-5">Enter your credentials to continue.</p>

          {error && (
            <div className="mb-4 px-3 py-2 rounded-lg bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 text-xs text-red-600 dark:text-red-400">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3">
            <div>
              <label htmlFor="pingo-username" className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Username</label>
              <input id="pingo-username" name="username" autoComplete="username" type="text" value={username} onChange={e => setUsername(e.target.value)} autoFocus
                className="w-full h-11 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-base sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 outline-none focus:ring-1 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors" />
            </div>
            <div>
              <label htmlFor="pingo-password" className="block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1.5">Password</label>
              <input id="pingo-password" name="password" autoComplete="current-password" type="password" value={password} onChange={e => setPassword(e.target.value)}
                className="w-full h-11 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-base sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 dark:placeholder-zinc-500 outline-none focus:ring-1 focus:ring-emerald-500/40 focus:border-emerald-500 transition-colors" />
            </div>
            <button type="submit" disabled={loading || !username || !password}
              className="w-full min-h-11 rounded-lg text-sm font-semibold bg-pingo-ink text-white hover:bg-pingo-rail dark:bg-pingo-mint dark:text-pingo-ink dark:hover:bg-emerald-200 transition-colors active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed">
              {loading ? 'Signing in...' : 'Sign in'}
            </button>
          </form>
          <InstallPingo className="mt-4 min-h-11 px-2 text-sm text-emerald-800 hover:bg-emerald-50 dark:text-emerald-200 dark:hover:bg-emerald-950" />
        </div>
      </div>
    </div>
  )
}
