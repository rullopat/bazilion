import type { CommandApproval } from '@bazilion/api-types'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'
import { CommandApprovalCard } from '../src/components/chat/CommandApprovalCard.tsx'
import {
  interactiveChatRequest,
  type RenderEntry,
  shellApprovalsUrl,
  showPendingApprovals,
  upsertCommandApprovalEntry,
} from '../src/components/chat/entries.ts'

const pendingApproval: CommandApproval = {
  id: 'approval-1',
  turnId: 'turn-1',
  toolCallId: 'tool-1',
  agentId: 'agent-1',
  teamId: 'team-1',
  command: '<img src=x onerror=alert(1)> && rm -rf /',
  risks: [
    {
      code: 'broad-destructive-operation',
      message: 'Recursively changes or deletes a broad filesystem target.',
      span: { start: 35, end: 43 },
    },
  ],
  status: 'pending',
  createdAt: Date.UTC(2026, 7, 2, 11, 58),
}

describe('inline shell command approval', () => {
  test('declares the browser chat turn as interactive', () => {
    expect(interactiveChatRequest('run it', [])).toEqual({
      message: 'run it',
      attachments: [],
      bashApprovalMode: 'interactive',
      questionMode: 'web',
    })
    expect(shellApprovalsUrl('agent/one')).toBe('/api/shell-approvals?agentId=agent%2Fone')
  })

  test('says which messages the page holds, also when it cannot say when the last was written', () => {
    // With a time, the turn's last frame brings only what follows them.
    expect(interactiveChatRequest('go', [], { count: 3, at: 1_700 }).known).toEqual({
      count: 3,
      at: 1_700,
    })
    // Without one (a message saved without a time) the page still holds a part: saying nothing
    // would have the daemon send the conversation whole.
    expect(interactiveChatRequest('go', [], { count: 3, at: undefined }).known).toEqual({
      count: 3,
      at: null,
    })
    // A page that holds nothing names nothing.
    expect(interactiveChatRequest('go', [], { count: 0, at: undefined }).known).toBeUndefined()
  })

  test('upserts terminal state without moving or duplicating the pending card', () => {
    const initial: RenderEntry[] = [{ type: 'assistant', content: 'before' }]
    const withPending = upsertCommandApprovalEntry(initial, pendingApproval)
    const allowed = upsertCommandApprovalEntry(withPending, {
      ...pendingApproval,
      status: 'allowed',
    })

    expect(allowed).toHaveLength(2)
    expect(allowed[0]).toEqual(initial[0])
    expect(allowed[1]).toMatchObject({
      type: 'command_approval',
      approval: { id: 'approval-1', status: 'allowed' },
    })
  })

  test('a turn this tab does not stream shows its approvals as they come, and loses them once answered elsewhere', () => {
    const before: RenderEntry[] = [{ type: 'assistant', content: 'before' }]
    // A queued follow-up asks: its card comes.
    const asked = showPendingApprovals(before, [pendingApproval], true)
    expect(asked).toEqual([...before, { type: 'command_approval', approval: pendingApproval }])
    // The same list again changes nothing, and gives back the same entries.
    expect(showPendingApprovals(asked, [pendingApproval], true)).toBe(asked)
    // Answered on Telegram or run out: the daemon no longer holds it, and its card goes.
    expect(showPendingApprovals(asked, [], true)).toEqual(before)
    // A card answered here keeps its outcome, whatever the list says.
    const allowedHere = upsertCommandApprovalEntry(asked, { ...pendingApproval, status: 'allowed' })
    expect(showPendingApprovals(allowedHere, [], true)).toBe(allowedHere)
    expect(showPendingApprovals(allowedHere, [pendingApproval], true)).toBe(allowedHere)
    // The turn this tab streams says itself how its approvals end: its card stays.
    expect(showPendingApprovals(asked, [], false)).toBe(asked)
  })

  test('renders command and risks as escaped text with explicit one-shot controls', () => {
    const html = renderToStaticMarkup(
      createElement(CommandApprovalCard, {
        approval: pendingApproval,
        onDecision: vi.fn(),
      }),
    )

    expect(html).toContain('Shell command approval')
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(html).not.toContain('<img')
    expect(html).toContain('Recursively changes or deletes a broad filesystem target.')
    expect(html).toContain('broad-destructive-operation')
    // It names no time at which it would stop waiting: there is none.
    expect(html).toContain('It waits for your answer as long as it takes.')
    expect(html).not.toContain('expires')
    expect(html).toContain('Deny blocks only this command; Stop ends the whole turn.')
    expect(html).toContain('>Deny</button>')
    expect(html).toContain('>Allow once</button>')
  })

  test('an MCP tool offers Always, and its outcome says the tool asks no more', () => {
    const toolApproval: CommandApproval = {
      ...pendingApproval,
      command: 'send_mail {"to":"team@example.test"}',
      tool: 'mail · send_mail',
      mcpTool: { serverId: 'server-1', name: 'send_mail' },
    }
    const pending = renderToStaticMarkup(
      createElement(CommandApprovalCard, { approval: toolApproval, onDecision: vi.fn() }),
    )
    expect(pending).toContain('>Always allow this tool</button>')
    expect(pending).not.toContain('Always for this Agent')
    expect(pending).toContain('stops this tool asking first, for every Agent')

    const decided = renderToStaticMarkup(
      createElement(CommandApprovalCard, {
        approval: { ...toolApproval, status: 'allowed', always: true },
        onDecision: vi.fn(),
      }),
    )
    expect(decided).toContain('Allowed — and this tool no longer asks first, for every Agent.')
    expect(decided).not.toContain('>Always allow this tool</button>')
  })

  // An approval no longer expires; a conversation from before 0.104.0 can still hold one that did.
  test('renders terminal outcome without actionable controls', () => {
    const html = renderToStaticMarkup(
      createElement(CommandApprovalCard, {
        approval: { ...pendingApproval, status: 'expired' },
        onDecision: vi.fn(),
      }),
    )

    expect(html).toContain('Expired — the command was not run.')
    expect(html).not.toContain('>Deny</button>')
    expect(html).not.toContain('>Allow once</button>')
  })
})
