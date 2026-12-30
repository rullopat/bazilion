// A stand-in worker for the daemon side of a turn's process (spawn.ts): what it does is named by
// the turn's message.

/** One more character than the daemon buffers for a single stdout line. */
const OVERSIZED_FRAME_CHARS = 40 * 1024 * 1024 + 1

async function readMessage(): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer)
  return (JSON.parse(Buffer.concat(chunks).toString('utf8')) as { message: string }).message
}

const hang = () => new Promise<void>(() => setInterval(() => undefined, 1_000))

async function main(): Promise<void> {
  const message = await readMessage()
  if (message === 'fail-with-words') {
    await new Promise<void>((resolve, reject) => {
      process.stderr.write('the stand-in could not start\n', (error) =>
        error ? reject(error) : resolve(),
      )
    })
    process.exitCode = 1
    return
  }
  if (message === 'oversized-frame') {
    process.stdout.write('x'.repeat(OVERSIZED_FRAME_CHARS))
    await hang()
  }
  process.stdout.write(`${JSON.stringify({ kind: 'done', messages: [] })}\n`)
  if (message === 'hang-after-frame') await hang()
}

main()
  .catch((error) => {
    process.stdout.write(
      `${JSON.stringify({ kind: 'fatal', error: error instanceof Error ? error.message : String(error) })}\n`,
    )
    process.exitCode = 1
  })
  .finally(() => {
    try {
      process.disconnect?.()
    } catch {}
  })
