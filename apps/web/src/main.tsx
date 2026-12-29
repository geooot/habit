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
  const { initial, save } = await openPreview()
  render(() => <App initial={initial} onChange={save} />, root)
} catch (error) {
  console.error(error)
  root.role = 'alert'
  root.textContent = window.isSecureContext
    ? 'Could not open Habit. Check that this browser allows site storage, then reload.'
    : 'Open Habit over HTTPS or on localhost to use local storage and offline features.'
}
