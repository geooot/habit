import { createSignal, For, onSettled, Show } from 'solid-js'
import { isEncryptedBackup, maxBackupBytes, readBackup, type Restore } from '@habit/client'
import type { SyncController } from './sync'
import { SyncActivity } from './SyncActivity'
import { Icon } from './Icon'
import './backups.css'

const titles = {
  key: 'Recovery key',
  export: 'Export backup',
  file: 'Import backup file',
  peer: 'Import from storage peer',
  reset: 'Reset Habit',
  choose: 'Sync or restore',
  pair: 'Sync your setup',
}
type Action = keyof typeof titles

export function Backups(props: { sync: SyncController }) {
  const [action, setAction] = createSignal<Action>()
  return (
    <>
      <h2>Backup & recovery</h2>
      <div class="block settings-list">
        <For each={['key', 'export', 'file', 'peer', 'reset'] as const}>
          {(item) => (
            <button class={item === 'reset' ? 'remove' : ''} onClick={() => setAction(item)}>
              {titles[item]}
              <Icon name="next" size={18} />
            </button>
          )}
        </For>
      </div>

      <Show when={action()}>
        {(initial) => (
          <BackupSheet sync={props.sync} initial={initial()} close={() => setAction(undefined)} />
        )}
      </Show>
    </>
  )
}

