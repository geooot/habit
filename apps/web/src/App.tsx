import {
  saveChange,
  saveChanges,
  type Entry,
  type Change,
  dayView,
  logCheck,
  localDate,
  isoWeek,
  type Snapshot,
  type Task,
} from '@habit/client'
import { createEffect, createSignal, createMemo, For, Show, onSettled } from 'solid-js'
import { Toast } from './Toast'
import { disconnectAgent } from './AgentPanel'
import { Introduction } from './Introduction'
import { Calendar } from './Calendar'
import { EntryForm } from './EntryForm'
import { GoalForm } from './GoalForm'
import { Goals } from './Goals'
import { Progress } from './Progress'
import { Settings, type SyncController } from './Settings'
import { itemFor, latestGoals, taskLabel, totalLabel } from './goals'
import { dayPath, paths, readRoute, tabs, type Tab } from './routes'
import { Icon, TabArt } from './Icon'

type Notice = { message: string; undo?: () => void }

function goalNotice(changes: Change[], today: string) {
  const last = changes.at(-1)
  if (last?.kind === 'cancel') return 'Scheduled change canceled'
  if (last?.kind === 'revision') return 'Goal created'
  if (last?.kind === 'edit' && (!last.replace || last.revision.effectiveFrom > today))
    return last.revision.state === 'archived' ? 'Archive scheduled' : 'Changes scheduled'
  return 'Goal updated'
}

const settledRows = new WeakMap<Task, HTMLDivElement>()

