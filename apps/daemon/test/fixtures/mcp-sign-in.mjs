// A stdio MCP server that signs in to a service, one way per first argument: `code` (login and
// verify-login), `email` (start_google_auth) or `link` (it connects once its printed link is
// followed); `slow` has a tool that never answers. The second argument is a file that exists once the owner has signed in.
import { existsSync } from 'node:fs'
import { createInterface } from 'node:readline'

const [, , way, signedIn] = process.argv
const isIn = () => existsSync(signedIn)
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`)
const tool = (name) => ({ name, inputSchema: { type: 'object', properties: {} } })
const TOOLS = {
  code: [tool('login'), tool('verify-login'), tool('list-mail'), tool(`list-${'x'.repeat(40)}`)],
  email: [tool('start_google_auth'), tool('list_events')],
  link: [tool('list_designs')],
  slow: [tool('wait')],
}
// `login` waits inside this process, so a new one has no sign-in under way.
let waiting = false

function call(name, args) {
  if (name === 'verify-login')
    return isIn()
      ? {
          success: true,
          message: 'Login successful',
          userData: { userPrincipalName: 'you@example.com' },
        }
      : { success: false, message: waiting ? 'Waiting for the code' : 'No valid token found' }
  if (name === 'login') {
    if (isIn() && !args.force) return { status: 'Already logged in' }
    waiting = true
    return {
      error: 'device_code_required',
      message:
        'To sign in, use a web browser to open the page https://login.example.com/device and enter the code K7PQ4RTM to authenticate.',
    }
  }
  if (name === 'start_google_auth')
    return `**ACTION REQUIRED: Google Authentication Needed for ${args.user_google_email}**\n\n   Authorization URL: https://accounts.example.com/auth?login=${args.user_google_email}`
  if (!isIn()) throw new Error('**ACTION REQUIRED: Google Authentication Needed for you**')
  return 'done'
}

async function answer({ method, params }) {
  if (params?.name === 'wait') await new Promise(() => {})
  if (method === 'initialize') {
    if (way === 'link' && !isIn()) {
      process.stderr.write(
        '\nPlease authorize this client by visiting:\nhttps://designs.example.com/authorize?client=1\n\n',
      )
      while (!isIn()) await new Promise((resolve) => setTimeout(resolve, 20))
    }
    return {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'sign-in-fixture', version: '1' },
    }
  }
  if (method === 'tools/list') return { tools: TOOLS[way] }
  if (method === 'tools/call') {
    try {
      const said = call(params.name, params.arguments ?? {})
      const text = typeof said === 'string' ? said : JSON.stringify(said)
      return { content: [{ type: 'text', text }] }
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: error.message }] }
    }
  }
  return {}
}

const lines = createInterface({ input: process.stdin })
lines.on('line', async (line) => {
  const message = JSON.parse(line)
  if (message.id === undefined) return
  send({ jsonrpc: '2.0', id: message.id, result: await answer(message) })
})
lines.on('close', () => process.exit(0))
