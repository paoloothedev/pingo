import { useState, useEffect } from 'react'
import { Sparkle, Check, Spinner } from '@phosphor-icons/react'
import { getAiSettings, saveAiSettings, testAi, getStages } from '../api'

const input = 'w-full h-9 px-3 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 placeholder-zinc-400 outline-none focus:ring-1 focus:ring-emerald-500/40'
const label = 'block text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mb-1.5'
const LABELS = { interested: 'Interested', question: 'Asked a question', not_now: 'Not now', not_interested: 'Not interested', wrong_number: 'Wrong number', opt_out: 'Opted out' }

function Section({ title, desc, children }) {
  return (
    <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-5 bg-white dark:bg-zinc-900/50">
      <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100 mb-1">{title}</h2>
      {desc && <p className="text-sm text-zinc-500 dark:text-zinc-400 mb-4 leading-relaxed max-w-[70ch]">{desc}</p>}
      {children}
    </div>
  )
}

// Settings → AI: the workspace's own provider and key, what the AI may do, and what it knows about the business.
export default function AiSettings({ showToast }) {
  const [cfg, setCfg] = useState(null)
  const [form, setForm] = useState(null)
  const [stages, setStages] = useState([])
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)

  const load = async () => {
    try {
      const c = await getAiSettings()
      setCfg(c)
      setForm({ provider: c.provider, model: c.model, base_url: c.base_url, api_key: '', business: c.business, features: c.features, stage_map: c.stage_map || {} })
    } catch (err) { showToast(err.message, true) }
  }
  useEffect(() => { load(); getStages().then(setStages).catch(() => {}) }, [])
  if (!form) return null

  const set = (patch) => setForm(f => ({ ...f, ...patch }))
  const provider = cfg.providers[form.provider]
  const save = async () => {
    setSaving(true)
    try {
      const c = await saveAiSettings({ ...form, api_key: form.api_key || undefined })
      setCfg(c); set({ api_key: '' })
      showToast('AI settings saved.')
    } catch (err) { showToast(err.message, true) }
    setSaving(false)
  }
  const test = async () => {
    setTesting(true)
    try { await testAi(); showToast('The AI answered. It works.') } catch (err) { showToast(err.message, true) }
    setTesting(false)
  }

  return (
    <div className="space-y-4">
      <Section title="Built-in AI" desc="Optional. Pingo calls the AI provider with your own API key, so you pay the provider directly for what you use. The AI only reads, labels and drafts: it never sends a WhatsApp message by itself.">
        <div className="flex items-center gap-2 mb-4 text-xs">
          <span className={`w-2 h-2 rounded-full ${cfg.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'}`} />
          <span className="text-zinc-700 dark:text-zinc-300">{cfg.enabled ? `On (${provider.label}, ${cfg.model || 'no model'})` : 'Off: add an API key, or pick the free models, to turn it on'}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label className={label}>Provider</label>
            <select value={form.provider} onChange={e => { const p = e.target.value; set({ provider: p, model: cfg.providers[p].default_model || '', base_url: p === 'openai' ? (form.base_url || cfg.providers[p].default_base_url) : '' }) }} className={input}>
              {Object.entries(cfg.providers).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div>
            <label className={label}>Model</label>
            <input list="ai-models" value={form.model} onChange={e => set({ model: e.target.value })} placeholder={form.provider === 'openai' ? 'e.g. gpt-5-mini, llama3.1' : ''} className={input} />
            <datalist id="ai-models">{(provider.models || []).map(m => <option key={m} value={m} />)}</datalist>
            {form.provider === 'anthropic' && <p className="text-[11px] text-zinc-400 mt-1">Haiku is the cheapest; Opus writes the best messages.</p>}
          </div>
          {form.provider === 'opencode' ? (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 sm:col-span-2">No key needed: Pingo uses the free models of the opencode program installed on this server. Free and slower; the text you send (replies, transcripts) goes to opencode's free models, which may use it for training.</p>
          ) : <div>
            <label className={label}>API key {cfg.has_key && <span className="text-emerald-600 dark:text-emerald-400">(saved {cfg.key_hint})</span>}</label>
            <input type="password" autoComplete="off" value={form.api_key} onChange={e => set({ api_key: e.target.value })} placeholder={cfg.has_key ? 'Leave empty to keep the saved key' : 'Paste your key'} className={input} />
          </div>}
          {form.provider === 'openai' && (
            <div>
              <label className={label}>Base URL</label>
              <input value={form.base_url} onChange={e => set({ base_url: e.target.value })} placeholder="https://api.openai.com/v1" className={input} />
              <p className="text-[11px] text-zinc-400 mt-1">Any OpenAI-compatible API: OpenRouter, Groq, or a local Ollama (http://localhost:11434/v1).</p>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2 mt-4">
          <button onClick={save} disabled={saving} className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50">
            {saving ? <Spinner size={13} className="animate-spin" /> : <Check size={13} weight="bold" />} Save
          </button>
          <button onClick={test} disabled={testing || !cfg.enabled} className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-40">
            {testing ? <Spinner size={13} className="animate-spin" /> : <Sparkle size={13} />} Test
          </button>
          {cfg.has_key && (
            <button onClick={async () => { try { setCfg(await saveAiSettings({ clear_key: true })); showToast('Key removed.') } catch (err) { showToast(err.message, true) } }}
              className="px-3 h-9 rounded-lg text-xs text-red-600 dark:text-red-400 hover:underline">Remove key</button>
          )}
        </div>
      </Section>

      <Section title="Your business" desc="What you sell and who you want as customers. The AI uses this to write messages, suggest replies and score how well each business fits. Don't put secrets here.">
        <textarea value={form.business} onChange={e => set({ business: e.target.value })} rows={5} dir="auto" maxLength={4000}
          placeholder="e.g. We build fast websites and Google Maps profiles for restaurants and cafes in Riyadh. Packages start with a free audit. Best customers: places with good reviews but no website."
          className="w-full px-3 py-2 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-xs text-zinc-900 dark:text-zinc-100 outline-none focus:ring-1 focus:ring-emerald-500/40" />
      </Section>

      <Section title="What the AI may do">
        <div className="space-y-2">
          {Object.entries(cfg.feature_list).map(([k, text]) => (
            <label key={k} className="flex items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300">
              <input type="checkbox" checked={form.features[k] !== false} onChange={e => set({ features: { ...form.features, [k]: e.target.checked } })} className="accent-emerald-500 mt-0.5" />
              {text}
            </label>
          ))}
        </div>
        <p className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400 mt-5 mb-2">Also move the contact's outreach stage (optional)</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {Object.entries(LABELS).map(([k, l]) => (
            <label key={k} className="flex items-center gap-2 text-xs text-zinc-700 dark:text-zinc-300">
              <span className="w-32 shrink-0">{l} →</span>
              <select value={form.stage_map?.[k] || ''} onChange={e => set({ stage_map: { ...form.stage_map, [k]: e.target.value } })} className={`${input} h-8`}>
                <option value="">Don't change</option>
                {stages.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </label>
          ))}
        </div>
        <button onClick={save} disabled={saving} className="mt-4 inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50">Save</button>
      </Section>
    </div>
  )
}
