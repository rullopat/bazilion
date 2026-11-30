// A push message, encrypted for one browser as RFC 8291 says (the `aes128gcm` content coding of
// RFC 8188, in one record). Only that browser can read it: the push service that carries it sees
// its size and when it was sent, not what it says.

import { createCipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'

/** The record size the header announces; a message is one record, shorter than this. */
const RECORD_SIZE = 4096
/** What the coding adds to the text: the header with the sender's key, a delimiter, the tag. */
const HEADER_BYTES = 16 + 4 + 1 + 65
const OVERHEAD_BYTES = HEADER_BYTES + 1 + 16
/**
 * The longest text one message carries. Push services take 4096 bytes of body (RFC 8030 asks
 * them for no less), so this is theirs to set, not Bazilion's.
 */
export const MAX_PUSH_TEXT_BYTES = RECORD_SIZE - OVERHEAD_BYTES

export interface PushReceiver {
  /** The browser's public key: an uncompressed P-256 point, 65 bytes. */
  p256dh: Buffer
  /** Its authentication secret, 16 bytes. */
  auth: Buffer
}

/** A subscription's keys as bytes; throws when they are not what a browser gives. */
export function pushReceiver(keys: { p256dh: string; auth: string }): PushReceiver {
  const p256dh = Buffer.from(keys.p256dh, 'base64url')
  const auth = Buffer.from(keys.auth, 'base64url')
  if (p256dh.length !== 65 || p256dh[0] !== 4) throw new Error('p256dh is not a P-256 public key')
  if (auth.length !== 16) throw new Error('auth is not a 16-byte secret')
  // A point that is not on the curve is refused here, not at the first notification.
  const probe = createECDH('prime256v1')
  probe.generateKeys()
  try {
    probe.computeSecret(p256dh)
  } catch {
    throw new Error('p256dh is not a P-256 public key')
  }
  return { p256dh, auth }
}

/**
 * The body to POST to the push service. `fixed` is for the RFC's worked example alone: every
 * real message has a key pair and a salt of its own.
 */
export function encryptPushMessage(
  text: Buffer,
  receiver: PushReceiver,
  fixed?: { privateKey: Buffer; salt: Buffer },
): Buffer {
  if (text.length > MAX_PUSH_TEXT_BYTES)
    throw new Error(`a push message carries at most ${MAX_PUSH_TEXT_BYTES} bytes`)
  const sender = createECDH('prime256v1')
  if (fixed) sender.setPrivateKey(fixed.privateKey)
  else sender.generateKeys()
  const senderKey = sender.getPublicKey()
  const salt = fixed?.salt ?? randomBytes(16)
  // Both sides know the shared secret and the browser's authentication secret; the push service
  // knows neither.
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), receiver.p256dh, senderKey])
  const ikm = Buffer.from(
    hkdfSync('sha256', sender.computeSecret(receiver.p256dh), receiver.auth, keyInfo, 32),
  )
  const key = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16))
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12))
  const cipher = createCipheriv('aes-128-gcm', key, nonce)
  // 0x02 ends the last (here the only) record.
  const sealed = Buffer.concat([
    cipher.update(text),
    cipher.update(Buffer.from([2])),
    cipher.final(),
  ])
  const header = Buffer.alloc(HEADER_BYTES - senderKey.length)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header.writeUInt8(senderKey.length, 20)
  return Buffer.concat([header, senderKey, sealed, cipher.getAuthTag()])
}
