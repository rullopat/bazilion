// The providers of `pnpm check:real`: a scratch Bazilion (the built package, as e2e/ starts it)
// whose environment holds the operator's credentials, so that nothing is saved; each provider is
// connected with one model and an Agent on it is asked for one word, as any turn runs.

import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { type Instance, startInstance } from '../../e2e/instance.ts'
import { type Check, daemonEnvironment, readTurn } from './plan.ts'

export const PROMPT = 'Reply with exactly one word: ready'
const ROLE = 'Answers the release check of the providers with one word.'

type Connected =
  | { connected: true }
  | { connected: false; failure: { title: string; detail?: string } }

/** The scratch daemons, one for each set of variables left out, started when first needed. */
export class Daemons {
  private readonly started = new Map<string, Promise<Instance>>()

  constructor(
    private readonly root: string,
    private readonly env: NodeJS.ProcessEnv,
  ) {}

  get(without: readonly string[]): Promise<Instance> {
    const key = [...without].sort().join(',')
    let instance = this.started.get(key)
    if (!instance) {
      const home = join(this.root, `home-${this.started.size + 1}`)
      mkdirSync(home)
      instance = startInstance({
        home,
        web: false,
        inherit: daemonEnvironment(this.env, without),
        env: {
          BAZILION_DAEMON_HOST: '127.0.0.1',
          // Commands could never run on this computer, a turn searches nothing, and no browser
          // starts: an Agent asked for one word costs one model call.
          BAZILION_BASH_SANDBOX: 'docker',
          BAZILION_WEB_SEARCH_ROUTE: 'off',
          BAZILION_X_SEARCH: 'false',
          BAZILION_BROWSER_ENABLED: 'false',
        },
      })
      this.started.set(key, instance)
    }
    return instance
  }

  /** Stop every daemon, those still starting too. */
  async stop(): Promise<void> {
    const all = [...this.started.values()]
    this.started.clear()
    await Promise.all(
      all.map((started) =>
        started.then(
          (instance) => instance.stop(),
          () => {},
        ),
      ),
    )
  }
}

/** Connect the check's provider with its model and ask an Agent on it for one word. */
export async function runProvider(
  check: Check,
  daemons: Daemons,
  signal: AbortSignal,
): Promise<string> {
  const provider = check.provider as string
  const model = check.model as string
  const instance = await daemons.get(check.without ?? [])
  // Its credentials are in the daemon's environment: nothing is saved but the model.
  const connected = await instance.api<Connected>(`/api/config/providers/${provider}/connect`, {
    body: { models: [model], test: false },
  })
  if (!connected.connected) {
    const { title, detail } = connected.failure
    throw new Error(detail ? `${title}: ${detail}` : title)
  }
  const { agent } = await instance.api<{ agent: { id: string } }>('/api/agents', {
    body: {
      profileId: 'default',
      name: `Check ${check.id}`,
      model: `${provider}:${model}`,
      role: ROLE,
    },
  })
  let stream: string
  try {
    stream = await instance.chat(agent.id, PROMPT, { signal })
  } catch (error) {
    await instance.api(`/api/agents/${agent.id}/cancel`, { method: 'POST' }).catch(() => {})
    throw error
  }
  const turn = readTurn(stream)
  if ('error' in turn) throw new Error(turn.error)
  return `${model} replied "${turn.reply}"`
}
