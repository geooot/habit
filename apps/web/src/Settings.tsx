import { HomeScreen } from './HomeScreen'
import { PairDevice } from './PairDevice'
import { Backups } from './Backups'
import { AgentPanel, deviceAccess, disconnectAgent } from './AgentPanel'
import { createSignal, For, onSettled, Show } from 'solid-js'
import type { Member } from '@habit/client'
import type { SyncController } from './sync'
import { SyncActivity } from './SyncActivity'
import { Icon } from './Icon'
import './settings.css'
export type { SyncController }

export function ConnectionSheet(props: {
  sync: SyncController
  pairing: boolean
  setup?: boolean
  close: () => void
}) {
  const sync = props.sync
  const [error, setError] = createSignal('')
  let dialog!: HTMLDialogElement
  onSettled(() => {
    dialog.showModal()
  })
  function close() {
    if (sync.busy() === 'Pairing' || (props.pairing && sync.busy())) sync.cancel()
    props.close()
  }
  return (
    <dialog
      ref={(el) => {
        dialog = el
      }}
      aria-labelledby="connection-title"
      onClose={close}
      onClick={(event) => {
        if (event.target === dialog) dialog.close()
      }}
    >
      <div class="panel backup-panel connection-panel connection-sheet">
        <div class="handle" />
        <div class="split">
          <h2 id="connection-title">{props.pairing ? 'Pair a device' : 'Agent access'}</h2>
          <button class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <div class="backup-body">
          <Show when={props.pairing} fallback={<AgentPanel sync={sync} setup={props.setup} />}>
            <Show
              when={!sync.approval() && sync.busy() !== 'Waiting for owner'}
              fallback={<SyncActivity sync={sync} />}
            >
              <PairDevice
                sync={sync}
                paired={() => dialog.close()}
                joined={() => dialog.close()}
                setError={setError}
              />
              <Show when={error() && !sync.busy()}>
                <p role="alert">{error()}</p>
              </Show>
            </Show>
          </Show>
        </div>
      </div>
    </dialog>
  )
}

