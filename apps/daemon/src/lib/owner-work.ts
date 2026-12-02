// What an Agent asked a teammate while working for the owner. The teammate's reply starts a turn
// of the asker in which it says what came back: that turn's end is news for the owner's devices
// (lib/push/notifier.ts), as the end of the owner's own turn was. A message a quiet schedule or
// another Agent's request made it send is not.
//
// Kept in the daemon's memory, one id for each such message until the daemon stops: a reply
// that comes after a restart tells no device.

const KEY = Symbol.for('bazilion.owner-work')

function asked(): Set<string> {
  const holder = globalThis as unknown as Record<symbol, Set<string> | undefined>
  holder[KEY] ??= new Set()
  return holder[KEY]
}

/** A message sent in a turn of a conversation with the owner, or in one that went on with it. */
export function noteAskedForOwner(messageId: string): void {
  asked().add(messageId)
}

/** Whether any of these messages answers one the Agent sent while working for the owner. */
export function repliesToOwnerWork(messages: readonly { replyTo?: string | null }[]): boolean {
  return messages.some((message) => !!message.replyTo && asked().has(message.replyTo))
}

/** Tests: forget them all. */
export function _resetOwnerWorkForTest(): void {
  asked().clear()
}
