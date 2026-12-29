import { createSignal, For, Show } from 'solid-js'
import type { Change, Entry, Values, Member, Snapshot, ReviewItem } from '@habit/client'
import type { SyncController } from './sync'
import { allFields, scheduleName, valueLabel } from './goals'
import { DeviceCode, PairingScanner } from './PairingQR'
import './settings.css'
export type { SyncController }

const access = {
  sync: 'Sync only. Can store and forward encrypted changes without reading your habits.',
  read: 'Can read your full history, including notes.',
  log: 'Can read your full history and log or edit entries.',
  edit: 'Can read your full history, edit goals and log entries.',
}

function describe(change: Change, snapshot: Snapshot) {
  if (change.kind === 'metric') return 'Metric · ' + change.metric.label
  if (change.kind === 'revision') return change.revision.title + ' · ' + change.revision.effectiveFrom
  const entry = change.kind === 'retract' ? change.previous : change.entry
  const item = snapshot.revisions
    .find((r) => r.revisionId === entry.revisionId)
    ?.items.find((i) => i.itemId === entry.itemId)
  const action = { retract: 'Remove', correct: 'Edit', log: 'Log' }[change.kind]
  return action + ' ' + (item?.label ?? 'entry') + ' · ' + entry.activityDate
}
function reading(entry: Entry, snapshot: Snapshot) {
  const item = snapshot.revisions
    .find((r) => r.revisionId === entry.revisionId)
    ?.items.find((i) => i.itemId === entry.itemId)
  const fields = item ? allFields(item) : []
  const values = (row: Values) =>
    Object.entries(row)
      .map(([key, value]) => {
        const field = fields.find((f) => f.fieldId === key)
        const metric = field && snapshot.metrics.find((m) => m.metricId === field.metricId)
        const label =
          field?.label ?? (key === 'note' ? 'Note' : key === 'difficulty' ? 'Difficulty' : 'Value')
        return label + ' · ' + (metric ? valueLabel(value, metric) : String(value))
      })
      .join(', ')
  return [
    entry.activityDate,
    values(entry.values),
    ...Object.values(entry.rows).flatMap((rows) =>
      rows.map((row, i) => 'Row ' + (i + 1) + ' · ' + values(row.values)),
    ),
    entry.confirmed ? 'Confirmed' : '',
  ]
    .filter(Boolean)
    .join('\n')
}
function comparison(change: Change, snapshot: Snapshot, original: boolean) {
  if (change.kind === 'metric') {
    const metric = original
      ? snapshot.metrics.find((m) => m.metricId === change.metric.metricId)
      : change.metric
    return metric ? [metric.label, metric.valueType, metric.unit].filter(Boolean).join(' · ') : 'No metric'
  }
  if (change.kind === 'revision') {
    const goal = original
      ? snapshot.revisions.findLast((r) => r.goalId === change.revision.goalId)
      : change.revision
    return goal
      ? [
          goal.title,
          goal.effectiveFrom,
          goal.state,
          scheduleName(goal.schedule),
          ...goal.items.map((item) => {
            const test = item.target.test
            return (
              item.label +
              ' · ' +
              (test.op === 'between'
                ? test.low + '–' + test.high
                : test.op === 'atMost'
                  ? '≤ ' + test.value
                  : test.op === 'atLeast'
                    ? '≥ ' + test.value
                    : 'Record a value')
            )
          }),
        ].join('\n')
      : 'No goal'
  }
  if (!original) return change.kind === 'retract' ? 'Remove this entry' : reading(change.entry, snapshot)
  const entry = change.kind === 'retract' ? change.previous : change.entry
  const item = snapshot.revisions
    .find((r) => r.revisionId === entry.revisionId)
    ?.items.find((i) => i.itemId === entry.itemId)
  const current = snapshot.entries.find(
    (e) =>
      e.entryId === entry.entryId ||
      (item?.mode === 'onePerWindow' && e.itemId === entry.itemId && e.windowStart === entry.windowStart),
  )
  return current ? reading(current, snapshot) : 'No entry'
}
function Conflict(props: { sync: SyncController; item: ReviewItem; snapshot: Snapshot }) {
  const change = () => props.item.operation.change
  function summary() {
    const proposal = change()
    return describe(proposal.kind === 'batch' ? proposal.changes.at(-1)! : proposal, props.snapshot)
  }
  function details(original: boolean) {
    const proposal = change()
    return (proposal.kind === 'batch' ? proposal.changes : [proposal])
      .map((c) => comparison(c, props.snapshot, original))
      .join('\n')
  }
  return (
    <details>
      <summary>{summary()}</summary>
      <p>Another change affected this record. Your choice will sync to paired devices.</p>
      <strong>Current</strong>
      <pre>{details(true)}</pre>
      <strong>Proposed</strong>
      <pre>{details(false)}</pre>
      <Show
        when={props.item.canDismiss}
        fallback={<small>Sync the remaining devices or review on the owner device.</small>}
      >
        <div class="split">
          <button
            class="link"
            disabled={!!props.sync.busy()}
            onClick={() => void props.sync.resolve(props.item, 'keep')}
          >
            Keep current
          </button>
          <Show when={props.item.canRetry}>
            <button
              class="link"
              disabled={!!props.sync.busy()}
              onClick={() => {
                if (confirm('Apply this change to the current record?'))
                  void props.sync.resolve(props.item, 'retry')
              }}
            >
              Apply proposed
            </button>
          </Show>
        </div>
      </Show>
    </details>
  )
}

