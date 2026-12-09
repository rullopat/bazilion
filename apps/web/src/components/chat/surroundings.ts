// What a transcript's messages and steps read from around them, each part from the context that
// changes when it does. The workspace and the Agents' activity change often (a navigation, another
// Agent's state); every message and step that read them would be drawn again each time, and in a
// long conversation that is what makes the page slow.
//
// Links in messages and steps go over the address as it is when clicked (WorkspaceLink's
// `merge`), so they need nothing of it here.

import { createContext, createElement, type ReactNode, useContext, useMemo } from 'react'
import { useAgentState } from '../../lib/activity'
import { useWorkspaceOptional } from '../workspace/context'

export interface Surroundings {
  /** A speech model is ready: replies offer Read aloud (BAZ-096). */
  readAloud: boolean
  /** The conversation is open in a Team's workspace: results and written files link into it. */
  team: boolean
  /** The Agent whose conversation it is: its files open in the viewer (BAZ-129). */
  agentId?: string
}

const SurroundingsContext = createContext<Surroundings>({ readAloud: false, team: false })

/**
 * The open Agent waits on you: its question, or a command to approve. Apart, because it flips at
 * each question and approval, and only the running steps say it.
 */
const WaitingContext = createContext(false)

export function useSurroundings(): Surroundings {
  return useContext(SurroundingsContext)
}

export function useWaitingOnYou(): boolean {
  return useContext(WaitingContext)
}

/** The surroundings of the conversation open in the workspace, for its transcript. */
export function SurroundingsProvider({ children }: { children: ReactNode }) {
  const workspace = useWorkspaceOptional()
  const waiting = useAgentState(workspace?.agent?.agent.id)?.kind === 'needs'
  const readAloud = workspace?.speech.speech ?? false
  const team = Boolean(workspace?.team)
  const agentId = workspace?.agent?.agent.id
  const value = useMemo(
    () => ({ readAloud, team, ...(agentId ? { agentId } : {}) }),
    [readAloud, team, agentId],
  )
  return createElement(
    SurroundingsContext.Provider,
    { value },
    createElement(WaitingContext.Provider, { value: waiting }, children),
  )
}
