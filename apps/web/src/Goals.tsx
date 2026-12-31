import { For, Show } from 'solid-js'
import { type GoalRevision } from '@habit/client'
import { displayDate } from './Calendar'
import { Icon } from './Icon'
import { scheduleName } from './goals'

export function Goals(props: {
  goals: GoalRevision[]
  today: string
  newGoal: () => void
  edit: (goal: GoalRevision) => void
  status: string
}) {
  return (
    <main>
      <div class="head">
        <h1>Goals</h1>
        <Show when={props.goals.length}>
          <button class="link" onClick={props.newGoal}>
            <Icon name="plus" size={18} />
            Create goal
          </button>
        </Show>
      </div>
      <div class="pad">
        <Show
          when={props.goals.length}
          fallback={
            <>
              <p class="message">No goals yet</p>
              <button class="primary wide goals-empty" onClick={props.newGoal}>
                Create goal
              </button>
            </>
          }
        >
          <For each={['Active', 'Upcoming changes', 'Archived']}>
            {(name) => {
              const list = () =>
                props.goals.filter(
                  (goal) =>
                    (goal.effectiveFrom > props.today
                      ? 'Upcoming changes'
                      : goal.state === 'archived'
                        ? 'Archived'
                        : 'Active') === name,
                )
              return (
                <Show when={list().length}>
                  <h2 class="section">{name}</h2>
                  <div class="goal-list block">
                    <For each={list()}>
                      {(goal) => (
                        <div class="row">
                          <button
                            class="body"
                            aria-label={'Edit ' + goal.title}
                            onClick={() => props.edit(goal)}
                          >
                            <span class="symbol">{goal.emoji || '🎯'}</span>
                            <span class="copy">
                              {goal.title}
                              <small>
                                {scheduleName(goal.schedule)}
                                {goal.items.length > 1 ? ' · ' + goal.items.length + ' activities' : ''}
                              </small>
                              <small>
                                {goal.state === 'archived'
                                  ? 'Archive from '
                                  : goal.effectiveFrom > props.today
                                    ? 'Changes from '
                                    : 'Since '}
                                {displayDate(goal.effectiveFrom)}
                              </small>
                            </span>
                            <span class="chevron">
                              <Icon name="next" size={18} />
                            </span>
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              )
            }}
          </For>
        </Show>
        <p class="status">{props.status}</p>
      </div>
    </main>
  )
}
