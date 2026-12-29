import { render } from '@solidjs/web'
import { App } from './App'
import { openPreview } from './storage'
import './style.css'

const root = document.getElementById('habit')!
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {
    const warning = document.createElement('p')
    warning.role = 'alert'
    warning.textContent = 'Offline launch is unavailable. Reopen Habit while connected to try again.'
    document.body.prepend(warning)
  })
}

try {
  const { initial, save } = await openPreview(() => {
    root.textContent = 'Close other Habit tabs to finish upgrading local storage.'
  })
  root.textContent = ''
  render(() => <App initial={initial} onChange={save} />, root)
} catch {
  root.role = 'alert'
  root.textContent = window.isSecureContext
    ? 'Could not open your local records. Check site storage and reload. Do not clear site data.'
    : 'Open Habit over HTTPS or on localhost to use local storage and offline features.'
}
