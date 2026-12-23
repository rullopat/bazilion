import { basename } from 'node:path'
import type { MessagingHost, SentMessage } from '../worker/ipc-protocol.ts'
import { type DeliveryFiles, handOverAll, whyNot } from './deliver-file.ts'
import type { ToolHandler } from './types.ts'

/** What the sender is told of where its message is, in words it can pass on. */
function sentNote(sent: SentMessage, wake: boolean): string {
  const name = sent.recipientName
  if (sent.quiet)
    return wake
      ? "the message you answered asked for no reply, so yours waits for its sender's next turn"
      : `it waits for ${name}'s next turn, which is given it then`
  switch (sent.recipient) {
    case 'archived':
      return `${name} is archived and reads it once unarchived`
    case 'busy':
      return `${name} is busy and reads it when its turn ends`
    case 'gone':
      return `${name} was deleted, so it is never read`
    case 'free':
      return `${name} reads it now`
  }
}

export function messagingTools(host: MessagingHost, files?: DeliveryFiles): ToolHandler[] {
  // The messages this turn sent asking for no reply: nothing comes back to wait for.
  const noReply = new Set<string>()
  return [
    {
      def: {
        name: 'send_message',
        description:
          'Send a message to another agent: `to` is its id, or its exact name (your teammates are listed in your instructions). Use this ONLY for things the recipient needs to ACT on: delegating a task, asking a peer for information you cannot get yourself, escalating a decision. Do NOT use it for status updates or to announce changes to team-shared resources — USER.md and the team memory backend both propagate to every agent in the team automatically on their next turn, so messages like "I updated USER.md" or "I wrote a new memory note" are pure noise and will trigger an inbox-wake loop on the recipient. A request opens a conversation of its own on the recipient, which sees neither your chat nor your files: say everything it needs, and send the files with `files`. The result says what the recipient is doing; `wait_for_reply` says when that changes.',
        parameters: {
          type: 'object',
          properties: {
            to: { type: 'string', description: 'Recipient Agent id, or its exact name' },
            text: { type: 'string', description: 'Message text' },
            reply_to: {
              type: 'string',
              description: 'Optional: id of the message you are replying to',
            },
            reply: {
              type: 'boolean',
              description:
                'false: the recipient reads it now and is asked not to answer. For what it should have now with nothing to answer: a decision, a handover, something passed on for the user. An answer sent anyway waits for your next turn.',
            },
            wake: {
              type: 'boolean',
              description:
                'false: start no turn for the recipient; it is given the message at its next turn, however that turn starts. Only for something that can wait until then. Whether an answer is wanted is `reply`, not this.',
            },
            files: {
              type: 'array',
              items: { type: 'string' },
              description:
                'Files from your workspace or uploads to send with it, as your file tools name them; the recipient gets copies among its own uploads. Any size.',
            },
          },
          required: ['to', 'text'],
        },
      },
      async invoke(args, context) {
        const to = String(args.to ?? '')
        const text = String(args.text ?? '')
        if (!to) throw new Error('send_message: "to" is required')
        if (!text) throw new Error('send_message: "text" is required')
        const replyTo = typeof args.reply_to === 'string' && args.reply_to ? args.reply_to : null
        const silent = args.reply === false
        const wake = args.wake !== false
        const paths = Array.isArray(args.files) ? args.files.map(String).filter(Boolean) : []
        const payload = JSON.stringify({
          text,
          ...(wake ? {} : { wake: false }),
          ...(silent ? { reply: false } : {}),
        })
        const send = async (copies: Array<{ name: string; file: string }>) =>
          await host.sendMessage({
            to,
            payload,
            replyTo,
            ...(copies.length ? { files: copies } : {}),
          })
        let sent: SentMessage
        if (paths.length === 0) sent = await send([])
        else {
          if (!files) throw new Error('send_message: files cannot be sent from this turn')
          const signal = context?.signal
          const names = paths.map((path) => basename(path))
          sent = await handOverAll(
            files.dir,
            names,
            async (index, copy) => {
              const path = paths[index] as string
              try {
                // A piece at a time, stopped with the turn: a video takes a while.
                await files.copy(path, copy, signal)
              } catch (error) {
                if (signal?.aborted) throw error
                throw new Error(`send_message: ${whyNot(error, path)}`)
              }
            },
            (copies) => send(copies.map((file, index) => ({ name: names[index] as string, file }))),
          )
        }
        if (silent) noReply.add(sent.messageId)
        const notes = [
          sentNote(sent, wake),
          ...(silent ? ['no reply asked'] : []),
          ...(paths.length > 0
            ? [`with ${paths.length === 1 ? 'a file' : `${paths.length} files`}`]
            : []),
        ]
        return `sent message ${sent.messageId}; ${notes.join('; ')}`
      },
    },
    {
      def: {
        name: 'agent_card',
        description:
          'What another Agent does, before you ask it for something: its name and look (IDENTITY.md) and its ROLE.md, which it keeps itself. Of an Agent of another Team you get its role alone. Only for Agents you can message.',
        parameters: {
          type: 'object',
          properties: {
            agent: { type: 'string', description: 'The Agent id, or its exact name' },
          },
          required: ['agent'],
        },
      },
      async invoke(args) {
        const agent = String(args.agent ?? '').trim()
        if (!agent) throw new Error('agent_card: "agent" is required')
        return await host.agentCard({ agent })
      },
    },
    {
      def: {
        name: 'read_inbox',
        description:
          'Read the messages other Agents sent you that you have not read yet; they are yours to work on in this turn, and no turn of their own starts for them.',
        parameters: {
          type: 'object',
          properties: {
            include_read: {
              type: 'boolean',
              description: 'Also include already-read messages (default false)',
            },
          },
        },
      },
      async invoke(args) {
        return await host.readInbox({ includeRead: args.include_read === true })
      },
    },
    {
      def: {
        name: 'wait_for_reply',
        description:
          'Wait until something changes for messages you sent: the recipient starts on one, answers it, ends its turn without an answer, or its turn fails. Returns at once with an answer that came already, or when nothing can change by itself (the recipient archived). Call it again to wait for the next change. It ends with your turn.',
        parameters: {
          type: 'object',
          properties: {
            message_id: {
              type: 'string',
              description: 'id of the message you sent',
            },
            message_ids: {
              type: 'array',
              items: { type: 'string' },
              description: 'ids of several messages you sent: it returns at the first change',
            },
            timeout_ms: {
              type: 'number',
              description: 'Optional: stop waiting after this many milliseconds',
            },
          },
        },
      },
      async invoke(args) {
        const ids = [
          ...(typeof args.message_id === 'string' && args.message_id ? [args.message_id] : []),
          ...(Array.isArray(args.message_ids) ? args.message_ids.map(String).filter(Boolean) : []),
        ]
        if (ids.length === 0)
          throw new Error('wait_for_reply: "message_id" or "message_ids" is required')
        const unanswered = ids.filter((id) => noReply.has(id))
        if (unanswered.length > 0)
          throw new Error(
            `wait_for_reply: ${unanswered.join(', ')} asked for no reply (reply: false), so none will come`,
          )
        const timeoutMs =
          typeof args.timeout_ms === 'number' && args.timeout_ms > 0 ? args.timeout_ms : undefined
        return await host.waitForReply({
          ids: [...new Set(ids)],
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        })
      },
    },
    {
      def: {
        name: 'withdraw_message',
        description:
          'Withdraw a message you sent that is no longer needed: one not read yet is never delivered, and the turn the recipient started for it stops. An answered or ended one stays as it is.',
        parameters: {
          type: 'object',
          properties: {
            message_id: { type: 'string', description: 'id of the message you sent' },
          },
          required: ['message_id'],
        },
      },
      async invoke(args) {
        const id = String(args.message_id ?? '').trim()
        if (!id) throw new Error('withdraw_message: "message_id" is required')
        return await host.withdrawMessage({ id })
      },
    },
  ]
}
