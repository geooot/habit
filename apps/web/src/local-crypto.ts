// This key belongs to one browser installation. It never doubles as a
// sync credential, a recovery key or an account encryption key.
export type Sealed = {
  format: 1
  iv: Uint8Array<ArrayBuffer>
  ciphertext: ArrayBuffer
}

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

export function createStorageKey() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
}

function params(iv: Sealed['iv'], location: string): AesGcmParams {
  return { name: 'AES-GCM', iv, additionalData: encoder.encode('habit-local-v1/' + location), tagLength: 128 }
}

export async function seal(key: CryptoKey, location: string, value: unknown): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const plaintext = encoder.encode(JSON.stringify(value))
  const ciphertext = await crypto.subtle.encrypt(params(iv, location), key, plaintext)
  return { format: 1, iv, ciphertext }
}

export async function unseal<T>(key: CryptoKey, location: string, record: Sealed): Promise<T> {
  if (record.format !== 1) throw new Error('Unsupported local encryption format')
  const bytes = await crypto.subtle.decrypt(params(record.iv, location), key, record.ciphertext)
  return JSON.parse(decoder.decode(bytes))
}
