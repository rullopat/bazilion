// What is written down about the human, for Agents to read and rewrite.
//
// It is in two parts, both in every turn's system prompt: `shared`, the USER.md that the Agents
// of every Team read (About you, to the human), and `team`, the Team's own notes. A Team that
// does not read the shared part has its notes alone, and its tools take no `part`.
//
// Two tools:
//   - `user_md_get`   — returns a part's text and an etag.
//   - `user_md_write` — replaces a part; `if_match` must equal its latest etag, else the write
//                       is refused, because another Agent (in any Team, for the shared part)
//                       wrote meanwhile. See `lib/user-md-host.ts`.
//
// Project knowledge (codebase notes, decisions) still goes to `memory_write`.
// Personal notes about the agent itself go to `home_write` on IDENTITY.md.

import type { UserMdHost, UserMdPart } from '../worker/ipc-protocol.ts'
import type { ToolHandler } from './types.ts'

const LABELS: Record<UserMdPart, string> = {
  shared: 'USER.md (shared by every Team)',
  team: "this Team's notes",
}

const PART_PARAMETER = {
  type: 'string',
  enum: ['shared', 'team'],
  description:
    '"shared" (the default): USER.md, which the Agents of every Team read; what is true of the human everywhere. "team": this Team\'s own notes; what is true here only.',
} as const

function partOf(value: unknown): UserMdPart | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (value === 'shared' || value === 'team') return value
  throw new Error('"part" must be "shared" or "team".')
}

/**
 * The part of a call in a Team that leaves the shared USER.md out: its notes. A call that names
 * the shared part all the same (the Team read it until a moment ago) is refused, so that what
 * the conversation says was written is what was written.
 */
function notesOnly(value: unknown): UserMdPart {
  if (partOf(value) === 'shared') {
    throw new Error(
      'This Team does not read the shared USER.md: what its Agents know about the human is in the Team\'s own notes. Call again without "part".',
    )
  }
  return 'team'
}

/** `shared` says whether the Agent's Team reads the shared USER.md, and so has two parts. */
export function userMdTools(
  host: UserMdHost,
  teamId: string,
  options: { shared: boolean } = { shared: true },
): ToolHandler[] {
  const { shared } = options
  return [
    {
      def: {
        name: 'user_md_get',
        description: shared
          ? "Read what is written down about the human. It has two parts, both already in your instructions: `shared`, the USER.md the Agents of every Team read, and `team`, this Team's own notes. Returns the part's text followed by an `etag:` line — you MUST pass that etag back as `if_match` on the next `user_md_write` of the same part, so the daemon can detect edits other Agents made meanwhile. Always call this immediately before any `user_md_write`."
          : "Read this Team's notes about the human (facts every Agent in the Team knows about them). Returns the text followed by an `etag:` line — you MUST pass that etag back as `if_match` on the next `user_md_write` so the daemon can detect concurrent edits by other Agents in the Team. Always call this immediately before any `user_md_write`.",
        parameters: {
          type: 'object',
          properties: shared ? { part: PART_PARAMETER } : {},
        },
      },
      async invoke(args) {
        const { part, content, etag } = await host.get(
          teamId,
          shared ? partOf(args.part) : notesOnly(args.part),
        )
        const body = content.length > 0 ? content : `(${LABELS[part]} is empty)`
        return `${body}\n\n---\npart: ${part}\netag: ${etag}`
      },
    },
    {
      def: {
        name: 'user_md_write',
        description: `Replace ${shared ? 'one part of what is written down about the human' : "this Team's notes about the human"} with new content. Use this for STABLE user-specific facts (preferences, role, working hours, how the human likes to be addressed). ${
          shared
            ? 'What is true of the human everywhere goes in part "shared" (every Team\'s Agents read it); what holds only in this Team goes in part "team". '
            : ''
        }MANDATORY workflow: (1) call \`user_md_get\` first${shared ? ' for that part' : ''}, (2) integrate your change into the full content preserving everything unrelated, (3) call \`user_md_write\` with the merged content and the etag you got from \`user_md_get\`. If another Agent wrote between your get and write, this returns an etag-mismatch error — just call \`user_md_get\` again and retry the merge. The full result must fit under 12 KB. For project knowledge use \`memory_write\`; for notes about yourself use \`home_write\` on IDENTITY.md.`,
        parameters: {
          type: 'object',
          properties: {
            ...(shared ? { part: PART_PARAMETER } : {}),
            content: {
              type: 'string',
              description:
                'Full new contents of the part (this is a complete replacement, NOT an append). Include everything you want to keep.',
            },
            if_match: {
              type: 'string',
              description:
                'The etag returned by your most recent `user_md_get` of the same part. The write fails if the part changed in the meantime.',
            },
          },
          required: ['content', 'if_match'],
        },
      },
      async invoke(args) {
        const content = String(args.content ?? '')
        const ifMatch = String(args.if_match ?? '')
        if (!ifMatch) {
          throw new Error(
            'user_md_write: "if_match" is required — call user_md_get first to obtain the current etag.',
          )
        }
        const written = await host.write(
          teamId,
          content,
          ifMatch,
          shared ? partOf(args.part) : notesOnly(args.part),
        )
        return `wrote ${LABELS[written.part]} (${written.totalBytes} bytes, new etag: ${written.etag})`
      },
    },
  ]
}
