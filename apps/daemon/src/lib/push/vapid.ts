// Who a push message comes from (VAPID, RFC 8292). A browser subscribes with this Bazilion's
// public key; its push service then takes a message for that subscription only with a token
// signed by the private one. The pair is made once and kept with the secrets: a database that
// travels alone cannot send to the owner's devices.

import {
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  sign,
} from 'node:crypto'
import { type BazilionDb, openSecrets } from '../../core/index.ts'

/** Among Bazilion's own credentials: never handed to Agent tools (runtime/shell/security.ts). */
export const VAPID_SECRET_KEY = 'WEB_PUSH_VAPID_KEY'
/**
 * Whom a push service may write to about this sender, as the RFC asks for. The project's page:
 * nothing of the owner or of this installation is told.
 */
const CONTACT = 'https://bazilion.com'
/** How long one token is good for; the RFC allows a day at most. */
const TOKEN_SECONDS = 12 * 60 * 60

export interface VapidKeys {
  privateKey: KeyObject
  /** The uncompressed point, base64url: what a browser subscribes with. */
  publicKey: string
}

function publicKeyOf(privateKey: KeyObject): string {
  const jwk = createPublicKey(privateKey.export({ format: 'pem', type: 'pkcs8' })).export({
    format: 'jwk',
  })
  if (!jwk.x || !jwk.y) throw new Error('not an EC key')
  return Buffer.concat([
    Buffer.from([4]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]).toString('base64url')
}

/** The pair of this home, made the first time it is asked for. */
export function vapidKeys(db: BazilionDb, authToken: string): VapidKeys {
  const secrets = openSecrets(db, authToken)
  const stored = secrets.get(VAPID_SECRET_KEY)
  if (stored) {
    try {
      const privateKey = createPrivateKey({ key: JSON.parse(stored), format: 'jwk' })
      return { privateKey, publicKey: publicKeyOf(privateKey) }
    } catch {
      // Not a key (a damaged row): a new pair, and the browsers subscribe again with it.
    }
  }
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  secrets.set(VAPID_SECRET_KEY, JSON.stringify(privateKey.export({ format: 'jwk' })))
  return { privateKey, publicKey: publicKeyOf(privateKey) }
}

const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url')

/** The `Authorization` header for a message to `endpoint`. */
export function vapidAuthorization(keys: VapidKeys, endpoint: string, now = Date.now()): string {
  const unsigned = `${segment({ typ: 'JWT', alg: 'ES256' })}.${segment({
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + TOKEN_SECONDS,
    sub: CONTACT,
  })}`
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: keys.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
  return `vapid t=${unsigned}.${signature}, k=${keys.publicKey}`
}
