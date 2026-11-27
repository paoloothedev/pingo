import { useState, useEffect } from 'react'
import { useSearchParams } from 'react-router-dom'
import { Sparkle, Check, Spinner } from '@phosphor-icons/react'
import { getAiSettings, saveAiSettings, detectAiModels, testAi, getStages, beginChatGptConnection, disconnectChatGptConnection } from '../api'
import { canI } from '../permissions'

const PLAN_USAGE = 'https://chatgpt.com/settings/usage'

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
export default function AiSettings({ showToast, onOpenAssistant }) {
  const [cfg, setCfg] = useState(null)
  const [form, setForm] = useState(null)
  const [stages, setStages] = useState([])
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [detection, setDetection] = useState({ models: [], message: '' })
  const [detectAgain, setDetectAgain] = useState(0)
  const [connecting, setConnecting] = useState(false)
  const [planWelcome, setPlanWelcome] = useState(false)
  const [params, setParams] = useSearchParams()
  const localConnection = window.location.protocol === 'http:' && window.location.hostname === '127.0.0.1'
  useEffect(() => {
    const status = params.get('chatgpt')
    if (!status) return
    const next = new URLSearchParams(params)
    next.delete('chatgpt')
    setParams(next, { replace: true })
    const welcomed = 'pingo-chatgpt-welcome'
    if (status === 'connected') {
      try {
        if (!localStorage.getItem(welcomed)) { setPlanWelcome(true); localStorage.setItem(welcomed, '1') }
        else showToast('ChatGPT plan connected.')
      } catch { setPlanWelcome(true) }
    } else {
      showToast(status === 'cancelled' ? 'ChatGPT connection cancelled.' : status === 'permission'
        ? 'ChatGPT plan permission was not granted. Check your plan and try again.'
        : 'ChatGPT could not be connected. Please try again.', status !== 'cancelled')
    }
  }, [])

  const load = async () => {
    try {
      const c = await getAiSettings()
      setCfg(c)
      setForm({ provider: c.provider, model: c.model, base_url: c.base_url, api_key: '', business: c.business, persona: c.persona || '', reply_rules: (c.reply_rules || []).map(rule => ({ ...rule, id: Math.random().toString(36).slice(2) })), features: c.features, stage_map: c.stage_map || {} })
    } catch (err) { showToast(err.message, true) }
  }
  useEffect(() => { load(); getStages().then(setStages).catch(() => {}) }, [])
  const { provider: formProvider, base_url: baseUrl, api_key: apiKey } = form || {}
  const usingSavedConnection = cfg?.provider === formProvider && cfg?.base_url === baseUrl
  const hasSavedKey = usingSavedConnection && cfg?.has_key
  const connectedPlan = cfg?.chatgpt?.connected
  useEffect(() => {
    setDetection({ models: [], message: '' })
    if (!formProvider || !(apiKey?.trim() || hasSavedKey || formProvider === 'opencode' || (formProvider === 'chatgpt' && connectedPlan) ||
      (formProvider === 'openai' && baseUrl && baseUrl !== 'https://api.openai.com/v1'))) return
    let active = true
    const timer = setTimeout(async () => {
      setDetection({ models: [], message: 'Detecting models…' })
      try {
        const { models, recommended, labels } = await detectAiModels({ provider: formProvider, base_url: baseUrl, api_key: apiKey })
        if (!active) return
        setDetection({ models, labels, message: `${models.length} models detected` })
        setForm(current => current.model ? current : { ...current, model: recommended })
      } catch (err) {
        if (active) setDetection({ models: [], message: err.message })
      }
    }, 600)
    return () => { active = false; clearTimeout(timer) }
  }, [formProvider, baseUrl, apiKey, hasSavedKey, connectedPlan, detectAgain])
  if (!form) return null

  const set = (patch) => setForm(f => ({ ...f, ...patch }))
  const provider = cfg.providers[form.provider]
  const connectingPlan = form.provider === 'chatgpt'
  const connect = async () => {
    setConnecting(true)
    try { window.location.assign((await beginChatGptConnection()).url) }
    catch (err) { showToast(err.message, true); setConnecting(false) }
  }
  const disconnect = async () => {
    setConnecting(true)
    try {
      const { revoked } = await disconnectChatGptConnection()
      await load()
      showToast(revoked ? 'ChatGPT disconnected.' : 'Disconnected here. To revoke access with OpenAI, review your connected apps in ChatGPT.', !revoked)
    } catch (err) { showToast(err.message, true) }
    finally { setConnecting(false) }
  }
  const save = async () => {
    setSaving(true)
    try {
      const c = await saveAiSettings({ ...form, reply_rules: form.reply_rules.filter(rule => rule.when.trim() || rule.then.trim()), api_key: form.api_key || undefined })
      setCfg(c); set({ api_key: '', model: c.model, base_url: c.base_url })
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
      <button type="button" onClick={onOpenAssistant} className="rounded-lg border border-emerald-500 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">Open assistant chat</button>
      {planWelcome && (
        <dialog open aria-labelledby="chatgpt-welcome" className="fixed inset-0 z-50 mx-auto my-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-zinc-300 bg-white p-5 text-zinc-900 shadow-2xl dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
          <h2 id="chatgpt-welcome" className="font-semibold">You’re using your ChatGPT plan</h2>
          <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">Eligible AI requests in Pingo use your plan allowance. You can review or limit usage in ChatGPT settings.</p>
          <div className="mt-4 flex items-center gap-3">
            <button type="button" onClick={() => setPlanWelcome(false)} className="rounded-lg bg-emerald-600 px-4 py-2 text-sm text-white dark:bg-emerald-700">Got it</button>
            <a href={PLAN_USAGE} target="_blank" rel="noreferrer" className="text-sm underline">Manage usage</a>
          </div>
        </dialog>
      )}
      <Section title="AI connection" desc="Connect an AI provider to use workspace chat and WhatsApp assistance. Your provider handles usage and billing.">
        <div className="flex items-center gap-2 mb-4 text-xs">
          <span className={`w-2 h-2 rounded-full ${cfg.enabled ? 'bg-emerald-500' : 'bg-zinc-300 dark:bg-zinc-600'}`} />
          <span className="text-zinc-700 dark:text-zinc-300">{cfg.enabled ? `On (${cfg.providers[cfg.provider].label}, ${cfg.model || 'automatic model'})` : 'Off: add an API key, or pick the free models, to turn it on'}</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div>
            <label htmlFor="ai-provider" className={label}>Provider</label>
            <select id="ai-provider" value={form.provider} onChange={e => { const p = e.target.value; set({ provider: p, model: '', api_key: '', base_url: p === 'openai' ? cfg.providers[p].default_base_url : '' }) }} className={input}>
              {Object.entries(cfg.providers).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="ai-model" className={label}>Model</label>
            <input id="ai-model" list="ai-models" value={form.model} onChange={e => set({ model: e.target.value })} placeholder={form.provider === 'openai' ? 'e.g. gpt-5-mini, llama3.1' : ''} className={input} />
            <datalist id="ai-models">{(detection.models.length ? detection.models : provider.models || []).map(m => <option key={m} value={m} label={detection.labels?.[m]} />)}</datalist>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
              <span role="status">{detection.message}</span>
              <button type="button" onClick={() => setDetectAgain(n => n + 1)} className="font-medium text-emerald-700 dark:text-emerald-300">Refresh model list</button>
            </div>
          </div>
          {connectingPlan ? (
            <div className="space-y-2 text-sm text-zinc-700 dark:text-zinc-300 md:col-span-2">
              <p>Use the allowance included in your eligible ChatGPT plan. Connecting selects ChatGPT as this workspace’s AI provider.</p>
              {connectedPlan && <p className="break-words font-medium">Connected{cfg.chatgpt.email ? ` as ${cfg.chatgpt.email}` : ''}</p>}
              {!localConnection && !connectedPlan && <p>Open Pingo through its local <code>http://127.0.0.1</code> address to connect.</p>}
              <div className="flex flex-wrap items-center gap-3">
                {localConnection && <button type="button" data-oai-siwc-button onClick={connect} disabled={connecting}
                  className="rounded-lg bg-zinc-950 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 dark:bg-white dark:text-zinc-950">
                  {connecting ? 'Connecting…' : 'Continue with ChatGPT'}
                </button>}
                {connectedPlan && <button type="button" onClick={disconnect} disabled={connecting} className="text-sm text-red-700 underline dark:text-red-300">Disconnect</button>}
                <a href={PLAN_USAGE} target="_blank" rel="noreferrer" className="text-sm underline">Manage usage</a>
              </div>
            </div>
          ) : form.provider === 'opencode' ? (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 sm:col-span-2">No key needed: Pingo uses the free models of the opencode program installed on this server. Free and slower; the text you send (replies, transcripts) goes to opencode's free models, which may use it for training.</p>
          ) : <div>
            <label htmlFor="ai-key" className={label}>API key {hasSavedKey && <span className="text-emerald-600 dark:text-emerald-400">(saved {cfg.key_hint})</span>}</label>
            <input id="ai-key" type="password" autoComplete="off" value={form.api_key} onChange={e => set({ api_key: e.target.value })} placeholder={hasSavedKey ? 'Leave empty to keep the saved key' : 'Paste your key'} className={input} />
          </div>}
          {form.provider === 'openai' && (
            <div>
              <label htmlFor="ai-base" className={label}>Base URL</label>
              <input id="ai-base" value={form.base_url} onChange={e => set({ base_url: e.target.value })} placeholder="https://api.openai.com/v1" className={input} />
              <p className="text-[11px] text-zinc-400 mt-1">Any OpenAI-compatible API: OpenRouter, Groq, or a local Ollama (http://localhost:11434/v1).</p>
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2 mt-4">
          <button onClick={save} disabled={saving || (connectingPlan && !connectedPlan)} className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50">
            {saving ? <Spinner size={13} className="animate-spin" /> : <Check size={13} weight="bold" />} Save
          </button>
          <button onClick={test} disabled={testing || !cfg.enabled} className="inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 disabled:opacity-40">
            {testing ? <Spinner size={13} className="animate-spin" /> : <Sparkle size={13} />} Test
          </button>
          {hasSavedKey && (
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

      <Section title="Assistant instructions" desc="Set the tone, languages and behavior for assistant chat and WhatsApp replies.">
        <textarea aria-label="Assistant instructions" value={form.persona} onChange={e => set({ persona: e.target.value })}
          rows={4} dir="auto" maxLength={4000} placeholder="Use casual Egyptian Arabic when customers write in Arabic. Keep replies short and send complex pricing questions to our sales team."
          className="w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100" />
        <button onClick={save} disabled={saving || (connectingPlan && !connectedPlan)} className="mt-3 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-50 dark:bg-emerald-700">Save instructions</button>
      </Section>

      <Section title="WhatsApp reply rules" desc="The assistant uses the first matching rule. A handoff pauses automatic replies in that chat and creates a task for your team.">
        <div className="space-y-3">
          {form.reply_rules.map((rule, index) => (
            <div key={rule.id} className="grid gap-2 rounded-lg border border-zinc-200 p-3 dark:border-zinc-700 sm:grid-cols-[1fr_auto_1fr_auto]">
              <label className="text-xs text-zinc-700 dark:text-zinc-300">When
                <input className={`${input} mt-1`} value={rule.when} maxLength={300} placeholder="A customer asks about pricing"
                  onChange={e => set({ reply_rules: form.reply_rules.map(item => item.id === rule.id ? { ...item, when: e.target.value } : item) })} />
              </label>
              <label className="text-xs text-zinc-700 dark:text-zinc-300">Action
                <select className={`${input} mt-1`} value={rule.action || 'reply'}
                  onChange={e => set({ reply_rules: form.reply_rules.map(item => item.id === rule.id ? { ...item, action: e.target.value } : item) })}>
                  <option value="reply">Reply</option>
                  <option value="handoff">Hand off to team</option>
                </select>
              </label>
              <label className="text-xs text-zinc-700 dark:text-zinc-300">{rule.action === 'handoff' ? 'Task instructions (optional)' : 'Do this'}
                <input className={`${input} mt-1`} value={rule.then} maxLength={500}
                  placeholder={rule.action === 'handoff' ? 'Ask sales to confirm a quote' : 'Say prices depend on the project and offer a call'}
                  onChange={e => set({ reply_rules: form.reply_rules.map(item => item.id === rule.id ? { ...item, then: e.target.value } : item) })} />
              </label>
              <button type="button" aria-label={`Remove rule ${index + 1}`} onClick={() => set({ reply_rules: form.reply_rules.filter(item => item.id !== rule.id) })}
                className="self-end rounded-md px-2 py-2 text-xs text-red-700 dark:text-red-300">Remove</button>
            </div>
          ))}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={form.reply_rules.length >= 20} onClick={() => set({ reply_rules: [...form.reply_rules, { id: Math.random().toString(36).slice(2), when: '', then: '', action: 'reply' }] })}
              className="rounded-md border border-zinc-300 px-3 py-2 text-xs text-zinc-800 disabled:opacity-40 dark:border-zinc-700 dark:text-zinc-200">Add a rule</button>
            <button type="button" onClick={save} disabled={saving || (connectingPlan && !connectedPlan)}
              className="rounded-md bg-emerald-600 px-3 py-2 text-xs font-medium text-white disabled:opacity-40 dark:bg-emerald-700">Save rules</button>
          </div>
        </div>
      </Section>

      <Section title="What the AI may do">
        <div className="space-y-2">
          {Object.entries(cfg.feature_list).map(([k, text]) => (
            <label key={k} className="flex items-start gap-2 text-xs text-zinc-700 dark:text-zinc-300">
              <input type="checkbox" checked={Boolean(form.features[k])} disabled={k === 'auto_reply' && !canI('campaigns.send')} onChange={e => set({ features: { ...form.features, [k]: e.target.checked } })} className="accent-emerald-500 mt-0.5" />
              <span>{text}{k === 'auto_reply' && <span className="mt-1 block text-zinc-500 dark:text-zinc-400">Requires a saved business description. Replies are sent from your connected WhatsApp account.</span>}</span>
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
        <button onClick={save} disabled={saving || (connectingPlan && !connectedPlan)} className="mt-4 inline-flex items-center gap-1.5 px-4 h-9 rounded-lg text-xs font-medium bg-emerald-500 text-white hover:bg-emerald-600 disabled:opacity-50">Save</button>
      </Section>
    </div>
  )
}
