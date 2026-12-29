import { addDays, dayView, type Entry, type GoalRevision, type Snapshot, type Task } from '@habit/client'
import { latestGoals } from './goals'

export const paths = { Day: '/', Goals: '/goals', Progress: '/progress', Settings: '/settings' }
export type Tab = keyof typeof paths
export const tabs = Object.keys(paths) as Tab[]

type Form = {
  draft: Snapshot
  editing?: GoalRevision
  detail?: { task: Task; date: string; previous?: Entry }
}

export function dayPath(date: string, today: string) {
  return date === today ? '/' : '/#date=' + date
}

// Resolve a form once at navigation time so incoming sync changes don't replace its draft.
// Fragments keep local record identifiers out of server requests.
export function readRoute(snapshot: Snapshot, today: string) {
  const tab = tabs.find((name) => paths[name] === location.pathname) ?? 'Day'
  const params = new URLSearchParams(location.hash.slice(1))
  let date = today
  if (tab === 'Day') {
    date = params.get('date') || today
    try {
      // Leave room for the calendar to render adjacent weeks and months.
      addDays(date, -60)
      addDays(date, 60)
    } catch {
      date = today
    }
  }
  const parent = tab === 'Day' ? dayPath(date, today) : paths[tab]
  let form: Form | undefined
  if ((tab === 'Goals' || tab === 'Day') && params.has('new')) {
    form = { draft: snapshot }
  } else if (tab === 'Goals' && params.has('edit')) {
    const editing = latestGoals(snapshot).find((goal) => goal.goalId === params.get('edit'))
    if (editing) form = { draft: snapshot, editing }
  } else if ((tab === 'Day' && params.has('item')) || (tab === 'Progress' && params.has('entry'))) {
    const previous =
      tab === 'Progress' ? snapshot.entries.find((entry) => entry.entryId === params.get('entry')) : undefined
    if (tab === 'Day' || previous) {
      const activityDate = previous?.activityDate ?? date
      const view = dayView(snapshot, activityDate)
      const goalId = previous?.goalId ?? params.get('goal')
      const itemId = previous?.itemId ?? params.get('item')
      const task = [...view.daily, ...view.weekly].find((t) => t.goalId === goalId && t.itemId === itemId)
      if (task) form = { draft: snapshot, detail: { task, date: activityDate, previous } }
    }
  }
  if (!form && location.pathname + location.hash !== parent) history.replaceState(null, '', parent)
  return { tab, date, parent, form, url: location.href }
}
