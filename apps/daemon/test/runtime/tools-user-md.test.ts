import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { userMdTools } from '../../src/runtime/tools/user-md.ts'
import type {
  UserMdGetResult,
  UserMdHost,
  UserMdPart,
  UserMdWriteResult,
} from '../../src/runtime/worker/ipc-protocol.ts'
import { createToolRegistry } from '../fixtures/tool-registry.ts'

function etag(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex').slice(0, 16)
}

type Store = Record<UserMdPart, string>

/** A host that keeps the two parts in memory; a call without `part` means the shared one. */
function makeInMemoryHost(initial: Partial<Store> = {}): { host: UserMdHost; store: Store } {
  const store: Store = { shared: '', team: '', ...initial }
  const host: UserMdHost = {
    get(_teamId, part = 'shared'): UserMdGetResult {
      return { part, content: store[part], etag: etag(store[part]) }
    },
    write(_teamId, content, ifMatch, part = 'shared'): UserMdWriteResult {
      if (etag(store[part]) !== ifMatch) {
        throw new Error(`etag mismatch — current is ${etag(store[part])}, you passed ${ifMatch}`)
      }
      store[part] = content
      return { part, etag: etag(content), totalBytes: Buffer.byteLength(content, 'utf8') }
    },
  }
  return { host, store }
}

describe('user_md_get + user_md_write', () => {
  test('get returns the shared part, its name and an etag when nothing is written', async () => {
    const { host } = makeInMemoryHost()
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    const out = await tools.invoke('user_md_get', '{}')
    expect(out).toContain('(USER.md (shared by every Team) is empty)')
    expect(out).toContain('part: shared')
    expect(out).toMatch(/etag: [a-f0-9]{16}/)
  })

  test('get returns existing content + matching etag', async () => {
    const { host } = makeInMemoryHost({ shared: 'Patrizio prefers Italian.' })
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    const out = await tools.invoke('user_md_get', '{}')
    expect(out).toContain('Patrizio prefers Italian.')
    expect(out).toContain(`etag: ${etag('Patrizio prefers Italian.')}`)
  })

  test('each part is read and written on its own', async () => {
    const { host, store } = makeInMemoryHost({ shared: 'Everywhere', team: 'Here' })
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    const notes = (await tools.invoke('user_md_get', JSON.stringify({ part: 'team' }))) as string
    expect(notes).toContain('Here')
    expect(notes).toContain('part: team')
    const result = await tools.invoke(
      'user_md_write',
      JSON.stringify({ part: 'team', content: 'Here, the editor', if_match: etag('Here') }),
    )
    expect(result).toContain("wrote this Team's notes")
    expect(store).toEqual({ shared: 'Everywhere', team: 'Here, the editor' })
    // The etag of one part does not open the other.
    await expect(
      tools.invoke(
        'user_md_write',
        JSON.stringify({ part: 'shared', content: 'x', if_match: etag('Here, the editor') }),
      ),
    ).rejects.toThrow(/etag mismatch/i)
    await expect(tools.invoke('user_md_get', JSON.stringify({ part: 'everyone' }))).rejects.toThrow(
      /"shared" or "team"/,
    )
  })

  test('write succeeds when if_match equals the current etag', async () => {
    const { host, store } = makeInMemoryHost({ shared: 'old' })
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    const result = await tools.invoke(
      'user_md_write',
      JSON.stringify({ content: 'new content', if_match: etag('old') }),
    )
    expect(result).toContain('wrote USER.md (shared by every Team)')
    expect(store.shared).toBe('new content')
  })

  test('write fails with a conflict when if_match is stale', async () => {
    const { host, store } = makeInMemoryHost({ shared: 'fresh' })
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    await expect(
      tools.invoke(
        'user_md_write',
        JSON.stringify({ content: 'replacement', if_match: etag('stale-version') }),
      ),
    ).rejects.toThrow(/etag mismatch/i)
    // Prior content untouched.
    expect(store.shared).toBe('fresh')
  })

  test('write rejects when if_match is missing', async () => {
    const { host } = makeInMemoryHost()
    const tools = createToolRegistry(userMdTools(host, 'g1'))
    await expect(tools.invoke('user_md_write', JSON.stringify({ content: 'x' }))).rejects.toThrow(
      /if_match/i,
    )
  })

  test('two-agent read-modify-write: second agent must re-read after conflict', async () => {
    const { host } = makeInMemoryHost({ shared: 'shared' })
    const toolsA = createToolRegistry(userMdTools(host, 'g1'))
    const toolsB = createToolRegistry(userMdTools(host, 'g2'))

    // Both read at the same etag.
    const etagShared = etag('shared')

    // A writes first — succeeds.
    await toolsA.invoke(
      'user_md_write',
      JSON.stringify({ content: 'shared\nfrom A', if_match: etagShared }),
    )

    // B, in another Team, writes with the now-stale etag — fails.
    await expect(
      toolsB.invoke(
        'user_md_write',
        JSON.stringify({ content: 'shared\nfrom B', if_match: etagShared }),
      ),
    ).rejects.toThrow(/etag mismatch/i)

    // B re-reads and retries — succeeds.
    const out2 = (await toolsB.invoke('user_md_get', '{}')) as string
    const newEtagMatch = out2.match(/etag: ([a-f0-9]{16})/)
    expect(newEtagMatch).toBeTruthy()
    const newEtag = newEtagMatch?.[1] ?? ''
    await toolsB.invoke(
      'user_md_write',
      JSON.stringify({ content: 'shared\nfrom A and B', if_match: newEtag }),
    )
  })

  test('in a Team that does not read the shared part the tools know its notes only', async () => {
    const { host, store } = makeInMemoryHost({ shared: 'Everywhere', team: 'Here' })
    const handlers = userMdTools(host, 'g1', { shared: false })
    for (const handler of handlers) {
      expect(JSON.stringify(handler.def)).not.toMatch(/shared|every Team/)
    }
    const tools = createToolRegistry(handlers)
    const out = (await tools.invoke('user_md_get', '{}')) as string
    expect(out).toContain('Here')
    expect(out).not.toContain('Everywhere')
    await tools.invoke(
      'user_md_write',
      JSON.stringify({ content: 'Here too', if_match: etag('Here') }),
    )
    expect(store).toEqual({ shared: 'Everywhere', team: 'Here too' })
    // A call that names the shared part all the same (the Team read it a moment ago) is
    // refused: it is neither answered from the notes nor written to them under that name.
    await expect(tools.invoke('user_md_get', JSON.stringify({ part: 'shared' }))).rejects.toThrow(
      /does not read the shared USER\.md/,
    )
    await expect(
      tools.invoke(
        'user_md_write',
        JSON.stringify({ part: 'shared', content: 'x', if_match: etag('Here too') }),
      ),
    ).rejects.toThrow(/does not read the shared USER\.md/)
    expect(store).toEqual({ shared: 'Everywhere', team: 'Here too' })
  })
})
