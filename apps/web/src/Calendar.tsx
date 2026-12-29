import { addDays, dayView, goalProgress, isoWeek, type Snapshot } from '@habit/client'
import { createEffect, createMemo, createSignal, For, onSettled, Show, type Element } from 'solid-js'
import landscape from './landscape.svg'
import { Icon } from './Icon'

const rowHeight = 48
const motion = matchMedia('(prefers-reduced-motion: reduce)')
const labels = ['WK', 'M', 'T', 'W', 'T', 'F', 'S', 'S']
export function displayDate(
  day: string,
  options: Intl.DateTimeFormatOptions = { month: 'long', day: 'numeric', year: 'numeric' },
) {
  return new Date(day).toLocaleDateString('en-US', { ...options, timeZone: 'UTC' })
}

function dayTitle(day: string, today: string) {
  if (day === today) return 'Today'
  if (day === addDays(today, -1)) return 'Yesterday'
  if (day === addDays(today, 1)) return 'Tomorrow'
  return displayDate(day, { weekday: 'long' })
}
function monthStart(day: string, offset = 0) {
  const date = new Date(day.slice(0, 7) + '-01')
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 10)
}
function weeksOfMonth(month: string) {
  const weeks: string[] = []
  const next = monthStart(month, 1)
  for (let d = isoWeek(month).start; d < next; d = addDays(d, 7)) weeks.push(d)
  return weeks
}
function percent(score: number | null) {
  return score == null ? 'No goals' : Math.round(score * 100) + '% complete'
}
function weekProgress(snapshot: Snapshot, start: string) {
  // Use Sunday so that goals started midweek appear. Keep ring colors stable
  // when a check-in moves a goal to the bottom of the task list.
  const { weekly, weeklyScore } = dayView(snapshot, addDays(start, 6))
  return { goals: goalProgress(weekly), score: weeklyScore }
}
function Ring(props: { score: number | null; value: number; week?: boolean; inner?: number }) {
  return (
    <span class="ring">
      <svg viewBox="0 0 40 40" fill="none" stroke-width="3.5" aria-hidden="true">
        <circle cx="20" cy="20" r="17.5" stroke="var(--track)" opacity={props.score == null ? 0.45 : 1} />
        <Show when={props.score}>
          <circle
            cx="20"
            cy="20"
            r="17.5"
            pathLength="100"
            stroke={props.week ? 'var(--orange)' : 'var(--purple)'}
            stroke-linecap="round"
            stroke-dasharray={String((props.score ?? 0) * 100) + ' 100'}
          />
        </Show>
        <Show when={props.inner !== undefined}>
          <circle cx="20" cy="20" r="13" stroke="var(--track)" stroke-width="3" />
          <Show when={props.inner}>
            <circle
              cx="20"
              cy="20"
              r="13"
              pathLength="100"
              stroke="var(--purple)"
              stroke-width="3"
              stroke-linecap="round"
              stroke-dasharray={String((props.inner ?? 0) * 100) + ' 100'}
            />
          </Show>
        </Show>
      </svg>
      {props.value}
    </span>
  )
}

type CalendarProps = {
  day: string
  today: string
  snapshot: Snapshot
  select: (day: string) => void
  children: Element
}