export function Settings(props: { sync: SyncController }) {
  const sync = props.sync
  const [setup, setSetup] = createSignal<'pair' | 'agent'>()
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.ownerId === profile()?.deviceId
  const others = () =>
    profile()?.members.filter((m) => !m.device.revokedAt && m.device.deviceId !== profile()?.deviceId) ?? []
  function feedback(id?: string) {
    return (
      <Show when={sync.notice()}>
        {(notice) => (
          <Show
            when={
              id
                ? notice().id === id && notice().error
                : !others().some((m) => m.device.deviceId === notice().id)
            }
          >
            <p class="sync-message" role={notice().error ? 'alert' : 'status'}>
              {notice().text}
            </p>
          </Show>
        )}
      </Show>
    )
  }
  function row(m: Member) {
    const menuId = 'device-actions-' + m.device.deviceId
    let menu!: HTMLDivElement
    const active = () => sync.activeDevice() === m.device.deviceId
    const syncing = () => active() && sync.busy() === 'Syncing'
    const waiting = () => sync.current()?.mailbox?.waiting.includes(m.device.deviceId)
    const result = () => {
      const notice = sync.notice()
      return notice?.id === m.device.deviceId && !notice.error ? notice.text : undefined
    }
    const lastSync = () => sync.current()?.peerSync?.[m.device.deviceId]
    const canRead = m.device.capabilities.includes('decrypt')
    return (
      <div class="device-row">
        <div class="split">
          <div>
            <strong>{m.label}</strong>
            <Show when={m.device.expiresAt}>
              <small>
                {m.device.kind === 'agent' ? 'Agent · ' : ''}Expires{' '}
                {new Date(m.device.expiresAt!).toLocaleString()}
              </small>
            </Show>
            <Show when={syncing() || (waiting() && sync.notice()?.id !== m.device.deviceId)}>
              <small role="status">{syncing() ? 'Syncing…' : 'Awaiting receipt'}</small>
            </Show>
            <small>{deviceAccess(m)}</small>
            <Show when={result() || !canRead || lastSync()}>
              <small role="status">
                {result() ??
                  (lastSync() ? 'Last sync ' + new Date(lastSync()!).toLocaleString() : 'No recorded sync')}
              </small>
            </Show>
            <small>{m.device.deviceId.slice(0, 8)}</small>
          </div>
          <button
            class="device-options"
            aria-label={'Actions for ' + m.label}
            popovertarget={menuId}
            disabled={!!sync.busy() && !syncing()}
            onClick={(event) => {
              const rect = event.currentTarget.getBoundingClientRect()
              menu.style.right = document.documentElement.clientWidth - rect.right + 'px'
              const above = rect.bottom + 112 > window.innerHeight && rect.top > 112
              menu.style.top = window.scrollY + (above ? rect.top - 4 : rect.bottom + 4) + 'px'
              menu.style.transform = above ? 'translateY(-100%)' : ''
            }}
          >
            <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <circle cx="5" cy="12" r="2" />
              <circle cx="12" cy="12" r="2" />
              <circle cx="19" cy="12" r="2" />
            </svg>
          </button>
          <div
            id={menuId}
            ref={(el) => {
              menu = el
            }}
            popover="auto"
            class="device-menu"
          >
            <button
              disabled={!!sync.busy() && !syncing()}
              onClick={() => {
                menu.hidePopover()
                if (syncing()) sync.cancel()
                else void sync.sync(m.device.deviceId)
              }}
            >
              {syncing() ? 'Cancel sync' : 'Sync now'}
            </button>
            <Show when={owner()}>
              <button
                class="remove"
                disabled={!!sync.busy()}
                onClick={() => {
                  menu.hidePopover()
                  if (m.device.kind === 'agent') return void disconnectAgent(sync, m)
                  if (
                    confirm(
                      'Revoke ' +
                        m.label +
                        '? Existing copies cannot be erased. Sync the remaining devices to apply this change.',
                    )
                  )
                    void sync.revoke(m.device.deviceId)
                }}
              >
                {active() && sync.busy() === 'Revoking' ? 'Revoking…' : 'Revoke'}
              </button>
            </Show>
          </div>
        </div>
        {feedback(m.device.deviceId)}
      </div>
    )
  }
  return (
    <main class="settings-main">
      <div class="head">
        <h1>Settings</h1>
      </div>
      <div class="pad panes settings-layout">
        <div>
          <HomeScreen settings />
          <Show when={owner()}>
            <section>
              <h2>Connections</h2>
              <div class="block settings-list">
                <button disabled={!!sync.busy()} onClick={() => setSetup('pair')}>
                  Pair a device <Icon name="next" size={18} />
                </button>
                <button disabled={!!sync.busy()} onClick={() => setSetup('agent')}>
                  Agent access
                  <Show when={sync.agents().length}>
                    <small class="live-device">Paired</small>
                  </Show>
                  <Icon name="next" size={18} />
                </button>
              </div>
            </section>
          </Show>
          <Show when={profile()}>
            {(p) => (
              <section>
                <h2>Paired devices</h2>
                <div class="block box">
                  <details>
                    <summary>This device</summary>
                    <small>
                      {owner() ? 'Owner' : 'Can edit goals and entries'} · {p().deviceId}
                    </small>
                  </details>
                  <For each={others()}>{row}</For>
                  {feedback()}
                  <Show when={sync.expiryError()}>
                    <p role="alert" class="sync-message">
                      {sync.expiryError()}
                    </p>
                  </Show>
                  <Show when={sync.failure()}>
                    <p role="alert" class="sync-message">
                      {sync.failure()}
                    </p>
                  </Show>
                  <Show when={sync.unmatched().length}>
                    <details class="sync-message">
                      <summary>View unmatched offline check-ins</summary>
                      <p>
                        These check-ins used different goal rules for the same period. They remain on this
                        device but are excluded from progress and backups. Copy the details before replacing
                        your data.
                      </p>
                      <For each={sync.unmatched()}>
                        {(entry) => <p style="overflow-wrap:anywhere">{JSON.stringify(entry)}</p>}
                      </For>
                    </details>
                  </Show>
                  <Show when={sync.unreadable()}>
                    <p role="alert" class="sync-message">
                      {sync.unreadable()} updates could not be verified and are excluded from progress.
                    </p>
                  </Show>
                </div>
              </section>
            )}
          </Show>
        </div>
        <div>
          <section>
            <Backups sync={sync} />
          </section>

          <p class="sub">
            Experimental sync · Keep a trusted copy. Clearing site data removes this browser’s keys.
          </p>
          <section>
            <h2>About</h2>
            <div class="block settings-list">
              <a href="https://github.com/geooot/habit" target="_blank" rel="noopener noreferrer">
                Habit on GitHub <Icon name="external" size={18} />
              </a>
            </div>
          </section>
        </div>
      </div>
      <Show when={setup()}>
        <ConnectionSheet sync={sync} pairing={setup() === 'pair'} close={() => setSetup(undefined)} />
      </Show>
    </main>
  )
}
