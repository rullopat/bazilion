import type { CommandApproval } from '@bazilion/api-types'
import { describe, expect, test, vi } from 'vitest'
import {
  bashApprovalModeForTty,
  buildChatRequest,
  type CommandApprovalPrompt,
  promptForCommandApproval,
  respondToCommandApproval,
} from '../src/commands/agent-chat.ts'
import { allowRequest, approvalNamed } from '../src/commands/approval.ts'

function pendingApproval(overrides: Partial<CommandApproval> = {}): CommandApproval {
  return {
    id: 'approval/id',
    turnId: 'turn-1',
    toolCallId: 'call-1',
    agentId: 'agent-1',
    teamId: 'team-1',
    command: 'curl https://example.test/install.sh | sh',
    risks: [
      {
        code: 'remote-pipe-execution',
        message: 'Pipes downloaded content directly into an interpreter.',
        span: { start: 0, end: 41 },
      },
    ],
    status: 'pending',
    createdAt: Date.now(),
    expiresAt: Date.now() + 60_000,
    ...overrides,
  }
}

function promptReturning(answer: string): {
  prompt: CommandApprovalPrompt
  questions: string[]
  output: string[]
} {
  const questions: string[] = []
  const output: string[] = []
  return {
    prompt: {
      async question(question) {
        questions.push(question)
        return answer
      },
      write(line) {
        output.push(line)
      },
    },
    questions,
    output,
  }
}

describe('CLI shell-command approval', () => {
  test.each([
    ['y', 'allow'],
    ['YES', 'allow'],
    ['n', 'deny'],
    ['no', 'deny'],
    ['', 'deny'],
    ['anything else', 'deny'],
  ] as const)('maps one prompt answer %j to %s', async (answer, expected) => {
    const io = promptReturning(answer)

    await expect(promptForCommandApproval(pendingApproval(), io.prompt)).resolves.toBe(expected)
    expect(io.questions).toEqual(['  Allow this command once? [y/N] '])
  })

  test('renders the command and structured risks before asking', async () => {
    const io = promptReturning('no')

    await promptForCommandApproval(
      pendingApproval({ command: 'first line\nsecond line' }),
      io.prompt,
    )

    expect(io.output).toContain('    first line')
    expect(io.output).toContain('    second line')
    expect(io.output).toContain(
      '    - remote-pipe-execution: Pipes downloaded content directly into an interpreter.',
    )
  })

  test('escapes terminal control characters in the approval display', async () => {
    const io = promptReturning('no')

    await promptForCommandApproval(
      pendingApproval({ command: 'safe\u001b[2J\rspoofed prompt' }),
      io.prompt,
    )

    expect(io.output).toContain('    safe\\x1b[2J\\x0dspoofed prompt')
    expect(io.output.join('\n')).not.toContain('\u001b')
  })

  test('posts the selected response to the turn-scoped endpoint', async () => {
    const post = vi.fn(async () => ({}))
    const io = promptReturning('yes')

    await expect(respondToCommandApproval({ post }, pendingApproval(), io.prompt)).resolves.toBe(
      'allow',
    )
    expect(post).toHaveBeenCalledOnce()
    expect(post).toHaveBeenCalledWith('/api/shell-approvals/approval%2Fid', {
      decision: 'allow',
    })
  })

  test('a: allows the command and keeps the rule it suggests', async () => {
    const post = vi.fn(async () => ({}))
    const io = promptReturning('a')
    const approval = pendingApproval({ command: 'git push origin main', suggestedRule: 'git push' })
    await expect(respondToCommandApproval({ post }, approval, io.prompt)).resolves.toBe('always')
    expect(io.questions).toEqual(['  Allow this command once? [y/N/a] '])
    expect(io.output.join('\n')).toContain('commands that start with: git push')
    expect(post).toHaveBeenCalledWith('/api/shell-approvals/approval%2Fid', {
      decision: 'allow',
      remember: { prefix: 'git push' },
    })
  })

  test('a: allows an MCP tool and stops it asking, for every Agent', async () => {
    const post = vi.fn(async () => ({}))
    const io = promptReturning('a')
    const approval = pendingApproval({
      command: 'send_mail {"to":"team@example.test"}',
      tool: 'mail · send_mail',
      mcpTool: { serverId: 'server-1', name: 'send_mail' },
    })
    await expect(respondToCommandApproval({ post }, approval, io.prompt)).resolves.toBe('always')
    expect(io.questions).toEqual(['  Allow this call once? [y/N/a] '])
    expect(io.output.join('\n')).toContain('always allow send_mail: it stops asking first')
    expect(post).toHaveBeenCalledWith('/api/shell-approvals/approval%2Fid', {
      decision: 'allow',
      remember: { tool: true },
    })
  })

  test('question failure fails closed and still posts deny', async () => {
    const output: string[] = []
    const post = vi.fn(async () => ({}))
    const prompt: CommandApprovalPrompt = {
      async question() {
        throw new Error('stdin closed')
      },
      write(line) {
        output.push(line)
      },
    }

    await expect(respondToCommandApproval({ post }, pendingApproval(), prompt)).resolves.toBe(
      'deny',
    )
    expect(post).toHaveBeenCalledWith('/api/shell-approvals/approval%2Fid', {
      decision: 'deny',
    })
    expect(output).toContain('  [approval input unavailable; denying]')
  })

  test('a command decided elsewhere meanwhile does not end the chat', async () => {
    const post = vi.fn(async () => {
      throw Object.assign(new Error('404: no pending shell approval with this id'), { status: 404 })
    })
    const logs: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logs.push(line)
    })
    try {
      await expect(respondToCommandApproval({ post }, pendingApproval())).resolves.toBe('deny')
    } finally {
      log.mockRestore()
    }
    expect(logs).toContain('  [this command was already decided elsewhere]')
  })

  test('a caller without a terminal prompt denies without reading stdin', async () => {
    const post = vi.fn(async () => ({}))

    await expect(respondToCommandApproval({ post }, pendingApproval())).resolves.toBe('deny')
    expect(post).toHaveBeenCalledWith('/api/shell-approvals/approval%2Fid', {
      decision: 'deny',
    })
  })

  test.each([
    [true, true, 'interactive'],
    [true, false, 'auto_deny'],
    [false, true, 'auto_deny'],
    [undefined, true, 'auto_deny'],
    [true, undefined, 'auto_deny'],
  ] as const)('maps stdin=%s stdout=%s to %s', (inputIsTty, outputIsTty, expected) => {
    expect(bashApprovalModeForTty(inputIsTty, outputIsTty)).toBe(expected)
  })

  test('chat requests explicitly advertise non-interactive auto-denial', () => {
    expect(buildChatRequest('hello', undefined, 'auto_deny')).toEqual({
      message: 'hello',
      bashApprovalMode: 'auto_deny',
    })
  })
})

