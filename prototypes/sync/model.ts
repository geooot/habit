import { z } from 'zod'

const day = z.iso.date()
export const Body = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('metric'), label: z.string().trim().min(1).max(80) }),
  z.strictObject({ kind: z.literal('brush'), day, deleted: z.boolean() }),
  z.strictObject({
    kind: z.literal('reading'), day, metric: z.uuid(), value: z.number(),
    deleted: z.boolean(),
    origin: z.strictObject({ source: z.string().min(1), key: z.string().min(1) }).optional()
  })
])
export type Body = z.infer<typeof Body>
export const Envelope = z.strictObject({
  id: z.uuid(), version: z.uuid(), expected: z.uuid().nullable(), schema: z.literal(1),
  body: z.string()
})

// The fixture has one daily reading per metric. Corrections keep its identity.
export function compatible(old: Body, next: Body) {
  if (old.kind !== next.kind || old.kind === 'metric' || next.kind === 'metric') return false
  if (old.day !== next.day || old.deleted) return false
  if (old.kind === 'reading' && next.kind === 'reading') {
    return old.metric === next.metric && old.origin?.source === next.origin?.source &&
      old.origin?.key === next.origin?.key
  }
  return true
}
