// A turn's frames reach their reader as NDJSON for as long as the turn lasts, and a turn can say
// nothing for a long while: it waits for its owner without a time limit, runs a command that
// prints nothing, or thinks. Whatever passes the stream on (Node's fetch in the web server and
// the CLI, a proxy) ends one that is silent for minutes. So a blank line, which NDJSON readers
// skip, goes out every 20 seconds; each time the credential is checked again, as the live feed
// does (routes/events.ts), and a revoked or expired one ends the reader's stream. The turn itself
// goes on: it is the daemon's, not its reader's.

let keepaliveMs = 20_000

/** Test-only: a blank line, and the credential's check, more often than every 20 seconds. */
export function _setTurnKeepaliveForTest(ms: number): void {
  keepaliveMs = ms
}

const BLANK = new TextEncoder().encode('\n')

/**
 * Keep a turn's stream from going silent while `stillValid` says its reader may read it, and
 * call `revoked` once when it may not. The function returned ends the keeping.
 */
export function keepAwake(
  controller: ReadableStreamDefaultController<Uint8Array>,
  stillValid: () => boolean,
  revoked: () => void,
): () => void {
  const timer = setInterval(() => {
    if (!stillValid()) {
      clearInterval(timer)
      revoked()
      return
    }
    try {
      controller.enqueue(BLANK)
    } catch {
      // The reader left: nothing is kept awake for it.
      clearInterval(timer)
    }
  }, keepaliveMs)
  timer.unref()
  return () => clearInterval(timer)
}
