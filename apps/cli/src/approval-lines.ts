import type { CommandApproval } from '@bazilion/api-types'
import { terminalSafe } from './command-helpers.ts'

/**
 * What an approval is about, line by line: the MCP tool, the command or call, the risks. The
 * Agent wrote the command, so every line is terminal-safe.
 */
export function approvalLines(approval: CommandApproval): string[] {
  const lines: string[] = []
  if (approval.tool) lines.push(`tool: ${terminalSafe(approval.tool)}`)
  lines.push(approval.tool ? 'call:' : 'command:')
  for (const line of approval.command.split('\n')) lines.push(`  ${terminalSafe(line)}`)
  lines.push('risks:')
  for (const risk of approval.risks) {
    lines.push(`  - ${terminalSafe(risk.code)}: ${terminalSafe(risk.message)}`)
  }
  return lines
}

/** What the review model said before passing the command on, when one answered first. */
export function reviewLine(approval: CommandApproval): string | undefined {
  const review = approval.review
  if (!review) return undefined
  const verdict =
    review.decision === 'allow'
      ? 'allowed it'
      : review.decision === 'deny'
        ? 'refused it'
        : 'passed it on to you'
  return `the review model (${terminalSafe(review.model)}) ${verdict}: ${terminalSafe(review.reason)}`
}
