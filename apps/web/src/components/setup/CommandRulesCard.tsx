// The commands each Agent may run without asking: kept from an approval with "Always for this
// Agent", until they are removed here or with `bazilion approval rule rm`.

import type { Agent, CommandRule, ListCommandRulesResponse } from '@bazilion/api-types'
import { ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { useHydrated, useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { CardEmpty, CardList, ListRow, Notice, SetupCard } from '../ui/parts'

export function CommandRulesCard() {
  const data = useResource(async (signal) => {
    const { rules } = await api<ListCommandRulesResponse>('/api/command-rules', { signal })
    // The Agents are asked for only to name the rules' owners. With no rules there is nobody to
    // name, and before first run is settled the daemon would refuse the question; refused with
    // rules there (the home lost its only model), they are listed without the names.
    const agents =
      rules.length > 0
        ? await api<Agent[]>('/api/agents?includeArchived=true', { signal }).catch(
            (): Agent[] => [],
          )
        : []
    return { rules, names: new Map(agents.map((agent) => [agent.id, agent.name])) }
  }, [])
  const hydrated = useHydrated()
  const [error, setError] = useState<string | null>(null)
  // The rule on its way out: its button, a click away, is not pressed twice.
  const [removing, setRemoving] = useState<string | null>(null)

  async function remove(rule: CommandRule) {
    setError(null)
    setRemoving(rule.id)
    try {
      await api(`/api/command-rules/${encodeURIComponent(rule.id)}`, { method: 'DELETE' })
      await data.reload()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setRemoving(null)
    }
  }

  const rules = data.data?.rules ?? []
  return (
    <SetupCard
      labelledBy="command-rules"
      icon={<ShieldCheck className="size-5" />}
      title="Commands allowed without asking"
      description="Kept with Always for this Agent when you allowed a dangerous command. Each applies to its Agent's single commands that start with it."
    >
      {(error ?? data.error) && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Notice role="alert" title="That did not work.">
            {error ?? data.error}
          </Notice>
        </div>
      )}
      {data.data && rules.length === 0 ? (
        <CardEmpty icon={<ShieldCheck className="size-5" />} title="None yet">
          When a dangerous command asks you, Always for this Agent lets that Agent run commands that
          start the same way without asking again.
        </CardEmpty>
      ) : (
        <CardList>
          {rules.map((rule) => {
            const agent = data.data?.names.get(rule.agentId) ?? 'An Agent no longer here'
            return (
              <ListRow
                key={rule.id}
                inline
                title={<code className="font-mono text-[0.92em]">{rule.prefix}</code>}
                meta={
                  <>
                    <span>{agent}</span>
                    {hydrated && <span>Kept {new Date(rule.createdAt).toLocaleDateString()}</span>}
                  </>
                }
                actions={
                  <Button
                    variant="danger"
                    aria-label={`Remove ${rule.prefix} for ${agent}`}
                    disabled={removing === rule.id}
                    onClick={() => void remove(rule)}
                  >
                    Remove
                  </Button>
                }
              />
            )
          })}
        </CardList>
      )}
    </SetupCard>
  )
}