export function BackupSheet(props: {
  sync: SyncController
  initial: Action
  close: () => void
  joined?: () => void
  joinError?: string
}) {
  const sync = props.sync
  const [action, setAction] = createSignal(props.initial)
  const [key, setKey] = createSignal('')
  const [peerId, setPeerId] = createSignal('')
  const [file, setFile] = createSignal<File>()
  const [encrypted, setEncrypted] = createSignal(false)
  const [backup, setBackup] = createSignal<Restore>()
  const [url, setUrl] = createSignal('')
  const [error, setError] = createSignal('')
  const [sending, setSending] = createSignal('')
  const [status, setStatus] = createSignal('')
  const [working, setWorking] = createSignal(false)
  const [replacing, setReplacing] = createSignal(false)
  const controller = new AbortController()
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.ownerId === profile()?.deviceId
  const storage = () =>
    profile()?.members.filter((m) => !m.device.revokedAt && !m.device.capabilities.includes('decrypt')) ?? []
  let dialog!: HTMLDialogElement
  let download = ''
  async function run(task: () => Promise<void>) {
    setError('')
    setStatus('')
    setWorking(true)
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete this action.')
      setReplacing(false)
    } finally {
      setWorking(false)
    }
  }
  onSettled(() => {
    dialog.showModal()
    if (props.initial === 'key' || props.initial === 'export')
      void run(async () => {
        if (props.initial === 'key') {
          const secret = await sync.recoveryKey()
          if (!controller.signal.aborted) setKey(secret)
        } else {
          const contents = await sync.download()
          if (controller.signal.aborted) return
          download = URL.createObjectURL(new Blob([contents], { type: 'application/json' }))
          setUrl(download)
        }
      })
    return () => {
      controller.abort()
      if (download) URL.revokeObjectURL(download)
    }
  })
  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value)
      setStatus(label + ' copied')
    } catch {
      setStatus('Select the text and copy it manually.')
    }
  }
  function check() {
    void run(async () => {
      const source = file()
      let restored: Restore
      if (action() === 'file') {
        if (!source || !source.size || source.size > maxBackupBytes)
          throw new Error('Choose a Habit backup file up to 32 MiB.')
        const contents = await source.text()
        if (isEncryptedBackup(contents) && !key()) {
          setEncrypted(true)
          return
        }
        restored = await readBackup(contents, key())
      } else {
        restored = await sync.retrieve(peerId().trim(), key(), controller.signal)
      }
      setKey('')
      setBackup(restored)
    })
  }
  function replace() {
    setReplacing(true)
    void run(() => sync.replace(backup()))
  }
  return (
    <dialog
      ref={(el) => {
        dialog = el
      }}
      aria-labelledby="backup-title"
      onClose={() => {
        if (action() === 'pair') {
          if (sync.busy()) sync.cancel()
          if (sync.current()) props.joined?.()
        }
        props.close()
      }}
      onCancel={(e) => {
        if (replacing()) e.preventDefault()
      }}
      onClick={(e) => {
        if (e.target === dialog && !replacing()) dialog.close()
      }}
    >
      <div class={['panel backup-panel', { 'connection-sheet': action() === 'pair' }]}>
        <div class="handle" />
        <div class="split">
          <h2 id="backup-title">{backup() ? 'Restore this backup?' : titles[action()]}</h2>
          <button class="link" aria-label="Close" disabled={replacing()} onClick={() => dialog.close()}>
            ✕
          </button>
        </div>
        <div class="backup-body">
          <Show when={action() === 'choose'}>
            <button
              class="primary"
              onClick={() => {
                setAction('pair')
                void sync.request()
              }}
            >
              Sync an existing setup
            </button>
            <p>Or restore a backup from a file or storage peer.</p>
            <button class="ghost" onClick={() => setAction('file')}>
              {titles.file}
            </button>
            <button class="ghost" onClick={() => setAction('peer')}>
              {titles.peer}
            </button>
          </Show>
          <Show when={action() === 'pair'}>
            <SyncActivity sync={sync} inSheet />
            <Show when={!sync.busy()}>
              <Show
                when={sync.current()}
                fallback={
                  <button class="primary" onClick={() => void sync.request()}>
                    Try again
                  </button>
                }
              >
                <button class="primary" onClick={props.joined}>
                  Continue to Habit
                </button>
                <Show when={props.joinError}>
                  <p role="alert">{props.joinError}</p>
                </Show>
              </Show>
            </Show>
          </Show>
          <Show when={action() === 'key'}>
            <p>Save this key in your password manager for storage recovery or older encrypted backups.</p>
            <Show when={key()}>
              <div class="backup-secret">
                <strong>Recovery key</strong>
                <code aria-label="Recovery key">{key()}</code>
                <button class="link" onClick={() => void copy(key(), 'Key')}>
                  Copy key
                </button>
              </div>
            </Show>
            <Show
              when={owner()}
              fallback={
                <p>
                  This key opens older encrypted files from this device. Only the owner can provide the
                  storage recovery key.
                </p>
              }
            >
              <h3>Storage peers</h3>
              <Show when={storage().length} fallback={<p>Pair a sync-only device to add online recovery.</p>}>
                <p>
                  Save a peer ID with your key. Sync with the peer after enabling recovery. To restore, open
                  Habit on the same signaling server.
                </p>
                <For each={storage()}>
                  {(m) => (
                    <div class="backup-secret">
                      <strong>{m.label}</strong>
                      <code aria-label="Storage peer ID">{m.device.deviceId}</code>
                      <button class="link" onClick={() => void copy(m.device.deviceId, 'Peer ID')}>
                        Copy peer ID
                      </button>
                      <button
                        class="ghost"
                        disabled={!!sync.busy() || working()}
                        onClick={() => {
                          setSending(m.device.deviceId)
                          void sync.sync(m.device.deviceId)
                        }}
                      >
                        Back up now
                      </button>
                      <Show when={sending() === m.device.deviceId}>
                        <p role="status">{sync.busy() || sync.message()}</p>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </Show>
          </Show>
          <Show when={action() === 'export'}>
            <p>
              This JSON file includes your goals, metrics and check-in history. It excludes device keys and
              pairings.
            </p>
          </Show>
          <Show when={!backup() && (action() === 'file' || action() === 'peer')}>
            <Show
              when={action() === 'file'}
              fallback={
                <>
                  <p>
                    Use the ID and key saved by the owner. The storage peer must be online on this Habit
                    server.
                  </p>
                  <label>
                    Storage peer ID
                    <input
                      autocomplete="off"
                      autocapitalize="off"
                      spellcheck={false}
                      value={peerId()}
                      disabled={working()}
                      onInput={(e) => setPeerId(e.currentTarget.value)}
                    />
                  </label>
                </>
              }
            >
              <label>
                Backup file
                <input
                  type="file"
                  disabled={working()}
                  onChange={(e) => {
                    setFile(e.currentTarget.files?.[0])
                    setEncrypted(false)
                    setKey('')
                    setError('')
                  }}
                />
              </label>
            </Show>
            <Show when={encrypted()}>
              <p>This older backup is encrypted. Enter the key from the device that exported it.</p>
            </Show>
            <Show when={action() === 'peer' || encrypted()}>
              <label>
                Recovery key
                <input
                  type="password"
                  autocomplete="off"
                  autocapitalize="off"
                  spellcheck={false}
                  value={key()}
                  disabled={working()}
                  onInput={(e) => setKey(e.currentTarget.value)}
                />
              </label>
            </Show>
            <p class="sub">You’ll see what’s in the backup before anything is replaced.</p>
          </Show>
          <Show when={backup()}>
            {(restore) => (
              <>
                <div class="backup-secret">
                  <strong>
                    {restore().goalCount} {restore().goalCount === 1 ? 'goal' : 'goals'} ·{' '}
                    {restore().entryCount} {restore().entryCount === 1 ? 'check-in' : 'check-ins'}
                  </strong>
                  <p>
                    {action() === 'peer' ? 'Last synced' : 'Saved'}{' '}
                    {new Date(restore().savedAt).toLocaleString()}
                  </p>
                </div>
                <p>
                  This will replace all local data, including unsynced edits and device keys. This device will
                  own a new account with the restored history.
                </p>
                <p>
                  Other devices keep their own copies. Pair them again and save your new recovery key after
                  restoring.
                </p>
              </>
            )}
          </Show>
          <Show when={action() === 'reset'}>
            <p>
              This will permanently delete all goals, check-ins, unsynced edits and keys on this device and
              return you to setup.
            </p>
            <p>
              Other devices and backups keep their copies. Save your key and a backup first, especially if
              this is the owner device.
            </p>
          </Show>
          <Show when={working()}>
            <p role="status">{replacing() ? 'Replacing local data…' : 'Preparing backup…'}</p>
          </Show>
          <Show when={status()}>
            <p role="status">{status()}</p>
          </Show>
          <Show when={error()}>
            <p role="alert" class="remove">
              {error()}
            </p>
          </Show>
        </div>
        <Show when={url()}>
          <a
            class="primary"
            href={url()}
            download={'Habit-' + new Date().toISOString().slice(0, 10) + '.json'}
          >
            Download backup
          </a>
        </Show>
        <Show when={!backup() && (action() === 'file' || action() === 'peer')}>
          <button
            class="primary"
            disabled={
              working() ||
              (action() === 'file'
                ? !file() || (encrypted() && !key().trim())
                : !peerId().trim() || !key().trim())
            }
            onClick={check}
          >
            Check backup
          </button>
        </Show>
        <Show when={backup() || action() === 'reset'}>
          <button class="primary destructive" disabled={working() || !!sync.busy()} onClick={replace}>
            {backup() ? 'Replace and restore' : 'Delete local data'}
          </button>
          <Show when={sync.busy()}>
            <p role="status">Wait for sync to finish before replacing data.</p>
          </Show>
        </Show>
        <Show when={action() === 'key' || action() === 'export'}>
          <button class="link" onClick={() => dialog.close()}>
            Done
          </button>
        </Show>
      </div>
    </dialog>
  )
}
