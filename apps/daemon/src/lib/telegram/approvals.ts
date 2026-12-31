// Commands and tools waiting for approval, in Telegram. One of a turn that answers a message from
// the topic goes there at once; one of a web or CLI chat goes once it has waited half a minute
// (the operator has likely stepped away). It has Allow, Deny and, for a single simple command or
// an MCP tool, Always: a rule for the command's suggested prefix, or the tool asking no more. Only
// the paired owner can decide; other allowed members are refused. Once it settles, here or in the
// web UI, the buttons are replaced by the outcome. It waits as long as it takes: one that waited
// when the daemon stopped is asked again here once the bot runs (waiting.ts).

import type { CommandApproval } from '@bazilion/api-types'
import type { InlineKeyboardMarkup } from 'grammy/types'
import { checkRulePrefix } from '../../core/command-rules.ts'
import type { BazilionDb } from '../../core/db/client.ts'
import { agentRepo, commandRuleRepo } from '../../core/index.ts'
import * as acl from '../../core/repos/telegram-acl.ts'
import { commandApprovalRegistry } from '../bash-approval.ts'
import { getCtx } from '../ctx.ts'
import { stopAsking } from '../mcp/settings.ts'
import { telegramLive, unansweredLine } from './live.ts'
import { clip } from './markdown.ts'
import { enqueueOutbound } from './outbound-queue.ts'

/** How long a command waits in the web UI before it is also sent to Telegram. */
export const APPROVAL_TELEGRAM_DELAY_MS = 30_000
const CALLBACK = /^ba:([0-9a-f-]{36}):(a|d|r)$/
/** Approvals answered with Always, and what their outcome line says of it. */
const remembered = new Map<string, string>()
const COMMAND_CHARS = 1_500

function promptBody(agentName: string, approval: CommandApproval): string {
  const risks = [...new Set(approval.risks.map((risk) => risk.message))].join(' ')
  return [
    approval.risks.some((risk) => risk.code === 'your-browser')
      ? `⚠️ ${agentName} wants to work in your running Chrome, signed in as you:`
      : approval.tool
        ? `⚠️ ${agentName} wants to use ${approval.tool}, which sends or changes something outside:`
        : `⚠️ ${agentName} wants to run a command that needs your approval:`,
    clip(approval.command, COMMAND_CHARS),
    risks ? `Why it asks: ${clip(risks, 500)}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function outcomeLine(approval: CommandApproval): string {
  // Moving to the operator's Chrome lasts for the conversation (BAZ-102).
  if (approval.risks.some((risk) => risk.code === 'your-browser')) {
    if (approval.status === 'allowed') return 'Allowed for this conversation.'
    if (approval.status === 'denied') return 'Denied: it keeps its own browser.'
  }
  switch (approval.status) {
    case 'allowed': {
      const kept = remembered.get(approval.id)
      remembered.delete(approval.id)
      return kept ? `Allowed, and ${kept}.` : 'Allowed once.'
    }
    case 'denied':
      return 'Denied.'
    default:
      return unansweredLine()
  }
}

/**
 * Send the approval to the Agent's topic if it still waits after `delayMs`. Nothing goes out when
 * Telegram is off, the Agent has no topic, or the command was decided meanwhile. `approval` is
 * the one in the turn's frame, whose command text is already redacted of the turn's secrets.
 */
export function scheduleApprovalPrompt(
  approval: CommandApproval,
  delayMs = APPROVAL_TELEGRAM_DELAY_MS,
): void {
  if (approval.status !== 'pending') return
  const timer = setTimeout(() => void sendApprovalPrompt(approval), delayMs)
  timer.unref()
  void commandApprovalRegistry.settled(approval.id)?.finally(() => clearTimeout(timer))
}

export async function sendApprovalPrompt(approval: CommandApproval): Promise<boolean> {
  const settled = commandApprovalRegistry.settled(approval.id)
  const live = telegramLive()
  if (!commandApprovalRegistry.get(approval.id) || !settled || !live) return false
  const agent = agentRepo.get(live.db, approval.agentId)
  const topicId = agent ? agentRepo.getTelegramTopicId(live.db, agent.id) : null
  if (!agent || topicId === null) return false
  const body = promptBody(agent.name, approval)
  const keyboard: InlineKeyboardMarkup = {
    inline_keyboard: [
      [
        { text: 'Allow once', callback_data: `ba:${approval.id}:a` },
        { text: 'Deny', callback_data: `ba:${approval.id}:d` },
      ],
      ...(approval.mcpTool
        ? [
            [
              {
                text: `Always allow ${clip(approval.mcpTool.name, 40)}`,
                callback_data: `ba:${approval.id}:r`,
              },
            ],
          ]
        : approval.suggestedRule
          ? [
              [
                {
                  text: `Always: ${clip(approval.suggestedRule, 40)}`,
                  callback_data: `ba:${approval.id}:r`,
                },
              ],
            ]
          : []),
    ],
  }
  const sent = await enqueueOutbound(live.chatId, () =>
    live.api.sendMessage(live.chatId, body, {
      message_thread_id: topicId,
      reply_markup: keyboard,
    }),
  ).catch(() => null)
  if (!sent) return false
  void settled
    .then((result) => {
      // Minutes may have passed: nothing goes out once the bot stopped or moved to another chat.
      const current = telegramLive()
      if (!current || current.chatId !== live.chatId) return
      return enqueueOutbound(current.chatId, () =>
        current.api.editMessageText(
          current.chatId,
          sent.message_id,
          `${body}\n\n${outcomeLine(result)}`,
          { reply_markup: { inline_keyboard: [] } },
        ),
      )
    })
    .catch(() => undefined)
  return true
}

/** A button tap on an approval prompt; null for any other callback. */
export function approvalCallback(
  data: string | undefined,
): { approvalId: string; decision: 'allow' | 'deny' | 'always' } | null {
  const match = data?.match(CALLBACK)
  if (!match?.[1] || !match[2]) return null
  const decision = match[2] === 'a' ? 'allow' : match[2] === 'r' ? 'always' : 'deny'
  return { approvalId: match[1], decision }
}

/** Decide on a command from Telegram; returns the line to show the sender. */
export function decideFromTelegram(
  db: BazilionDb,
  userId: number,
  approvalId: string,
  decision: 'allow' | 'deny' | 'always',
): string {
  if (acl.get(db, userId)?.role !== 'owner') return 'Only the owner can decide on a command.'
  const pending = commandApprovalRegistry.get(approvalId)
  if (!pending) return 'That command is no longer waiting.'
  let kept: string | undefined
  if (decision === 'always' && pending.mcpTool) {
    // The tool asks no more, for every Agent: the same choice as under Setup → Accounts and apps.
    stopAsking(db, getCtx().authToken, pending.mcpTool.serverId, pending.mcpTool.name)
    kept = `${pending.mcpTool.name} no longer asks`
  } else if (decision === 'always' && pending.suggestedRule && !pending.tool) {
    const prefix = checkRulePrefix(pending.suggestedRule, pending.command)
    commandRuleRepo.add(db, pending.agentId, prefix)
    kept = `from now on for commands that start with ${prefix}`
  }
  if (kept) remembered.set(approvalId, kept)
  const settled = commandApprovalRegistry.respond(
    approvalId,
    decision === 'deny' ? 'deny' : 'allow',
    { always: decision === 'always' && pending.mcpTool !== undefined },
  )
  if (!settled) return 'That command is no longer waiting.'
  if (settled.status !== 'allowed') return 'Denied.'
  return kept ? `Allowed, and ${kept}.` : 'Allowed once.'
}
