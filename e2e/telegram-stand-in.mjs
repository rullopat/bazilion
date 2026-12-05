// Telegram's Bot API, answered in the process that loads this (`node --import`): a test instance
// can have a bot configured without anything reaching Telegram. What the daemon sends
// api.telegram.org (the bot through `https.request`, the pre-flight check and file downloads
// through the global fetch) goes to a small server here instead, which answers each method as
// Telegram would for a forum group the bot administers, and lets the bot's long poll wait with no
// update.

import http from 'node:http'
import https from 'node:https'

const HOST = 'api.telegram.org'
const BOT = {
  id: 7_000_000_001,
  is_bot: true,
  first_name: 'Stand-in bot',
  username: 'stand_in_bot',
}
let messages = 1
let topics = 1

/** What a method answers; `params` is what the bot sent, as JSON. */
function answer(method, params) {
  const chat = { id: Number(params.chat_id ?? -1001234567890), type: 'supergroup', title: 'Team' }
  switch (method) {
    case 'getMe':
      return { ...BOT, can_join_groups: true, can_read_all_group_messages: false }
    case 'getUpdates':
      return []
    case 'getChat':
      return { ...chat, is_forum: true }
    case 'getChatMember':
      return {
        status: 'administrator',
        user: BOT,
        can_manage_topics: true,
        can_delete_messages: true,
        can_pin_messages: true,
        can_post_messages: true,
        can_edit_messages: true,
      }
    case 'createForumTopic':
      return { message_thread_id: topics++, name: params.name ?? 'Topic', icon_color: 7322096 }
    case 'sendMessage':
    case 'editMessageText':
    case 'sendPhoto':
    case 'sendDocument':
      return { message_id: messages++, date: Math.floor(Date.now() / 1000), chat, text: '' }
    default:
      return true
  }
}

const server = http.createServer((request, response) => {
  let raw = ''
  request.on('data', (chunk) => {
    raw += chunk
  })
  request.on('end', () => {
    const method = request.url?.split('/').pop()?.split('?')[0] ?? ''
    let params = {}
    try {
      params = raw ? JSON.parse(raw) : {}
    } catch {
      // A form upload: the method answers the same.
    }
    const reply = () => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ ok: true, result: answer(method, params) }))
    }
    // A long poll waits a little, as Telegram's does when nothing comes, then asks again.
    if (method === 'getUpdates') setTimeout(reply, 1_000).unref()
    else reply()
  })
})
server.unref()
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

const request = https.request
https.request = function (...args) {
  const [first, second] = args
  const options = typeof first === 'string' || first instanceof URL ? second : first
  const hostname =
    typeof first === 'string' || first instanceof URL ? new URL(first).hostname : options?.hostname
  if (hostname !== HOST && options?.host !== HOST) return request.apply(this, args)
  const url = typeof first === 'string' || first instanceof URL ? new URL(first) : null
  const callback = args.find((arg) => typeof arg === 'function')
  return http.request(
    {
      ...(typeof options === 'object' && !(options instanceof URL) ? options : {}),
      protocol: 'http:',
      hostname: '127.0.0.1',
      host: '127.0.0.1',
      port,
      path: url ? `${url.pathname}${url.search}` : options.path,
      agent: undefined,
    },
    callback,
  )
}

// The pre-flight check and file downloads ask with the global fetch: the same server answers.
const fetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
  if (url.hostname !== HOST) return fetch(input, init)
  url.protocol = 'http:'
  url.hostname = '127.0.0.1'
  url.port = String(port)
  return input instanceof Request ? fetch(new Request(url, input), init) : fetch(url, init)
}
