import { z } from 'zod'
import type { Task } from './index.ts'

const date = z.iso.date().optional().describe('YYYY-MM-DD in the Habit time zone')
const key = z.string().trim().min(1).max(128).describe('Unique operation key. Reuse unchanged for retries.')
const day = z.strictObject({ date })
const label = z.string().trim().min(1).max(256)
const repeat = z.enum(['daily', 'weekly', 'weekdays', 'interval'])
const field = z.strictObject({
  label,
  valueType: z.enum(['number', 'text', 'boolean', 'date', 'time', 'choice']).default('number'),
  unit: label.optional(),
  choices: z.array(label).min(2).optional(),
  repeated: z.boolean().optional().describe('Collect once per row, e.g. reps in each set.'),
  required: z.boolean().optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  step: z.number().positive().optional(),
})
const settings = {
  emoji: z
    .string()
    .max(64)
    .optional()
    .describe('Choose a distinct relevant emoji unless the user specifies otherwise.'),
  preferredTime: z.iso.time({ precision: -1 }).optional(),
  weekdays: z
    .array(z.int().min(1).max(7))
    .min(1)
    .max(7)
    .optional()
    .describe('For weekdays, Monday=1 through Sunday=7.'),
  everyDays: z.int().positive().optional().describe('For interval, e.g. 14 for every other week.'),
  items: z
    .array(label)
    .min(1)
    .optional()
    .describe('Independent item names sharing fields and target. Replaces the list when supplied.'),
  fields: z.array(field).max(99).optional().describe('Shared measurements. Replaces the list when supplied.'),
  progress: z
    .union([
      z.strictObject({ rule: z.literal('entries') }),
      z.strictObject({ rule: z.enum(['sum', 'record', 'limit']), field: label }),
    ])
    .optional()
    .describe(
      'Count entries, sum a numeric field, record a reading or limit a confirmed total. Identify the field by label.',
    ),
  target: z
    .number()
    .optional()
    .describe('Count or measured amount. Defaults to 1 check-in. Omit for record.'),
  date,
  key,
}
const createGoal = z.strictObject({ title: label, repeat, ...settings })
const updateGoal = z.strictObject({
  goalId: label,
  cancelUpcoming: z
    .literal(true)
    .optional()
    .describe('Cancel the latest scheduled change. Supply only goalId and key with this flag.'),
  title: label.optional(),
  repeat: repeat.optional(),
  ...settings,
})
const values = z.record(label, z.union([z.number(), z.string(), z.boolean()]))
const log = z.strictObject({
  itemId: label,
  date,
  key,
  values: values.optional().describe('Values keyed by fieldId from habit_goals.'),
  rows: z
    .record(label, z.array(values))
    .optional()
    .describe('Map groupId to rows of values keyed by fieldId.'),
  confirmed: z.boolean().optional().describe('Only confirm a total when explicitly requested.'),
})
export type CreateGoal = z.infer<typeof createGoal>
export type UpdateGoal = z.infer<typeof updateGoal>
export type Log = z.infer<typeof log>
export const tools = {
  habit_goals: {
    description: 'Read active rules, upcoming revisions, item and field IDs, and their metric definitions.',
    inputSchema: day,
    annotations: { readOnlyHint: true },
  },
  habit_due: {
    description: 'Read daily and weekly tasks, item IDs and progress on a date.',
    inputSchema: day,
    annotations: { readOnlyHint: true },
  },
  habit_create_goal: {
    description: 'Save an approved recurring goal. Date is the first day. Requires edit access.',
    inputSchema: createGoal,
  },
  habit_update_goal: {
    description:
      'Title, emoji and preferred time change immediately. Edit unused goals or scheduled changes in place. Other rule changes start tomorrow or next Monday for weekly schedules. Date overrides the start. Returns effectiveFrom.',
    inputSchema: updateGoal,
  },
  habit_log: {
    description: 'Record a requested check-in, reading or repeated rows for an item from habit_due.',
    inputSchema: log,
  },
}

export function summary({ entries, ...task }: Task) {
  return { ...task, checkIns: entries.length }
}
