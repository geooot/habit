import { base64url, CompactEncrypt, compactDecrypt } from 'jose'

export const maxBackupBytes = 32 * 1024 * 1024
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function newRecoveryKey() {
  return 'habit1.' + base64url.encode(crypto.getRandomValues(new Uint8Array(32)))
}

function keyBytes(value: string) {
  const encoded = value.trim().replace(/\s/g, '')
  if (!/^habit1\.[\w-]{43}$/.test(encoded)) throw new Error('Enter the full Habit recovery key.')
  const key = base64url.decode(encoded.slice(7))
  if (base64url.encode(key) !== encoded.slice(7)) throw new Error('Invalid recovery key.')
  return key
}

export async function protect(key: string, typ: string, data: unknown) {
  const sealed = await new CompactEncrypt(encoder.encode(JSON.stringify(data)))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ })
    .encrypt(keyBytes(key))
  if (sealed.length > maxBackupBytes) throw new Error('Backup exceeds the 32 MiB limit.')
  return sealed
}

export async function unlock<T>(key: string, typ: string, sealed: string): Promise<T> {
  const secret = keyBytes(key)
  if (!sealed || sealed.length > maxBackupBytes) throw new Error('Invalid backup size.')
  try {
    const { plaintext, protectedHeader } = await compactDecrypt(sealed, secret, {
      keyManagementAlgorithms: ['dir'],
      contentEncryptionAlgorithms: ['A256GCM'],
    })
    if (protectedHeader.typ !== typ) throw new Error()
    return JSON.parse(decoder.decode(plaintext))
  } catch {
    throw new Error('Could not unlock this backup. Check the recovery key and backup source.')
  }
}
