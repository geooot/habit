import assert from 'node:assert/strict'
import test from 'node:test'
import { requireCapability, validateDevice, type Device } from '../src/device.ts'

const device: Device = { deviceId: 'any-device', accountId: 'a', capabilities: ['sync'] }
test('ciphertext sync is independent from decryption and authoring', () => {
  requireCapability(device, 'a', 'sync')
  for (const capability of ['decrypt', 'entries', 'goals', 'manage', 'import'] as const) {
    assert.throws(() => requireCapability(device, 'a', capability))
  }
  const reader: Device = { ...device, capabilities: ['sync', 'decrypt'] }
  requireCapability(reader, 'a', 'decrypt')
  assert.throws(() => requireCapability(reader, 'a', 'entries'))
  requireCapability({ ...device, capabilities: ['sync', 'decrypt', 'entries'] }, 'a', 'entries')
})
test('unauthorized devices and invalid capability sets fail closed', () => {
  assert.throws(() => requireCapability(device, 'b', 'sync'))
  assert.throws(() => requireCapability({ ...device, revokedAt: '2027-01-04T00:00:00Z' }, 'a', 'sync'))
  for (const capabilities of [
    [],
    ['decrypt'],
    ['sync', 'sync'],
    ['sync', 'manage'],
    ['sync', 'entries'],
    ['sync', 'decrypt', 'import', 'goals'],
    ['sync', 'other'],
  ]) {
    assert.throws(() => validateDevice({ ...device, capabilities } as Device))
  }
})
