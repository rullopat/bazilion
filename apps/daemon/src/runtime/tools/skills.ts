// `skill_write`: an Agent writes down how to do something that will come back, as a skill of its
// own (BAZ-104). The daemon scans and saves it and attaches it to the Agent, so the next turn's
// instructions hold it; nobody is asked first, and the owner sees it under Manage → Skills.

import type { SkillHost } from '../worker/ipc-protocol.ts'
import type { ToolHandler } from './types.ts'

export function skillTools(host: SkillHost): ToolHandler[] {
  return [
    {
      def: {
        name: 'skill_write',
        description:
          'Write down how to do something as a skill of your own, or rewrite one you wrote. A skill is a procedure you will need again: the steps, the commands, the pitfalls, what to check at the end. From your next turn its text is in your instructions under Available Skills, so write it for a reader who starts from nothing. Use it without being asked, before your final reply, when you finish a task that can come back (most work does: a monthly invoice, a weekly report, a deploy) and you had to work something out to do it: where things are, which commands work, what counts, the calls you made. Use it too when the human asks you to remember how to do something, or asks for the same kind of task again. NOT for facts (use `memory_write`), rules about how you work (ROLE.md, with `home_edit`), or what you know about the human (`user_md_write`). To change a skill, pass its name with the whole new text: this replaces it. You can change only skills you wrote, and only while no other Agent has them: one the human gave to another Agent is theirs to change. The human sees every skill you write and can edit, detach or delete it.',
        parameters: {
          type: 'object',
          properties: {
            name: {
              type: 'string',
              description:
                'Lowercase words joined by hyphens, naming the task: "deploy-the-site", "monthly-report".',
            },
            description: {
              type: 'string',
              description:
                'One or two sentences: what the skill is for and when to use it. You read this first to decide whether the skill applies.',
            },
            body: {
              type: 'string',
              description:
                'The procedure, in Markdown: numbered steps with exact commands, paths and names, what can go wrong and how to tell it worked. No secrets: name the secret, not its value.',
            },
          },
          required: ['name', 'description', 'body'],
        },
      },
      async invoke(args) {
        const written = await host.write({
          name: String(args.name ?? ''),
          description: String(args.description ?? ''),
          body: String(args.body ?? ''),
        })
        if (written.created) {
          return `Saved the skill "${written.name}" (${written.bytes} bytes). It is attached to you: your instructions hold it from your next turn.`
        }
        return written.attached
          ? `Rewrote your skill "${written.name}" (${written.bytes} bytes). Your next turn has the new text.`
          : `Rewrote your skill "${written.name}" (${written.bytes} bytes). The human detached it from you, so it stays out of your instructions until they attach it again.`
      },
    },
  ]
}