function TaskList(props: {
  tasks: Task[]
  snapshot: Snapshot
  busy: boolean
  preview: boolean
  open: (task: Task) => void
  log: (task: Task) => void
}) {
  return (
    <div class="block">
      <For each={props.tasks}>
        {(task) => {
          const needsForm = () => {
            const item = itemFor(props.snapshot, task)
            return (
              item.fields.some((field) => field.required) ||
              item.groups.length > 0 ||
              item.mode === 'onePerWindow'
            )
          }
          return (
            <div
              class={['row', { settled: task.settled }]}
              ref={(el) => {
                if (task.settled) settledRows.set(task, el)
              }}
            >
              <button
                class="body"
                disabled={props.busy}
                onClick={() => props.open(task)}
                aria-label={taskLabel(task)}
              >
                <span class="symbol" aria-hidden="true">
                  {task.emoji}
                </span>
                <span class="copy">
                  {taskLabel(task)}
                  <small>
                    {totalLabel(props.snapshot, task)}
                    {task.settled ? (task.score === 1 ? ' · Done' : ' · Over') : ''}
                  </small>
                </span>
              </button>
              <Show
                when={!task.settled && !props.preview}
                fallback={
                  <span class="action static" aria-hidden="true">
                    {task.settled ? (
                      <span class={['circle', task.score === 1 ? 'done' : 'over']}>
                        <Icon name={task.score === 1 ? 'tick' : 'close'} size={18} />
                      </span>
                    ) : (
                      <Icon name="next" size={18} />
                    )}
                  </span>
                }
              >
                <button
                  class="action"
                  aria-label={(needsForm() ? 'Log ' : 'Add one to ') + taskLabel(task)}
                  disabled={props.busy}
                  onClick={() => (needsForm() ? props.open(task) : props.log(task))}
                >
                  <Show when={!needsForm()} fallback={<Icon name="next" size={18} />}>
                    <span class={['circle', { empty: task.target === 1 }]}>
                      <Show when={task.target !== 1}>
                        <Icon name="plus" size={18} />
                      </Show>
                    </span>
                  </Show>
                </button>
              </Show>
            </div>
          )
        }}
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
    // Ignore rubber-band scrolling. Check focus on viewport events so a
    // button press won't move its target when the field loses focus.
    if (
      !document.activeElement?.matches('input, textarea') ||
      document.documentElement.clientHeight - viewport.height < 100
    ) {
      style.removeProperty('--viewport-height')
      style.removeProperty('--viewport-top')
      return
    }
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

export function App(props: {
  initial: Snapshot
  sync: SyncController
  onChange: (next: Snapshot) => Promise<Snapshot>
}) {
  const [intro, setIntro] = createSignal(props.sync.introduction)
  const [introError, setIntroError] = createSignal('')
  async function finish(hint: boolean) {
    const next = hint ? 'hint' : 'done'
    try {
      await props.sync.remember(next)
      setIntroError('')
      setIntro(next)
    } catch {
      setIntroError('Could not save setup on this device. Check available storage and try again.')
    }
  }
  const [snapshot, setSnapshot] = createSignal(props.initial)
  const now = (zone: string) => localDate(new Date().toISOString(), zone)
  const initialDate = now(props.initial.timeZone)
  const [today, setToday] = createSignal(initialDate)
  const [route, setRoute] = createSignal(readRoute(props.initial, initialDate))
  const [day, setDay] = createSignal(route().date)
  const tab = () => route().tab
  const draft = () => route().form?.draft
  const editing = () => route().form?.editing
  const detail = () => route().form?.detail
  const building = () => !!route().form && !detail()
  const [busy, setBusy] = createSignal(false)
  const [error, setError] = createSignal('')
  const [notice, setNotice] = createSignal<Notice>()
  const agentConnected = () => props.sync.agents()[0]
  let saving = false
  const focused = () => !!detail() || building()
  // Only the single-column Day view has a calendar flush with the top edge.
  const wide = matchMedia('(min-width: 700px), (horizontal-viewport-segments: 2)')
  const topSurface = () =>
    intro() === 'welcome' ? 'intro' : tab() === 'Day' && !focused() ? 'calendar' : 'paper'
  function updateTheme() {
    const surface = topSurface()
    const [light, dark] =
      surface === 'intro'
        ? ['#f0eaff', '#302447']
        : surface === 'calendar' && !wide.matches
          ? ['#ffffff', '#111115']
          : ['#f8f8fc', '#050507']
    for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]'))
      meta.content = meta.media.includes('dark') ? dark : light
  }
  createEffect(topSurface, updateTheme)
  onSettled(() => {
    wide.addEventListener('change', updateTheme)
    return () => wide.removeEventListener('change', updateTheme)
  })
  const preview = () => day() > today()
  const view = createMemo(() => dayView(snapshot(), day()))
  const goals = createMemo(() => latestGoals(snapshot()))
  const remaining = createMemo(() => view().daily.filter((task) => !task.settled))
  const weekly = createMemo(() => view().weekly.filter((task) => !task.settled))
  const done = createMemo(() => [...view().daily, ...view().weekly].filter((task) => task.settled))
  const empty = () => !goals().length
  const status = () => props.sync.status()

  // Compare consecutive views of the same day, including changes arriving via sync.
  // A rerender, tab switch or initial load should never celebrate an old check-in.
  createEffect(
    () => ({ day: day(), pending: [...remaining(), ...weekly()], settled: done() }),
    (current, previous) => {
      if (!previous || current.day !== previous.day) return
      for (const task of current.settled) {
        if (
          previous.pending.some(
            (before) =>
              before.goalId === task.goalId &&
              before.itemId === task.itemId &&
              before.windowStart === task.windowStart,
          )
        )
          settledRows.get(task)?.classList.add('just-settled')
      }
    },
  )

  function refreshDate(zone = snapshot().timeZone) {
    const date = now(zone)
    if (date === today()) return
    if (!focused() && day() === today()) setDay(date)
    setToday(date)
  }
  onSettled(() =>
    props.sync.subscribe((next) => {
      setSnapshot(next)
      refreshDate(next.timeZone)
    }),
  )
  onSettled(fitViewport)
  onSettled(() => {
    // Anchor the background animation to the visible page, even deep in a form.
    function anchorSheet(event: Event) {
      if (event.target instanceof HTMLDialogElement && !event.target.open) {
        document.documentElement.style.setProperty('--sheet-scroll', Math.max(0, window.scrollY) + 'px')
      }
    }
    document.addEventListener('beforetoggle', anchorSheet, true)
    return () => document.removeEventListener('beforetoggle', anchorSheet, true)
  })
  onSettled(() => {
    const check = () => refreshDate()
    const interval = window.setInterval(check, 15000)
    document.addEventListener('visibilitychange', check)
    window.addEventListener('pageshow', check)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', check)
      window.removeEventListener('pageshow', check)
    }
  })

  let returnNotice: Notice | undefined
  let canLeave: (() => boolean) | undefined
  let returnScroll: number | undefined
  function applyRoute() {
    const next = readRoute(snapshot(), today())
    const previous = route()
    if (next.form && !previous.form) returnScroll = window.scrollY
    setRoute(next)
    // Calendar sets its own initial week position when the Day tab mounts.
    if (next.form || (next.tab !== 'Day' && next.tab !== previous.tab)) {
      onSettled(() => window.scrollTo(0, 0))
    } else if (previous.form && previous.tab === next.tab) {
      const top = returnScroll
      onSettled(() => {
        if (top !== undefined || next.tab !== 'Day') window.scrollTo(0, top ?? 0)
        else document.querySelector('.week-stop')?.scrollIntoView({ block: 'start' })
      })
      returnScroll = undefined
    }
    if (next.tab === 'Day') setDay(next.date)
    setError('')
    setNotice(returnNotice)
    returnNotice = undefined
  }
  onSettled(() => {
    history.scrollRestoration = 'manual'
    function pop() {
      if (canLeave && !canLeave()) {
        // Back already moved the history cursor. Restore the URL without remounting the draft.
        history.pushState({ fromTab: true }, '', route().url)
        return
      }
      applyRoute()
    }
    window.addEventListener('popstate', pop)
    return () => window.removeEventListener('popstate', pop)
  })
  function navigate(name: Tab) {
    if (name === tab()) return
    history.pushState(null, '', name === 'Day' ? dayPath(day(), today()) : paths[name])
    applyRoute()
  }
  function selectDay(date: string) {
    history.replaceState(null, '', dayPath(date, today()))
    applyRoute()
  }
  function showForm(params: Record<string, string>) {
    history.pushState({ fromTab: true }, '', paths[tab()] + '#' + new URLSearchParams(params))
    applyRoute()
  }
  function back() {
    canLeave = undefined
    if (history.state?.fromTab) history.back()
    else {
      history.replaceState(null, '', route().parent)
      applyRoute()
    }
  }
  function build() {
    const params: Record<string, string> = { new: 'goal' }
    if (tab() === 'Day' && day() !== today()) params.date = day()
    showForm(params)
  }
  async function save(change: () => Snapshot, message: string, created = false) {
    if (saving) return
    const source = route()
    saving = true
    setBusy(true)
    setError('')
    try {
      if (draft() && draft()!.accountId !== snapshot().accountId)
        throw new Error('The active account changed. Reopen this form to continue.')
      const revision = editing()
      if (revision && !goals().some((goal) => JSON.stringify(goal) === JSON.stringify(revision)))
        throw new Error('This goal changed on another device. Reopen it to see the latest version.')
      const next = change()
      const committed = await props.onChange(next)
      setSnapshot(committed)
      if (source !== route()) return
      const op = next.lastOperation?.change
      const notification = { message, undo: op?.kind === 'log' ? () => undo(op.entry) : undefined }
      if (!source.form) setNotice(notification)
      else if (created && source.parent !== '/') {
        history.replaceState(null, '', '/')
        applyRoute()
        setNotice(notification)
      } else {
        returnNotice = notification
        back()
      }
    } catch (cause) {
      if (source !== route()) return
      setError(cause instanceof Error ? cause.message : 'Could not save on this device. Please try again.')
    } finally {
      saving = false
      setBusy(false)
    }
  }
  function log(task: Task) {
    if (!preview()) void save(() => logCheck(snapshot(), task, day()), task.title + ' logged')
  }
  function undo(previous: Entry) {
    void save(() => saveChange(snapshot(), { kind: 'retract', previous }), 'Check-in undone')
  }
  function open(task: Task) {
    showForm({ date: day(), goal: task.goalId, item: task.itemId })
  }
  function correct(entry: Entry) {
    showForm({ entry: entry.entryId })
  }
  const listProps = {
    get snapshot() {
      return snapshot()
    },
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
    guard(check: () => boolean) {
      canLeave = check
      return () => {
        if (canLeave === check) canLeave = undefined
      }
    },
    get busy() {
      return busy()
    },
    get error() {
      return error()
    },
  }
  return (
    <>
      <TabArt />
      <Show
        when={intro() !== 'welcome'}
        fallback={<Introduction goals={goals()} sync={props.sync} finish={finish} error={introError()} />}
      >
        <div
          class={['app', { 'agent-connected': !!agentConnected() }]}
          inert={focused()}
          aria-hidden={focused() ? 'true' : undefined}
        >
          <Show
            when={tab() === 'Day'}
            fallback={
              <>
                <Show when={tab() === 'Goals'}>
                  <Goals
                    goals={goals()}
                    today={today()}
                    newGoal={build}
                    edit={(goal) => showForm({ edit: goal.goalId })}
                    status={status()}
                  />
                </Show>
                <Show when={tab() === 'Progress'}>
                  <Progress snapshot={snapshot()} today={today()} edit={correct} />
                </Show>
                <Show when={tab() === 'Settings'}>
                  <Settings sync={props.sync} />
                </Show>
              </>
            }
          >
            <Calendar day={day()} today={today()} snapshot={snapshot()} select={selectDay}>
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
                    <Show when={intro() === 'hint' && !props.sync.paired()}>
                      <aside class="goal-tip">
                        <span>Add your first goal here</span>
                        <button aria-label="Dismiss tip" onClick={() => void finish(false)}>
                          <Icon name="close" size={18} />
                        </button>
                      </aside>
                      <Show when={introError()}>
                        <p role="alert">{introError()}</p>
                      </Show>
                    </Show>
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
          <nav aria-label="Main" style={{ '--tab': tabs.indexOf(tab()) * 100 + '%' }}>
            {tabs.map((name) => (
              <button
                aria-current={tab() === name ? 'page' : undefined}
                disabled={busy()}
                onClick={() => navigate(name)}
              >
                <svg aria-hidden="true" viewBox="0 0 48 48" width="27" height="27">
                  <use href={name === 'Day' ? '#obj-calendar' : '#obj-' + name.toLowerCase()} />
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
          <Show
            keyed
            when={!error() && notice()}
            fallback={
              <Show when={agentConnected()}>
                <div class="toast-area">
                  <div class="toast agent-status">
                    <span role="status">{agentConnected()?.label} · Agent paired</span>
                    <button
                      disabled={!!props.sync.busy()}
                      onClick={() => {
                        const agent = agentConnected()
                        if (agent) void disconnectAgent(props.sync, agent)
                      }}
                    >
                      Disconnect
                    </button>
                  </div>
                </div>
              </Show>
            }
          >
            {(notification) => (
              <Toast
                message={notification.message}
                busy={busy()}
                undo={notification.undo}
                dismiss={() => {
                  if (notice() === notification) setNotice(undefined)
                }}
              />
            )}
          </Show>
        </div>
      </Show>
      <Show when={intro() !== 'welcome' && building()}>
        <GoalForm
          {...formProps}
          date={today()}
          backLabel={tab()}
          previous={editing()}
          snapshot={draft()!}
          save={(changes) =>
            void save(() => saveChanges(snapshot(), changes), goalNotice(changes, today()), !editing())
          }
        />
      </Show>
      <Show when={intro() !== 'welcome' && detail()}>
        {(task) => (
          <EntryForm
            {...formProps}
            date={task().date}
            task={task().task}
            previous={task().previous}
            snapshot={draft()!}
            backLabel={tab()}
            preview={task().date > today()}
            undo={undo}
            save={(change) =>
              void save(
                () => saveChange(snapshot(), change),
                change.kind === 'correct' ? 'Check-in updated' : taskLabel(task().task) + ' logged',
              )
            }
          />
        )}
      </Show>
    </>
  )
}