export function Calendar(props: CalendarProps) {
  let main!: HTMLElement
  let track!: HTMLDivElement
  let touch: Touch | undefined
  const [expanded, setExpanded] = createSignal(false)
  const [breakdown, setBreakdown] = createSignal(false)
  const month = createMemo(() => monthStart(props.day))
  const weeks = createMemo(() => weeksOfMonth(month()))
  const travel = () => rowHeight * (weeks().length - 1)
  const currentWeek = createMemo(() => isoWeek(props.day))
  const index = () => weeks().indexOf(currentWeek().start)

  // The sticky sheet grows by the same amount its trailing spacer shrinks.
  // This keeps the native scroll range constant at every point in the gesture.
  function applyScroll(distance: number, selectedRow: number) {
    const fraction = Math.min(1, Math.max(0, 1 - main.scrollTop / distance))
    const open = fraction >= 0.5
    const progress = motion.matches ? Number(open) : fraction
    const shift = selectedRow * rowHeight * (1 - progress)
    const extra = distance * progress
    track.toggleAttribute('data-month', progress === 1)
    track.style.setProperty('--progress', String(progress))
    track.style.setProperty('--open', extra + 'px')
    track.style.setProperty('--shift', -shift + 'px')
    track.querySelectorAll<HTMLElement>('.week').forEach((row, i) => {
      row.inert = i !== selectedRow && (i * rowHeight < shift - 0.5 || i * rowHeight > shift + extra + 0.5)
      row.ariaHidden = row.inert ? 'true' : null
    })
    setExpanded(open)
  }
  const syncScroll = () => applyScroll(travel(), index())
  function scroll(open: boolean, animate = true) {
    main.scrollTo({ top: open ? 0 : travel(), behavior: animate && !motion.matches ? 'smooth' : 'instant' })
    syncScroll()
  }
  onSettled(() => {
    const size = () => track.style.setProperty('--screen', main.clientHeight + 'px')
    const observer = new ResizeObserver(size)
    observer.observe(main)
    size()
    scroll(false, false)
    return () => observer.disconnect()
  })
  createEffect(
    () => ({ distance: travel(), selectedRow: index() }),
    ({ distance, selectedRow }) => applyScroll(distance, selectedRow),
    { defer: true },
  )
  function choose(day: string, showWeek = false, keepOpen = false) {
    props.select(day)
    setBreakdown(showWeek)
    onSettled(() => scroll(keepOpen))
  }
  function swipe(end: Touch) {
    if (!touch) return
    const dx = end.clientX - touch.clientX
    const dy = end.clientY - touch.clientY
    if (Math.abs(dx) > Math.max(50, Math.abs(dy) * 1.5)) {
      choose(addDays(props.day, dx < 0 ? 7 : -7), false, expanded())
    }
    touch = undefined
  }

  return (
    <main
      class="agenda"
      ref={(el) => {
        main = el
      }}
      onScroll={syncScroll}
    >
      <div
        class="track"
        ref={(el) => {
          track = el
        }}
        style={{ '--travel': travel() + 'px', '--week-height': rowHeight + 'px' }}
      >
        <div class="snap" />
        <div class="snap week-stop" />
        <div class="sheet panes">
          <div
            onTouchStart={(event) => {
              touch = event.touches.length === 1 ? event.touches[0] : undefined
            }}
            onTouchEnd={(event) => swipe(event.changedTouches[0])}
          >
            <div class="mast">
              <div class="hero" inert={expanded()}>
                <img class="scene" alt="" src={landscape} />
                <h1>{dayTitle(props.day, props.today)}</h1>
                <button class="date" onClick={() => scroll(true)}>
                  {displayDate(props.day)} <Icon name="down" size={15} />
                </button>
              </div>
              <div class="head" inert={!expanded()}>
                <h2>{displayDate(month(), { month: 'long', year: 'numeric' })}</h2>
                <div>
                  <button
                    class="action"
                    aria-label="Previous month"
                    onClick={() => choose(monthStart(props.day, -1), false, true)}
                  >
                    <Icon name="back" />
                  </button>
                  <button
                    class="action"
                    aria-label="Next month"
                    onClick={() => choose(monthStart(props.day, 1), false, true)}
                  >
                    <Icon name="next" />
                  </button>
                </div>
              </div>
            </div>
            <div class="calendar">
              <div class="labels" aria-hidden="true">
                {labels.map((label) => (
                  <span class="dow">{label}</span>
                ))}
              </div>
              <div class="window">
                <div class="weeks">
                  <For each={weeks()}>
                    {(start) => {
                      const week = isoWeek(start).week
                      const weekly = createMemo(() => weekProgress(props.snapshot, start))
                      const paired = () => weekly().goals.length === 2
                      return (
                        <div class="week">
                          <button
                            class="day weekno"
                            aria-label={'Week ' + week + ', ' + percent(weekly().score)}
                            onClick={() => choose(currentWeek().start === start ? props.day : start, true)}
                          >
                            <Ring
                              value={week}
                              score={paired() ? weekly().goals[0].score : weekly().score}
                              inner={paired() ? weekly().goals[1].score : undefined}
                              week
                            />
                          </button>
                          {Array.from({ length: 7 }, (_, i) => {
                            const date = addDays(start, i)
                            const score = createMemo(() => dayView(props.snapshot, date).dailyScore)
                            return (
                              <button
                                class={[
                                  'day',
                                  {
                                    chosen: date === props.day,
                                    today: date === props.today,
                                    future: date > props.today,
                                    faint: date.slice(0, 7) !== month().slice(0, 7),
                                  },
                                ]}
                                aria-current={date === props.today ? 'date' : undefined}
                                aria-pressed={date === props.day ? 'true' : 'false'}
                                aria-label={
                                  displayDate(date) +
                                  ', ' +
                                  (date > props.today ? 'Upcoming' : percent(score()))
                                }
                                onClick={() => choose(date)}
                              >
                                <Ring value={Number(date.slice(-2))} score={score()} />
                              </button>
                            )
                          })}
                        </div>
                      )
                    }}
                  </For>
                </div>
              </div>
              <div class="calendar-tools">
                <button
                  class="grip"
                  aria-expanded={expanded() ? 'true' : 'false'}
                  aria-label={expanded() ? 'Close month' : 'Show month'}
                  onClick={() => scroll(!expanded())}
                >
                  <Icon name="down" size={18} />
                </button>
                <Show when={props.day !== props.today}>
                  <button class="link" aria-label="Go to today" onClick={() => choose(props.today)}>
                    Today
                  </button>
                </Show>
              </div>
            </div>
          </div>
          <div class="pad">
            <Show when={breakdown()}>
              <div class="box block breakdown">
                <div class="split">
                  <h2>Week {currentWeek().week}</h2>
                  <button class="action" aria-label="Close week" onClick={() => setBreakdown(false)}>
                    <Icon name="close" />
                  </button>
                </div>
                <For
                  each={weekProgress(props.snapshot, currentWeek().start).goals}
                  fallback={<p class="sub">No weekly goals</p>}
                >
                  {(task) => (
                    <p class="split">
                      <span>{task.title}</span>
                      <small>{percent(task.score)}</small>
                    </p>
                  )}
                </For>
              </div>
            </Show>
            {props.children}
          </div>
        </div>
      </div>
    </main>
  )
}
