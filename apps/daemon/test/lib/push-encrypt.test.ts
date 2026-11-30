// The encryption of a push message (RFC 8291) and the sender's signature (RFC 8292).
import { createECDH, createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import { expect, test } from 'vitest'
import {
  encryptPushMessage,
  MAX_PUSH_TEXT_BYTES,
  pushReceiver,
} from '../../src/lib/push/encrypt.ts'
import { vapidAuthorization } from '../../src/lib/push/vapid.ts'
import { makeDevice, openPushBody } from './push-device.ts'

const b64 = (value: string) => Buffer.from(value, 'base64url')

// The worked example of RFC 8291, section 5 and appendix A.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  senderPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  senderPublic:
    'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  receiverPublic:
    'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  receiverPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  header:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
}

test('the worked example of RFC 8291 comes out byte for byte', () => {
  const body = encryptPushMessage(
    Buffer.from(RFC.plaintext),
    pushReceiver({ p256dh: RFC.receiverPublic, auth: RFC.auth }),
    { privateKey: b64(RFC.senderPrivate), salt: b64(RFC.salt) },
  )
  expect(body.toString('base64url')).toBe(
    Buffer.concat([b64(RFC.header), b64(RFC.ciphertext)]).toString('base64url'),
  )
})

test('the receiver of the example reads it', () => {
  const body = Buffer.concat([b64(RFC.header), b64(RFC.ciphertext)])
  const receiver = createECDH('prime256v1')
  receiver.setPrivateKey(b64(RFC.receiverPrivate))
  expect(openPushBody(body, receiver, b64(RFC.auth)).toString()).toBe(RFC.plaintext)
})

test('every message has a key and a salt of its own, and only its device reads it', () => {
  const device = makeDevice()
  const other = makeDevice()
  const text = Buffer.from(
    JSON.stringify({ title: 'Ada asks', body: 'Ship it?', tag: 't', url: '/' }),
  )
  const first = encryptPushMessage(text, pushReceiver(device.keys))
  const second = encryptPushMessage(text, pushReceiver(device.keys))
  expect(first.equals(second)).toBe(false)
  expect(first.subarray(0, 16).equals(second.subarray(0, 16))).toBe(false)
  expect(device.open(first)).toEqual({ title: 'Ada asks', body: 'Ship it?', tag: 't', url: '/' })
  expect(() => other.open(first)).toThrow()
  // Nothing of the text is readable in what the push service carries.
  expect(first.includes(Buffer.from('Ada asks'))).toBe(false)
})

test('keys that are not what a browser gives are refused', () => {
  const device = makeDevice()
  expect(() => pushReceiver({ p256dh: 'AAAA', auth: device.keys.auth })).toThrow(/P-256/)
  expect(() => pushReceiver({ p256dh: device.keys.p256dh, auth: 'AAAA' })).toThrow(/16-byte/)
  // 65 bytes that start as a point does, and are not on the curve.
  const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url')
  expect(() => pushReceiver({ p256dh: offCurve, auth: device.keys.auth })).toThrow(/P-256/)
})

test('a message longer than a push service takes is refused', () => {
  const receiver = pushReceiver(makeDevice().keys)
  expect(encryptPushMessage(Buffer.alloc(MAX_PUSH_TEXT_BYTES), receiver).length).toBe(4096)
  expect(() => encryptPushMessage(Buffer.alloc(MAX_PUSH_TEXT_BYTES + 1), receiver)).toThrow(
    /at most/,
  )
})

test('the signature names the push service, a contact and an end, and verifies', () => {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = createPublicKey(privateKey.export({ format: 'pem', type: 'pkcs8' })).export({
    format: 'jwk',
  })
  const publicKey = Buffer.concat([
    Buffer.from([4]),
    b64(String(jwk.x)),
    b64(String(jwk.y)),
  ]).toString('base64url')
  const now = Date.UTC(2026, 10, 30)
  const header = vapidAuthorization(
    { privateKey, publicKey },
    'https://push.example/send/abc?x=1',
    now,
  )
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)
  expect(match).not.toBeNull()
  const [, head, claims, signature, key] = match as RegExpExecArray
  expect(key).toBe(publicKey)
  expect(JSON.parse(b64(String(head)).toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
  const said = JSON.parse(b64(String(claims)).toString())
  expect(said.aud).toBe('https://push.example')
  expect(said.sub).toMatch(/^https:\/\//)
  // The push service refuses a token that is good for more than a day.
  expect(said.exp).toBeGreaterThan(now / 1000)
  expect(said.exp).toBeLessThanOrEqual(now / 1000 + 24 * 60 * 60)
  expect(
    verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      {
        key: createPublicKey(privateKey.export({ format: 'pem', type: 'pkcs8' })),
        dsaEncoding: 'ieee-p1363',
      },
      b64(String(signature)),
    ),
  ).toBe(true)
})
