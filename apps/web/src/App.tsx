import {
  createCountGoal,
  dayView,
  logCheck,
  localDate,
  undoEntry,
  isoWeek,
  type Snapshot,
  type Task,
} from '@habit/client'
import { createSignal, createMemo, For, Show, onSettled } from 'solid-js'
import { Calendar } from './Calendar'
import { EntryForm, GoalForm, type Metadata } from './Forms'
import { Icon } from './Icon'

type Notice = { message: string; entryId?: string }
type Tab = 'Day' | 'Goals'

function TaskList(props: {
  tasks: Task[]
  busy: boolean
  preview: boolean
  open: (task: Task) => void
  log: (task: Task) => void
}) {
  return (
    <div class="block">
      <For each={props.tasks}>
        {(task) => (
          <div class={['row', { settled: task.settled }]}>
            <button
              class="body"
              disabled={props.busy}
              onClick={() => props.open(task)}
              aria-label={task.title}
            >
              <span class="symbol" aria-hidden="true">
                {task.emoji}
              </span>
              <span class="copy">
                {task.title}
                <small>
                  {task.actual ?? 0} of {task.target}
                  {task.settled ? ' · Done' : ''}
                </small>
              </span>
            </button>
            <Show
              when={!task.settled && !props.preview}
              fallback={
                <span class="action static" aria-hidden="true">
                  {task.settled ? (
                    <span class="circle done">
                      <Icon name="tick" size={18} />
                    </span>
                  ) : (
                    <Icon name="next" size={18} />
                  )}
                </span>
              }
            >
              <button
                class="action"
                aria-label={'Add one to ' + task.title}
                disabled={props.busy}
                onClick={() => props.log(task)}
              >
                <span class={['circle', { empty: task.target === 1 }]}>
                  <Show when={task.target !== 1}>
                    <Icon name="plus" size={18} />
                  </Show>
                </span>
              </button>
            </Show>
          </div>
        )}
      </For>
    </div>
  )
}

// The iOS keyboard shrinks the visual viewport independently of the layout viewport.
function fitViewport() {
  const viewport = window.visualViewport
  if (!viewport) return
  const style = document.documentElement.style
  function update() {
    if (!viewport || viewport.scale !== 1) return
    style.setProperty('--viewport-height', viewport.height + 'px')
    style.setProperty('--viewport-top', viewport.offsetTop + 'px')
  }
  update()
  viewport.addEventListener('resize', update)
  viewport.addEventListener('scroll', update)
  return () => {
    viewport.removeEventListener('resize', update)
    viewport.removeEventListener('scroll', update)
  }
}

