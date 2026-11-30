// A stand-in for a browser that subscribed to notifications: its keys, and the reading side of
// RFC 8291, written apart from the daemon's sending side so that each checks the other.
import { createDecipheriv, createECDH, type ECDH, hkdfSync, randomBytes } from 'node:crypto'
import type { PushMessage } from '@bazilion/api-types'

export interface TestDevice {
  endpoint: string
  keys: { p256dh: string; auth: string }
  /** What a body the push service was handed says, as the browser would read it. */
  open(body: Uint8Array): PushMessage
}

export function openPushBody(body: Uint8Array, ecdh: ECDH, auth: Buffer): Buffer {
  const bytes = Buffer.from(body)
  const salt = bytes.subarray(0, 16)
  const keyLength = bytes.readUInt8(20)
  const senderKey = bytes.subarray(21, 21 + keyLength)
  const sealed = bytes.subarray(21 + keyLength)
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), senderKey])
  const ikm = Buffer.from(hkdfSync('sha256', ecdh.computeSecret(senderKey), auth, info, 32))
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
  const decipher = createDecipheriv('aes-128-gcm', key, nonce)
  decipher.setAuthTag(sealed.subarray(sealed.length - 16))
  const plain = Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - 16)),
    decipher.final(),
  ])
  // The last record ends with 0x02, then padding.
  const end = plain.lastIndexOf(2)
  if (end < 0) throw new Error('the record has no delimiter')
  return plain.subarray(0, end)
}

export function makeDevice(endpoint = `https://push.example/${randomBytes(8).toString('hex')}`) {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16)
  const device: TestDevice = {
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
    open: (body) => JSON.parse(openPushBody(body, ecdh, auth).toString('utf8')) as PushMessage,
  }
  return device
}

export interface Pushed {
  url: string
  headers: Headers
  body: Uint8Array
}

/**
 * A push service that takes what it is sent. `answer` says what it answers for an address
 * (201 unless told otherwise).
 */
export function standInPushService(answer: (url: string) => number | Error = () => 201) {
  const pushed: Pushed[] = []
  const fetchImpl = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    const said = answer(url)
    if (said instanceof Error) throw said
    pushed.push({
      url,
      headers: new Headers(init?.headers),
      body: new Uint8Array(init?.body as ArrayBuffer),
    })
    return new Response(said === 201 ? null : 'no', { status: said })
  }
  return { pushed, fetchImpl }
}
