import { createSignal, onSettled, Show } from 'solid-js'
import { endpoint, type Member } from '@habit/client'
import { Icon } from './Icon'
import { PairDevice } from './PairDevice'
import type { SyncController } from './sync'

type Host = 'project' | 'installed' | 'nixos'
const headings = ['Get a pairing code', 'Pair the device', 'Check the connection', 'Storage is ready']

export function StorageSetup(props: { sync: SyncController; close: (showKey: boolean) => void }) {
  const sync = props.sync
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.deviceId === profile()?.ownerId
  const [step, setStep] = createSignal(owner() ? 0 : -1)
  const [host, setHost] = createSignal<Host>('project')
  const [notice, setNotice] = createSignal('')
  const [error, setError] = createSignal('')
  const [peer, setPeer] = createSignal<Member>()
  const [checking, setChecking] = createSignal(false)
  let body!: HTMLDivElement
  let dialog!: HTMLDialogElement
  let showKey = false
  const [address, setAddress] = createSignal(location.origin)
  function server() {
    try {
      endpoint(address(), 'storage-setup-validation')
      return "'" + new URL(address()).origin.replaceAll("'", "'\\''") + "'"
    } catch {
      return ''
    }
  }
  const system = () => host() === 'nixos'
  const [name, setName] = createSignal('')
  const [createProfile, setCreateProfile] = createSignal(true)
  const validName = () =>
    !name() || (/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(name()) && !['default', 'hosted'].includes(name()))
  function command() {
    const cli = system()
      ? 'sudo -u habit-peer /run/current-system/sw/bin/habit --dir /var/lib/habit-peer'
      : host() === 'project'
        ? 'pnpm habit'
        : 'habit'
    const create = name() && createProfile() ? cli + ' profile create ' + name() + ' &&\n' : ''
    const target = name() ? ' --profile ' + name() : system() ? ' --profile default' : ''
    const action = system() ? ' storage pair' : ' storage'
    const label = name() ? ' --label ' + name() : ''
    return create + cli + target + action + label + ' --server ' + server()
  }
  const local = () => server() && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address()).hostname)
  onSettled(() => {
    dialog.showModal()
    return () => {
      if (checking() || sync.busy() === 'Pairing') sync.cancel()
    }
  })
  function go(index: number) {
    body.scrollTop = 0
    setStep(index)
    setNotice('')
    setError('')
  }
  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setNotice('Command copied')
    } catch {
      setNotice('Select the command and copy it manually.')
    }
  }
  async function check(target = peer()) {
    if (!target) return
    setChecking(true)
    setError('')
    const success = await sync.sync(target.device.deviceId)
    setChecking(false)
    if (success) go(3)
    else setError(sync.message() || 'Could not connect. Check that the peer is running and try again.')
  }
  return (
    <dialog
      aria-labelledby="storage-title"
      ref={(el) => {
        dialog = el
      }}
      onClose={() => props.close(showKey)}
      onClick={(event) => {
        if (event.target === dialog) dialog.close()
      }}
    >
      <div class={['panel backup-panel storage-setup', { 'connection-sheet': owner() }]}>
        <div class="handle" />
        <div class="split">
          <h2 id="storage-title">{step() === -1 ? 'Storage peers' : 'Set up storage peer'}</h2>
          <button class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <Show when={step() >= 0}>
          <div class="storage-steps" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span class={step() >= i ? 'reached' : ''} />
            ))}
          </div>
        </Show>
        <div
          class="backup-body"
          ref={(el) => {
            body = el
          }}
        >
          <Show when={step() >= 0}>
            <h3 aria-live="polite">{headings[step()]}</h3>
          </Show>
          <Show when={!owner()}>
            <p>Set up storage on the owner device. You can sync with paired storage peers from Settings.</p>
          </Show>
          <Show when={step() === 0}>
            <p>Run this on the computer that will keep your encrypted copy. It can’t read your habits.</p>
            <label class="storage-install">
              Installation
              <select
                value={host()}
                onChange={(e) => {
                  setHost(e.currentTarget.value as Host)
                  setNotice('')
                }}
              >
                <option value="project">Habit project folder</option>
                <option value="installed">Installed Habit CLI</option>
                <option value="nixos">NixOS service</option>
              </select>
            </label>
            <details class="storage-options">
              <summary>
                Server and profile <Icon name="down" size={16} />
              </summary>
              <label>
                Signaling server
                <input
                  type="url"
                  autocapitalize="off"
                  autocomplete="off"
                  spellcheck={false}
                  value={address()}
                  onInput={(event) => {
                    setAddress(event.currentTarget.value)
                    setNotice('')
                  }}
                />
              </label>
              <label>
                Profile name (optional)
                <input
                  placeholder={system() ? 'Use default profile' : 'Use active profile'}
                  autocapitalize="off"
                  autocomplete="off"
                  spellcheck={false}
                  maxlength={64}
                  value={name()}
                  onInput={(event) => {
                    setName(event.currentTarget.value)
                    setNotice('')
                  }}
                />
              </label>
              <Show when={name() && validName()}>
                <label class="storage-create">
                  <input
                    type="checkbox"
                    checked={createProfile()}
                    onChange={(event) => {
                      setCreateProfile(event.currentTarget.checked)
                      setNotice('')
                    }}
                  />
                  Create this profile first
                </label>
              </Show>
              <p class="sub">If this computer already stores another account, give this one a new name.</p>
            </details>
            <Show when={local()}>
              <p class="sub">
                On another computer, change the server to its HTTPS address. Localhost only works here.
              </p>
            </Show>
            <Show when={!server()}>
              <p role="alert" class="remove">
                Use HTTPS or localhost, without a path or credentials.
              </p>
            </Show>
            <Show when={!validName()}>
              <p role="alert" class="remove">
                Start with a letter or number. Use letters, numbers, underscores or hyphens. Names “default”
                and “hosted” are reserved.
              </p>
            </Show>
            <Show when={server() && validName()}>
              <div class="storage-command">
                <code aria-label="Setup command">{command()}</code>
                <button class="link" onClick={() => void copy(command())}>
                  {notice() === 'Command copied' ? notice() : 'Copy command'}
                </button>
              </div>
            </Show>
            <p class="sub">
              {system()
                ? 'Enable services.habit.storagePeer.enable first. The service picks up new profiles automatically.'
                : 'Keep the terminal open to sync. The pairing code expires in two minutes.'}
            </p>
          </Show>
          <Show when={step() === 1}>
            <Show
              when={sync.approval()}
              fallback={
                <>
                  <p>
                    Scan the QR code in the terminal or enter its device code. This setup accepts devices with
                    sync-only access.
                  </p>
                  <PairDevice
                    sync={sync}
                    storage
                    paired={(device) => {
                      setPeer(device)
                      go(2)
                    }}
                    setError={setError}
                  />
                </>
              }
            >
              {(details) => (
                <>
                  <strong>{details().label} · Sync only</strong>
                  <p>This device can store encrypted changes. It can’t read your habits.</p>
                  <code aria-label="Verification">{details().comparison}</code>
                  <p>
                    Compare this text with the terminal. If both match, type <strong>yes</strong> in the
                    terminal and approve here.
                  </p>
                </>
              )}
            </Show>
          </Show>
          <Show when={step() === 2}>
            <p>
              <strong>{peer()?.label}</strong> is paired. Check that it can receive encrypted backups.
            </p>
            <Show
              when={system()}
              fallback={
                <p>
                  Leave the command running. When the terminal says “Listening”, check the connection here.
                </p>
              }
            >
              <p>
                Once the pairing command finishes, the NixOS service starts syncing automatically. Check the
                connection here.
              </p>
            </Show>
          </Show>
          <Show when={step() === 3}>
            <strong class="live-device">Verified with {peer()?.label}</strong>
            <p>
              {sync.current()?.automatic
                ? 'Habit will sync with this peer after edits and when you reopen the app.'
                : 'Automatic sync is off. Tap Sync now in Settings to update this copy.'}
            </p>
            <p>
              Save your recovery key and the full peer ID in a password manager. You’ll need both if you lose
              your devices.
            </p>
          </Show>
          <Show when={notice() && notice() !== 'Command copied'}>
            <p class="sub" role="status">
              {notice()}
            </p>
          </Show>
          <Show when={error() && !sync.busy()}>
            <p class="remove" role="alert">
              {error()}
            </p>
          </Show>
        </div>
        <Show when={step() === 0}>
          <button class="primary" onClick={() => go(1)}>
            I have a code
          </button>
        </Show>
        <Show when={step() === 1}>
          <Show when={sync.approval()}>
            <button class="primary" disabled={sync.approval()?.approved} onClick={() => sync.decide(true)}>
              {sync.approval()?.approved ? 'Pairing…' : 'Match and approve'}
            </button>
          </Show>
          <Show
            when={sync.busy() === 'Pairing'}
            fallback={
              <button class="link" onClick={() => go(0)}>
                Back
              </button>
            }
          >
            <button class="link" onClick={sync.cancel}>
              Cancel pairing
            </button>
          </Show>
        </Show>
        <Show when={step() === 2}>
          <button class="primary" disabled={!!sync.busy() || checking()} onClick={() => void check()}>
            {checking() ? 'Checking…' : 'Check connection'}
          </button>
        </Show>
        <Show when={step() === 3}>
          <button
            class="primary"
            onClick={() => {
              showKey = true
              dialog.close()
            }}
          >
            View recovery key
          </button>
          <button class="link" onClick={() => dialog.close()}>
            Done
          </button>
        </Show>
      </div>
    </dialog>
  )
}