export function Settings(props: { snapshot: Snapshot; sync: SyncController }) {
  const sync = props.sync
  const [input, setInput] = createSignal('')
  const [scanning, setScanning] = createSignal(false)
  function review(code: string) {
    setInput(code)
    void sync.pair(code).then(() => {
      if (sync.message() === 'Device paired and synced') setInput('')
    })
  }
  const profile = () => sync.current()?.profile
  const owner = () => profile()?.ownerId === profile()?.deviceId
  const others = () =>
    profile()?.members.filter((m) => !m.device.revokedAt && m.device.deviceId !== profile()?.deviceId) ?? []
  const group = (read: boolean) => others().filter((m) => m.device.capabilities.includes('decrypt') === read)
  function row(m: Member) {
    const canRead = m.device.capabilities.includes('decrypt')
    return (
      <div class="device-row">
        <div class="split">
          <div>
            <strong>{m.label}</strong>
            <Show when={canRead && sync.current()?.automatic}>
              <Show
                when={sync.connected().includes(m.device.deviceId)}
                fallback={<small>Not connected</small>}
              >
                <small class="live-device">Connected</small>
              </Show>
            </Show>
            <small>
              {canRead
                ? m.device.capabilities.includes('goals')
                  ? 'Edit goals and entries'
                  : m.device.capabilities.includes('entries')
                    ? 'Read and log'
                    : 'Read only'
                : 'Encrypted storage'}
            </small>
          </div>
          <button class="link" disabled={!!sync.busy()} onClick={() => void sync.sync(m.device.deviceId)}>
            Sync now
          </button>
        </div>
        <div class="split">
          <small>{m.device.deviceId.slice(0, 8)}</small>
          <Show when={owner()}>
            <button
              class="link remove"
              disabled={!!sync.busy()}
              onClick={() => {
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
              Revoke
            </button>
          </Show>
        </div>
      </div>
    )
  }
  return (
    <main class="settings-main">
      <div class="head">
        <h1>Settings</h1>
      </div>
      <div class="pad">
        <div class="block box sync-status">
          <h2>Device sync</h2>
          <p>{sync.status()}</p>
          <small>{profile() ? 'End-to-end encrypted' : 'Encrypted locally on this device'}</small>
          <Show when={profile()}>
            <label class="split">
              Automatic sync
              <input
                type="checkbox"
                role="switch"
                checked={!!sync.current()?.automatic}
                disabled={!!sync.busy()}
                onChange={(e) => void sync.automatic(e.currentTarget.checked)}
              />
            </label>
            <small>
              Keep Habit open on both devices for live updates. Offline edits sync when you reconnect. Storage
              devices are checked after edits and on return.
            </small>
          </Show>
        </div>
        <Show when={sync.busy()}>
          <div class="block box sync-action" role="status">
            <div class="split">
              <strong>{sync.busy()}</strong>
              <Show when={['Listening', 'Syncing', 'Pairing', 'Waiting for owner'].includes(sync.busy())}>
                <button class="link" onClick={sync.cancel}>
                  Cancel
                </button>
              </Show>
            </div>
            <Show when={sync.code() && !sync.approval()}>
              <DeviceCode code={sync.code()} />
            </Show>
            <Show when={sync.approval()}>
              {(details) => (
                <>
                  <h2>{sync.code() ? 'Join account' : details().label}</h2>
                  <p>{access[details().access]}</p>
                  <p>Only approve if both devices show this exact text.</p>
                  <code aria-label="Verification">{details().comparison}</code>
                  <button class="primary wide" onClick={() => sync.decide(true)}>
                    Match and approve
                  </button>
                </>
              )}
            </Show>
          </div>
        </Show>
        <Show when={sync.message()}>
          <p role="status" class="sync-message">
            {sync.message()}
          </p>
        </Show>
        <Show when={sync.review().length || sync.unreadable()}>
          <h2 class="section">Needs review</h2>
          <div class="block box">
            <Show when={sync.unreadable()}>
              <p>{sync.unreadable()} updates could not be verified and are excluded from progress.</p>
            </Show>
            <For each={sync.review()}>
              {(item) => <Conflict item={item} snapshot={props.snapshot} sync={sync} />}
            </For>
          </div>
        </Show>
        <Show when={owner()}>
          <h2 class="section">Pair a device</h2>
          <form
            class="block box"
            onSubmit={(e) => {
              e.preventDefault()
              review(input())
            }}
          >
            <button
              class="ghost scan-code"
              type="button"
              disabled={!!sync.busy()}
              onClick={() => setScanning(true)}
            >
              <svg
                aria-hidden="true"
                width="22"
                height="22"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
                stroke-linejoin="round"
                stroke-linecap="round"
              >
                <path d="M3 7V4a1 1 0 0 1 1-1h3m10 0h3a1 1 0 0 1 1 1v3m0 10v3a1 1 0 0 1-1 1h-3M7 21H4a1 1 0 0 1-1-1v-3M7 7h3v3H7zM14 7h3v3h-3zM7 14h3v3H7zM14 14h1v1h2v2m-3 0h.1" />
              </svg>
              Scan QR code
            </button>
            <label>
              Device code
              <input
                autocapitalize="off"
                autocomplete="off"
                spellcheck={false}
                required
                placeholder="Code from the other device"
                value={input()}
                onInput={(e) => setInput(e.currentTarget.value)}
              />
            </label>
            <button class="primary pair-manual" disabled={!!sync.busy() || !input().trim()}>
              Review device
            </button>
            <Show when={!profile() && !sync.localCount()}>
              <button
                class="link wide"
                disabled={!!sync.busy()}
                type="button"
                onClick={() => void sync.request()}
              >
                Join an existing account
              </button>
            </Show>
          </form>
          <Show when={scanning()}>
            <PairingScanner
              close={() => setScanning(false)}
              found={(code) => {
                setScanning(false)
                review(code)
              }}
            />
          </Show>
        </Show>
        <Show when={profile()}>
          {(p) => (
            <>
              <h2 class="section">Paired devices</h2>
              <div class="block box">
                <strong>This device</strong>
                <small>
                  {owner() ? 'Owner' : 'Can edit goals and entries'} · {p().deviceId}
                </small>
                <Show
                  when={
                    group(true).some((m) => !sync.connected().includes(m.device.deviceId)) ||
                    group(false).length
                  }
                >
                  <small>For manual sync, listen here and tap Sync now on the other device.</small>
                  <button class="link" disabled={!!sync.busy()} onClick={() => void sync.listen()}>
                    Listen for a connection
                  </button>
                </Show>
                <For each={group(true)}>{row}</For>
              </div>
              <Show when={group(false).length}>
                <h2 class="section">Sync only</h2>
                <div class="block box">
                  <small>These devices can store encrypted changes. They can’t read your habits.</small>
                  <For each={group(false)}>{row}</For>
                </div>
              </Show>
            </>
          )}
        </Show>
        <p class="sub hint">
          Experimental sync · Keep a trusted copy. Clearing site data removes this browser’s keys.
        </p>
      </div>
    </main>
  )
}
