import { createSignal, onSettled, Show } from 'solid-js'
import { endpoint, type Member } from '@habit/client'
import { storageStatus, type SiteStorage } from './hosted'
import { Icon } from './Icon'
import { PairDevice } from './PairDevice'
import type { SyncController } from './sync'

type Host = 'project' | 'installed' | 'nixos'
const headings = ['Start the peer', 'Pair the device', 'Check the connection', 'Storage is ready']

export function StorageSetup(props: { sync: SyncController; close: (showKey: boolean) => void }) {
  const sync = props.sync
  const [step, setStep] = createSignal(-1)
  const [site, setSite] = createSignal<SiteStorage>()
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.deviceId === profile()?.ownerId
  const discovery = new AbortController()
  const [hosted, setHosted] = createSignal(false)
  function existing() {
    const status = site()
    if (status?.status === 'paired')
      return profile()?.members.find(
        (m) =>
          m.device.deviceId === status.deviceId &&
          !m.device.revokedAt &&
          !m.device.capabilities.includes('decrypt'),
      )
  }
  function incomplete() {
    const id = sync.current()?.hostedPeerId
    if (site()?.status === 'available' && id)
      return profile()?.members.find((m) => m.device.deviceId === id && !m.device.revokedAt)
  }
  async function discover() {
    const result = await storageStatus(discovery.signal)
    if (discovery.signal.aborted) return
    setSite(result)
    if (result.status === 'disabled' && owner() && step() === -1) go(0)
  }
  async function connectSite() {
    setError('')
    setHosted(true)
    const target = existing() ?? (await sync.pair({ hosted: true }))
    if (discovery.signal.aborted) return
    if (!target) {
      setError(sync.message() || 'Pairing failed. Try again.')
      await discover()
      return
    }
    setPeer(target)
    setSite({ status: 'paired', deviceId: target.device.deviceId })
    await check(target)
  }
  const [host, setHost] = createSignal<Host>('project')
  const [notice, setNotice] = createSignal('')
  const [error, setError] = createSignal('')
  const [peer, setPeer] = createSignal<Member>()
  const [checking, setChecking] = createSignal(false)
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
  const command = () =>
    system()
      ? 'sudo -u habit-peer /run/current-system/sw/bin/habit --dir /var/lib/habit-peer pair --access sync --label Homelab --server ' +
        server()
      : (host() === 'project' ? 'pnpm habit' : 'habit') + ' storage --server ' + server()
  const startService = 'sudo systemctl start habit-peer.service'
  const local = () => server() && ['localhost', '127.0.0.1', '[::1]'].includes(new URL(address()).hostname)
  onSettled(() => {
    dialog.showModal()
    if (owner()) void discover()
    return () => {
      discovery.abort()
      if (checking() || sync.busy() === 'Pairing') sync.cancel()
    }
  })
  function go(index: number) {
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
      <div class="panel backup-panel storage-setup">
        <div class="handle" />
        <div class="split">
          <h2 id="storage-title">{step() === -1 || hosted() ? 'Storage peers' : 'Set up storage peer'}</h2>
          <button class="link" aria-label="Close" onClick={() => dialog.close()}>
            <Icon name="close" />
          </button>
        </div>
        <Show when={step() >= 0 && !hosted()}>
          <div class="storage-steps" aria-hidden="true">
            {[0, 1, 2, 3].map((i) => (
              <span class={step() >= i ? 'reached' : ''} />
            ))}
          </div>
        </Show>
        <div class="backup-body">
          <Show when={step() >= 0}>
            <h3 aria-live="polite">{headings[step()]}</h3>
          </Show>
          <Show when={step() === -1}>
            <Show
              when={owner()}
              fallback={
                <p>
                  Set up storage on the owner device. You can sync with paired storage peers from Settings.
                </p>
              }
            >
              <Show when={site()} fallback={<p role="status">Checking this site for storage…</p>}>
                {(result) => (
                  <>
                    <div class="storage-host">
                      <Icon name="lock" size={42} />
                      <div>
                        <h3>{location.host}</h3>
                        <small>Hosted by this site</small>
                      </div>
                    </div>
                    <p>
                      Keep an encrypted copy here so your devices can sync at different times. The storage
                      peer can’t read your habits.
                    </p>
                    <Show when={result().status === 'paired' && !existing()}>
                      <p>This site’s storage peer is already in use.</p>
                    </Show>
                    <Show when={result().status === 'busy'}>
                      <p>Another pairing is in progress. Try again shortly.</p>
                    </Show>
                    <Show when={result().status === 'unavailable'}>
                      <p role="status">Site storage is unavailable. Check your connection and try again.</p>
                    </Show>
                    <Show when={incomplete()}>
                      {(entry) => (
                        <p role="alert">
                          This site no longer has the paired copy. Revoke {entry().label} (
                          {entry().device.deviceId.slice(0, 8)}) in Connections before pairing again.
                        </p>
                      )}
                    </Show>
                    <Show when={(result().status === 'available' && !incomplete()) || existing()}>
                      <button
                        class="primary"
                        disabled={!!sync.busy() || checking()}
                        onClick={() => void connectSite()}
                      >
                        {checking()
                          ? 'Checking connection…'
                          : sync.busy() === 'Pairing'
                            ? 'Pairing…'
                            : existing()
                              ? 'Check connection'
                              : 'Pair with this site'}
                      </button>
                    </Show>
                    <Show when={result().status === 'unavailable' || result().status === 'busy'}>
                      <button class="ghost" onClick={() => void discover()}>
                        Try again
                      </button>
                    </Show>
                  </>
                )}
              </Show>
              <Show
                when={!sync.busy() && site()}
                fallback={
                  <Show when={sync.busy()}>
                    <button class="link" onClick={sync.cancel}>
                      Cancel
                    </button>
                  </Show>
                }
              >
                <button
                  class="link"
                  onClick={() => {
                    setHosted(false)
                    go(0)
                  }}
                >
                  Set up my own storage peer
                </button>
              </Show>
            </Show>
          </Show>
          <Show when={step() === 0}>
            <p>
              On a computer you can leave running, open a terminal and run this command. Keep the terminal
              open while you pair.
            </p>
            <label>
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
            <Show when={system()}>
              <p class="sub">
                Enable <strong>services.habit.storagePeer.enable</strong> in the Habit NixOS module first.
              </p>
            </Show>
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
            <p class="sub">
              Use the address this peer can reach for the same Habit server. The server connects your devices.
              Encrypted data goes directly to the peer.
            </p>
            <Show
              when={server()}
              fallback={
                <p role="alert" class="remove">
                  Use an HTTPS address or localhost, without a path or credentials.
                </p>
              }
            >
              <div class="backup-secret">
                <code aria-label="Setup command">{command()}</code>
                <button class="link" onClick={() => void copy(command())}>
                  Copy command
                </button>
              </div>
            </Show>
            <Show when={local()}>
              <p class="sub">
                This address works on this computer. On another machine, replace it with the HTTPS address for
                this Habit server.
              </p>
            </Show>
            <Show when={!system()}>
              <p class="sub">
                A new peer shows a code for two minutes. Running the command again resumes an existing peer.
              </p>
            </Show>
          </Show>
          <Show when={step() === 1}>
            <Show
              when={sync.busy() === 'Pairing'}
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
                    failed={setError}
                  />
                </>
              }
            >
              <Show when={sync.approval()} fallback={<p role="status">Connecting to the peer…</p>}>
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
          </Show>
          <Show when={step() === 2}>
            <p>
              <strong>{peer()?.label}</strong> received your first encrypted copy.
            </p>
            <Show
              when={system()}
              fallback={
                <p>
                  Leave the command running. When the terminal says “Listening”, check the connection here.
                </p>
              }
            >
              <p>Start the service on your NixOS host, then check the connection.</p>
              <div class="backup-secret">
                <code>{startService}</code>
                <button class="link" onClick={() => void copy(startService)}>
                  Copy command
                </button>
              </div>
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
          <Show when={notice()}>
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
          <Show when={site()?.status !== 'disabled'}>
            <button class="link" onClick={() => go(-1)}>
              Back
            </button>
          </Show>
        </Show>
        <Show when={step() === 1}>
          <Show when={sync.approval()}>
            <button class="primary" onClick={() => sync.decide(true)}>
              Match and approve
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