export function App(props: { initial: Snapshot; onChange: (next: Snapshot) => Promise<void> }) {
  const [snapshot, setSnapshot] = createSignal(props.initial)
  const now = () => localDate(new Date().toISOString(), props.initial.timeZone)
  const initialDate = now()
  const [today, setToday] = createSignal(initialDate)
  const [day, setDay] = createSignal(initialDate)
  const [tab, setTab] = createSignal<Tab>('Day')
  const [building, setBuilding] = createSignal(false)
  const [detail, setDetail] = createSignal<Task>()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [notice, setNotice] = createSignal<Notice>()
  let timer: number | undefined
  let saving = false
  const focused = () => !!detail() || building()
  const preview = () => day() > today()
  const view = createMemo(() => dayView(snapshot(), day()))
  const goals = createMemo(() => dayView(snapshot(), today()))
  const remaining = createMemo(() => view().daily.filter((task) => !task.settled))
  const weekly = createMemo(() => view().weekly.filter((task) => !task.settled))
  const done = createMemo(() => [...view().daily, ...view().weekly].filter((task) => task.settled))
  const empty = () => !goals().daily.length && !goals().weekly.length
  const status = () => {
    const count = snapshot().pendingCount
    return `This device only · ${count} local ${count === 1 ? 'change' : 'changes'}`
  }

  function refreshDate() {
    const date = now()
    if (date === today()) return
    if (!focused() && day() === today()) setDay(date)
    setToday(date)
  }
  onSettled(fitViewport)
  onSettled(() => {
    const interval = window.setInterval(refreshDate, 15000)
    document.addEventListener('visibilitychange', refreshDate)
    window.addEventListener('pageshow', refreshDate)
    return () => {
      clearInterval(interval)
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', refreshDate)
      window.removeEventListener('pageshow', refreshDate)
    }
  })

  function back() {
    setError('')
    setDetail(undefined)
    setBuilding(false)
  }
  function build() {
    setError('')
    setNotice(undefined)
    setBuilding(true)
  }
  async function save(change: () => Snapshot, message: string, created = false) {
    if (saving) return
    saving = true
    setBusy(true)
    setError('')
    try {
      const next = change()
      await props.onChange(next)
      setSnapshot(next)
      back()
      if (created) {
        setTab('Day')
        setDay(today())
      }
      const op = next.lastOperation?.change
      setNotice({ message, entryId: op?.kind === 'log' ? op.entry.entryId : undefined })
      clearTimeout(timer)
      timer = window.setTimeout(() => setNotice(undefined), 6000)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save on this device. Please try again.')
    } finally {
      saving = false
      setBusy(false)
    }
  }
  function log(task: Task, metadata?: Metadata) {
    if (!preview()) void save(() => logCheck(snapshot(), task, day(), metadata), task.title + ' logged')
  }
  function undo(id: string) {
    void save(() => undoEntry(snapshot(), id), 'Check-in undone')
  }
  function open(task: Task) {
    setError('')
    setNotice(undefined)
    setDetail(task)
  }
  const listProps = {
    open,
    log,
    get busy() {
      return busy()
    },
    get preview() {
      return preview()
    },
  }
  const formProps = {
    back,
    get busy() {
      return busy()
    },
    get error() {
      return error()
    },
  }
  return (
    <>
      <div class="app" inert={focused()} aria-hidden={focused() ? 'true' : undefined}>
        <Show
          when={tab() === 'Day'}
          fallback={
            <main>
              <div class="head">
                <h1>Goals</h1>
                <Show when={!empty()}>
                  <button class="link" onClick={build}>
                    <Icon name="plus" size={18} />
                    Create goal
                  </button>
                </Show>
              </div>
              <div class="pad">
                <For each={['daily', 'weekly'] as const}>
                  {(period) => (
                    <Show when={goals()[period].length}>
                      <h2 class="section">{period === 'daily' ? 'Every day' : 'Every week'}</h2>
                      <div class="block">
                        <For each={goals()[period]}>
                          {(task) => (
                            <div class="row">
                              <span class="symbol">{task.emoji}</span>
                              <span class="copy">
                                {task.title}
                                <small>
                                  {task.target} {task.target === 1 ? 'check-in' : 'check-ins'} per{' '}
                                  {period === 'daily' ? 'day' : 'week'}
                                </small>
                              </span>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  )}
                </For>
                <Show when={empty()}>
                  <p class="message">No goals yet</p>
                  <button class="primary wide" onClick={build}>
                    Create goal
                  </button>
                </Show>
                <p class="status">{status()}</p>
              </div>
            </main>
          }
        >
          <Calendar day={day()} today={today()} snapshot={snapshot()} select={setDay}>
            <Show
              when={!empty()}
              fallback={
                <div class="welcome">
                  <span class="symbol" aria-hidden="true">
                    🎯
                  </span>
                  <h2>Start with one habit</h2>
                  <p class="sub">Choose something to do each day or week.</p>
                  <button class="primary" onClick={build}>
                    <Icon name="plus" size={18} />
                    Create goal
                  </button>
                </div>
              }
            >
              <div class="section">
                <h2>{preview() ? 'Scheduled' : day() < today() ? 'Unfinished' : 'Remaining'}</h2>
                <Show when={view().daily.length}>
                  <small>
                    {view().daily.length - remaining().length} of {view().daily.length} done
                  </small>
                </Show>
              </div>
              <Show
                when={remaining().length}
                fallback={
                  <p class="block message">
                    {view().daily.length ? 'All done for the day' : 'No daily goals scheduled'}
                  </p>
                }
              >
                <TaskList {...listProps} tasks={remaining()} />
              </Show>
              <Show when={weekly().length}>
                <h2 class="section">
                  {isoWeek(day()).start === isoWeek(today()).start
                    ? 'This week'
                    : 'Week ' + isoWeek(day()).week}
                </h2>
                <TaskList {...listProps} tasks={weekly()} />
              </Show>
              <Show when={done().length}>
                <h2 class="section">Settled</h2>
                <TaskList {...listProps} tasks={done()} />
              </Show>
            </Show>
            <p class="status">{status()}</p>
          </Calendar>
        </Show>
        <nav aria-label="Main" style={{ '--tab': tab() === 'Day' ? '0%' : '100%' }}>
          {(['Day', 'Goals'] as const).map((name) => (
            <button
              aria-current={tab() === name ? 'page' : undefined}
              disabled={busy()}
              onClick={() => {
                setTab(name)
                setNotice(undefined)
                setError('')
              }}
            >
              <svg aria-hidden="true" viewBox="0 0 48 48" width="27" height="27">
                <use href={name === 'Day' ? '#obj-calendar' : '#obj-goals'} />
              </svg>
              {name}
            </button>
          ))}
        </nav>
        <Show when={error() && !focused()}>
          <div class="notice split" role="alert">
            {error()}
            <button onClick={() => setError('')}>Dismiss</button>
          </div>
        </Show>
        <Show when={!error() && notice()}>
          {(notification) => (
            <div class="notice split" role="status">
              <span>{notification().message}</span>
              <Show when={notification().entryId}>
                {(id) => (
                  <button disabled={busy()} onClick={() => undo(id())}>
                    Undo
                  </button>
                )}
              </Show>
            </div>
          )}
        </Show>
      </div>
      <Show when={building()}>
        <GoalForm
          {...formProps}
          date={today()}
          backLabel={tab()}
          save={(input) => void save(() => createCountGoal(snapshot(), input), 'Goal created', true)}
        />
      </Show>
      <Show when={detail()}>
        {(task) => (
          <EntryForm
            {...formProps}
            date={day()}
            task={task()}
            preview={preview()}
            undo={undo}
            save={(metadata) => log(task(), metadata)}
          />
        )}
      </Show>
    </>
  )
}