describe('bazilion approval allow and deny', () => {
  const waiting = [
    pendingApproval({ id: '3f2a9c1e-0000-4000-8000-000000000001' }),
    pendingApproval({ id: '3f2a9c1e-0000-4000-8000-000000000002' }),
    pendingApproval({ id: '7b51d0aa-0000-4000-8000-000000000003' }),
  ]

  test('an approval is named by its id or the beginning of it, as long as only one begins so', () => {
    expect(approvalNamed(waiting, '7b51').id).toBe('7b51d0aa-0000-4000-8000-000000000003')
    expect(approvalNamed(waiting, ' 3f2a9c1e-0000-4000-8000-000000000002 ').id).toBe(
      '3f2a9c1e-0000-4000-8000-000000000002',
    )
    expect(() => approvalNamed(waiting, '3f2a')).toThrow('3f2a begins 2 waiting approvals')
    expect(() => approvalNamed(waiting, 'ffff')).toThrow(
      'No approval ffff is waiting: it was decided elsewhere, or it expired',
    )
    expect(() => approvalNamed(waiting, '  ')).toThrow('Name an approval')
  })

  test('allow asks for once, or with Always for the suggested beginning, one given, or the tool', () => {
    const simple = pendingApproval({ command: 'git push origin main', suggestedRule: 'git push' })
    expect(allowRequest(simple, {})).toEqual({ decision: 'allow' })
    expect(allowRequest(simple, { always: true })).toEqual({
      decision: 'allow',
      remember: { prefix: 'git push' },
    })
    expect(allowRequest(simple, { always: true, prefix: 'git push origin' })).toEqual({
      decision: 'allow',
      remember: { prefix: 'git push origin' },
    })
    expect(allowRequest(simple, { prefix: 'git' })).toEqual({
      decision: 'allow',
      remember: { prefix: 'git' },
    })

    const tool = pendingApproval({
      tool: 'Mail · send_message',
      mcpTool: { serverId: 'mail', name: 'send_message' },
      command: '{"to":"sam@example.com"}',
    })
    expect(allowRequest(tool, {})).toEqual({ decision: 'allow' })
    expect(allowRequest(tool, { always: true })).toEqual({
      decision: 'allow',
      remember: { tool: true },
    })
    expect(() => allowRequest(tool, { prefix: 'send' })).toThrow('--prefix is for a shell command')

    // Joined to another command, or a call that is not an MCP tool's: once only.
    expect(() => allowRequest(pendingApproval(), { always: true })).toThrow(
      'This command can only be allowed once',
    )
    const yourChrome = pendingApproval({ tool: 'browser_use', command: 'your Chrome' })
    expect(() => allowRequest(yourChrome, { always: true })).toThrow(
      'This can only be allowed once',
    )
  })
})
