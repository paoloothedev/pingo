let installPrompt = null
const listeners = new Set()

function setInstallPrompt(prompt) {
  installPrompt = prompt
  listeners.forEach(listener => listener())
}

export function initializePwa() {
  if (!import.meta.env.PROD || !window.isSecureContext) return

  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault()
    setInstallPrompt(event)
  })
  window.addEventListener('appinstalled', () => setInstallPrompt(null))
  navigator.serviceWorker?.register('/sw.js').catch(error => console.warn('Pingo offline page could not be enabled', error))
}

export function subscribeToInstall(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function canInstall() {
  return Boolean(installPrompt)
}

export async function installPingo() {
  const prompt = installPrompt
  if (!prompt) return
  setInstallPrompt(null)
  await prompt.prompt()
}
