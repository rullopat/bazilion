// A stdio MCP server with many tools, for the performance suite: what a connection to a large
// service (a code host, a workspace suite) offers. It speaks newline-delimited JSON-RPC as MCP's
// stdio transport does; the number of tools is its first argument.

import { createInterface } from 'node:readline'

const count = Number(process.argv[2] ?? 100)
const TOOLS = Array.from({ length: count }, (_, n) => ({
  name: `item_${String(n + 1).padStart(3, '0')}`,
  description: `Read or change item ${n + 1} of the service.`,
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
  // Every third one changes something: it asks first by default.
  annotations: { readOnlyHint: n % 3 !== 0 },
}))

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)

createInterface({ input: process.stdin }).on('line', (line) => {
  let request
  try {
    request = JSON.parse(line)
  } catch {
    return
  }
  const { id, method, params } = request
  if (id === undefined) return // a notification
  switch (method) {
    case 'initialize':
      return send({
        id,
        result: {
          protocolVersion: params?.protocolVersion ?? '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'many-tools', version: '1.0.0' },
        },
      })
    case 'ping':
      return send({ id, result: {} })
    case 'tools/list':
      return send({ id, result: { tools: TOOLS } })
    case 'tools/call':
      return send({ id, result: { content: [{ type: 'text', text: 'Done.' }] } })
    default:
      return send({ id, error: { code: -32601, message: `no method ${method}` } })
  }
})
