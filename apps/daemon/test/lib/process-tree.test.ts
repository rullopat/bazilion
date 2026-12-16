// A child that is asked to stop (`askToStop`, by the dashboard, `bazilion serve` or the daemon for
// a turn's worker) stops, and its parent hears that it has closed: on Windows the request is a
// message over the IPC channel, and a channel its parent closed would leave 'close' unsaid.
import { spawn } from 'node:child_process'
import { expect, test } from 'vitest'
import { askToStop } from '../../src/lib/process-tree.ts'

const tree = new URL('../../src/lib/process-tree.ts', import.meta.url).href

const child = `
import { onAskedToStop } from ${JSON.stringify(tree)}
const stop = () => {
  process.stdout.write('stopping\\n')
  process.exit(0)
}
onAskedToStop(stop)
process.on('SIGTERM', stop)
setInterval(() => {}, 60_000)
process.stdout.write('ready\\n')
`

test('a child asked to stop ends, and its parent hears it close', async () => {
  const proc = spawn(
    process.execPath,
    ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', child],
    { stdio: ['ignore', 'pipe', 'inherit', 'ipc'] },
  )
  let output = ''
  const ready = new Promise<void>((resolve) => {
    proc.stdout?.on('data', (chunk: Buffer) => {
      output += String(chunk)
      if (output.includes('ready')) resolve()
    })
  })
  const closed = new Promise<number | null>((resolve) => proc.once('close', resolve))
  try {
    await ready
    askToStop(proc)
    expect(await closed).toBe(0)
    expect(output).toContain('stopping')
  } finally {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
  }
})
