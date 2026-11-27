import { useEffect, useRef, useState } from 'react'
import { ArrowUp, Microphone, Spinner, Stop } from '@phosphor-icons/react'
import { confirmAssistantMeeting, getAssistantHistory, sendAssistantMessage, startCampaignPreparation, transcribeAssistantAudio } from '../api'

export default function AiChat({ enabled, usingPlan, onCampaignPrepared, pageContext }) {
  const [history, setHistory] = useState(null)
  const [chatId, setChatId] = useState('')
  const [pending, setPending] = useState(null)
  const conversation = history?.find(chat => chat.id === chatId)
  const messages = conversation?.messages || []
  const meeting = conversation?.meeting_proposal || conversation?.saved_meeting
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const thread = useRef(null)
  const recognition = useRef(null)
  const recorder = useRef(null)
  const mediaStream = useRef(null)
  const audioChunks = useRef([])
  const [language, setLanguage] = useState('en-US')
  const [listening, setListening] = useState(false)
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition

  useEffect(() => () => {
    const session = recognition.current
    recognition.current = null
    session?.abort()
    if (recorder.current?.state === 'recording') recorder.current.stop()
    mediaStream.current?.getTracks().forEach(track => track.stop())
  }, [])

  const dictate = () => {
    if (!SpeechRecognition) {
      if (recorder.current) { recorder.current.stop(); return }
      recordVoice().catch(err => { setListening(false); setError(err.message) })
      return
    }
    if (recognition.current) {
      recognition.current.stop()
      return
    }
    const session = new SpeechRecognition()
    session.lang = language
    session.onresult = event => {
      if (recognition.current !== session) return
      const transcript = Array.from(event.results).map(result => result[0].transcript).join(' ').trim()
      if (transcript) setDraft(current => [current.trimEnd(), transcript].filter(Boolean).join(' ').slice(0, 4000))
    }
    session.onerror = event => {
      if (recognition.current !== session) return
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        setError('Allow microphone access in your browser to use voice input.')
      } else if (event.error !== 'aborted') {
        setError(event.error === 'no-speech' ? 'No speech detected. Try the microphone again.' : 'Voice recognition is unavailable. Try again or type your message.')
      }
    }
    session.onend = () => {
      if (recognition.current !== session) return
      recognition.current = null
      setListening(false)
    }
    recognition.current = session
    setError('')
    try {
      session.start()
      setListening(true)
    } catch {
      recognition.current = null
      setError('Could not start the microphone. Check your browser settings and try again.')
    }
  }

  const recordVoice = async () => {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder || !window.AudioContext) {
      throw new Error('This device does not provide microphone recording. Update the browser and allow microphone access.')
    }
    setError('')
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    mediaStream.current = stream
    const recorderInstance = new MediaRecorder(stream)
    recorder.current = recorderInstance
    audioChunks.current = []
    recorderInstance.ondataavailable = event => { if (event.data.size) audioChunks.current.push(event.data) }
    recorderInstance.onstop = async () => {
      setListening(false)
      recorder.current = null
      stream.getTracks().forEach(track => track.stop())
      mediaStream.current = null
      setBusy(true)
      try {
        const audioContext = new AudioContext()
        const decoded = await audioContext.decodeAudioData(await new Blob(audioChunks.current).arrayBuffer())
        const samples = decoded.getChannelData(0)
        const wav = encodeWav(samples, decoded.sampleRate)
        await audioContext.close()
        const transcript = await transcribeAssistantAudio(wav, language === 'ar-EG' ? 'ar' : 'en')
        setDraft(current => [current.trimEnd(), transcript].filter(Boolean).join(' ').slice(0, 4000))
      } catch (err) { setError(err.message) }
      finally { setBusy(false) }
    }
    recorderInstance.start()
    setListening(true)
    setTimeout(() => { if (recorder.current === recorderInstance && recorderInstance.state === 'recording') recorderInstance.stop() }, 90_000)
  }

  const encodeWav = (samples, sampleRate) => {
    const targetRate = 16000
    const step = sampleRate / targetRate
    const count = Math.ceil(samples.length / step)
    const bytes = new ArrayBuffer(44 + count * 2)
    const view = new DataView(bytes)
    const write = (offset, value) => Array.from(value).forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)))
    write(0, 'RIFF'); view.setUint32(4, 36 + count * 2, true); write(8, 'WAVE'); write(12, 'fmt ')
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true)
    view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, count * 2, true)
    for (let i = 0; i < count; i++) { const sample = Math.max(-1, Math.min(1, samples[Math.floor(i * step)] || 0)); view.setInt16(44 + i * 2, sample < 0 ? sample * 32768 : sample * 32767, true) }
    return new Blob([bytes], { type: 'audio/wav' })
  }

  useEffect(() => {
    if (thread.current) thread.current.scrollTop = thread.current.scrollHeight
  }, [messages, busy])

  useEffect(() => {
    let active = true
    getAssistantHistory().then(chats => {
      if (active) { setHistory(chats); setChatId(chats[0]?.id || '') }
    }).catch(err => { if (active) setError(err.message) })
    return () => { active = false }
  }, [])

  const send = async (event) => {
    event.preventDefault()
    const content = draft.trim()
    if (!enabled || !content || busy || listening) return
    setDraft('')
    setPending({ role: 'user', content })
    setError('')
    setBusy(true)
    try {
      const chat = await sendAssistantMessage(chatId || null, content, pageContext)
      setHistory(items => [chat, ...(items || []).filter(item => item.id !== chat.id)].slice(0, 20))
      setChatId(chat.id)
    } catch (err) {
      setDraft(content)
      setError(err.message)
    } finally {
      setBusy(false)
      setPending(null)
    }
  }

  const prepare = async () => {
    const goal = draft.trim()
    if (!goal || busy || listening) return
    setBusy(true); setError('')
    try {
      const run = await startCampaignPreparation({ goal })
      setDraft('')
      onCampaignPrepared(run.id)
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  const confirm = async () => {
    setBusy(true)
    setError('')
    try {
      const chat = await confirmAssistantMeeting(chatId, conversation.revision)
      setHistory(items => items.map(item => item.id === chat.id ? chat : item))
    } catch (err) { setError(err.message) }
    finally { setBusy(false) }
  }

  return (
    <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <h2 className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">Assistant chat</h2>
        <button type="button" disabled={busy || listening || !chatId} onClick={() => { setChatId(''); setDraft(''); setError('') }}
          className="text-xs font-medium text-zinc-600 disabled:opacity-40 dark:text-zinc-400">New chat</button>
      </div>
      {!!history?.length && (
        <label className="block border-b border-zinc-200 px-4 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
          Chat history
          <select value={chatId} disabled={busy || listening} onChange={e => { setChatId(e.target.value); setDraft(''); setError('') }}
            className="mt-1 w-full truncate rounded-md border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100">
            <option value="">New conversation</option>
            {history.map(chat => <option key={chat.id} value={chat.id}>{chat.title}</option>)}
          </select>
        </label>
      )}
      <div ref={thread} role="log" aria-label="Conversation" className="min-h-44 max-h-[35dvh] space-y-3 overflow-y-auto p-4">
        {!messages.length && <p className="text-sm text-zinc-500 dark:text-zinc-400">{enabled ? 'Ask a question or try out your saved assistant instructions.' : 'Save a working AI connection to start chatting.'}</p>}
        {[...messages, ...(pending ? [pending] : [])].map((message, index) => (
          <div key={index} dir="auto" className={`w-fit max-w-[90%] whitespace-pre-wrap break-words rounded-xl px-3 py-2 text-sm ${message.role === 'user' ? 'ms-auto bg-emerald-100 text-emerald-950 dark:bg-emerald-950 dark:text-emerald-100' : 'bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100'}`}>
            <span className="sr-only">{message.role === 'user' ? 'You' : 'Assistant'}</span>{message.content}
          </div>
        ))}
        {meeting && (
          <div className="space-y-2 rounded-lg border border-zinc-200 p-3 text-sm text-zinc-800 dark:border-zinc-700 dark:text-zinc-200">
            <p className="font-medium" dir="auto">{meeting.title}</p>
            {meeting.action === 'edit_deal' ? <dl className="space-y-1">{Object.entries(meeting.edits).map(([key, value]) => <div key={key} className="flex gap-2"><dt className="font-medium">{{ value: 'Value', currency: 'Currency', status: 'Status', stage_id: 'Stage', notes: 'Notes' }[key] || key}</dt><dd dir="auto">{key === 'stage_id' ? meeting.stage_name : value}</dd></div>)}</dl>
              : <p>{new Date(meeting.meeting_at).toLocaleString()} (your time) <span className="block text-xs">{meeting.time_label}</span></p>}
            {conversation.meeting_proposal ? (
              <button type="button" disabled={busy || listening} onClick={confirm}
                className="rounded-lg bg-emerald-700 px-3 py-2 font-medium text-white disabled:opacity-40 dark:bg-emerald-700">
                {meeting.action === 'edit_deal' ? 'Confirm deal update' : 'Confirm CRM meeting'}
              </button>
            ) : <p role="status">{meeting.action === 'edit_deal' ? 'Deal update saved in Pingo.' : 'Meeting and reminder saved in Pingo.'}</p>}
          </div>
        )}
        {busy && <Spinner className="animate-spin text-emerald-600 dark:text-emerald-400" size={18} aria-label="Generating answer" />}
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-red-700 dark:text-red-300">{error}</p>}
      {usingPlan && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-4 py-2 text-xs text-zinc-600 dark:border-zinc-800 dark:text-zinc-300">
          <span>Using ChatGPT plan</span><a href="https://chatgpt.com/settings/usage" target="_blank" rel="noreferrer" className="font-medium underline">Manage usage</a>
        </div>
      )}
      {enabled && onCampaignPrepared && draft.trim() && (
        <button type="button" disabled={busy || listening} onClick={prepare}
          className="mx-3 mb-2 rounded-md px-2 py-1 text-xs font-semibold text-emerald-700 hover:underline disabled:opacity-40 dark:text-emerald-300">
          Prepare campaign from this prompt
        </button>
      )}
      <form onSubmit={send} className="flex items-end gap-2 border-t border-zinc-200 p-3 dark:border-zinc-800">
        <textarea aria-label="Message the assistant" rows={2} dir="auto" maxLength={4000} value={draft} onChange={e => setDraft(e.target.value)}
          placeholder="Message the assistant" disabled={busy || !enabled || !history}
          className="min-w-0 flex-1 resize-y rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm text-zinc-900 placeholder-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder-zinc-400" />
        <button aria-label="Send to assistant" disabled={!draft.trim() || !enabled || busy || listening || !history}
          className="rounded-lg bg-emerald-600 p-3 text-white hover:bg-emerald-700 disabled:opacity-40 dark:bg-emerald-700 dark:hover:bg-emerald-600"><ArrowUp size={18} /></button>
      </form>
      {enabled && (
        <div className="flex flex-wrap items-center gap-2 px-3 pb-3 text-xs text-zinc-600 dark:text-zinc-300">
          <button type="button" aria-label={listening ? 'Stop voice input' : 'Start voice input'} disabled={busy || !history}
            onClick={dictate} className="rounded-lg border border-zinc-300 p-2 hover:bg-zinc-100 disabled:opacity-40 dark:border-zinc-700 dark:hover:bg-zinc-800">
            {listening ? <Stop size={16} /> : <Microphone size={16} />}
          </button>
          <select aria-label="Voice input language" value={language} onChange={e => setLanguage(e.target.value)} disabled={listening}
            className="rounded-lg border border-zinc-300 bg-white px-2 py-1.5 dark:border-zinc-700 dark:bg-zinc-950">
            <option value="en-US">English</option>
            <option value="ar-EG" lang="ar">العربية</option>
          </select>
          {listening && <span role="status">Listening…</span>}
        </div>
      )}
    </section>
  )
}
