import { z } from './schema.ts'

// Account membership is separate from the encrypted habit snapshot. A peer
// needs to authorize replication before it has access to any habit content.
const capability = z.enum(['sync', 'decrypt', 'entries', 'goals', 'manage', 'import'])
export type Capability = z.infer<typeof capability>
const membership = z
  .strictObject({
    accountId: z.string().regex(/\S/),
    deviceId: z.string().regex(/\S/),
    capabilities: z.array(capability).readonly(),
    kind: z.literal('agent').optional(),
    expiresAt: z.iso.datetime().optional(),
    revokedAt: z.iso.datetime().optional(),
  })
  .refine(({ capabilities: c }) => new Set(c).size === c.length, 'Duplicate capability')
  .refine(({ capabilities: c }) => c.includes('sync'), 'Devices require sync')
  .refine(({ capabilities: c }) => c.length === 1 || c.includes('decrypt'), 'Content access requires decrypt')
  .refine(
    ({ capabilities: c }) => !c.includes('import') || c.length === 3,
    'Import cannot be combined with other writes',
  )
  .refine((d) => !d.kind || !!d.expiresAt, 'Agent access needs an expiry')
  .readonly()
export type Device = z.infer<typeof membership>

export function validateDevice(device: Device): void {
  membership.parse(device)
}

export function requireCapability(device: Device, accountId: string, permission: Capability): void {
  validateDevice(device)
  if (
    device.accountId !== accountId ||
    device.revokedAt !== undefined ||
    (device.expiresAt !== undefined && Date.parse(device.expiresAt) <= Date.now()) ||
    !device.capabilities.includes(permission)
  )
    throw new Error('Device lacks ' + permission + ' access to this account')
}
