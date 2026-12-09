// The role at the top of an Agent's SOUL.md: given when it is added with one (`spawnAgent`), and
// kept, without who added it where, when the Agent is saved as a template (BAZ-140).

const HEADING = '# Your role'
const SEPARATOR = '\n---\n'
/** The sentence under a role that says who added the Agent to which Team, and when. */
const WHO_ADDED =
  /\n\n(?:The operator|[^\n]+ \(Agent id [^)\n]+\)) added you to the Team [^\n]* on \d{4}-\d{2}-\d{2}[^\n]*\n*$/

/** The role section a SOUL.md starts with, and what follows it; null when it starts otherwise. */
function roleSection(soul: string): { section: string; rest: string } | null {
  if (!soul.startsWith(`${HEADING}\n`)) return null
  const end = soul.indexOf(SEPARATOR)
  return end < 0
    ? { section: soul, rest: '' }
    : { section: soul.slice(0, end), rest: soul.slice(end + SEPARATOR.length) }
}

/** `soul` with `role` on top, in place of a role it had: an Agent has one job at a time. */
export function withRole(soul: string, role: string, who: string): string {
  const rest = (roleSection(soul)?.rest ?? soul).trim()
  return `${[HEADING, '', role, '', who].join('\n')}\n${rest ? `${SEPARATOR}\n${rest}\n` : ''}`
}

/**
 * `soul` without the sentence under its role that names the Team it was added to, the day and
 * whom to report to: an Agent spawned from a template joins another Team, on another day.
 */
export function withoutWhoAdded(soul: string): string {
  const parts = roleSection(soul)
  if (!parts) return soul
  const section = parts.section.replace(WHO_ADDED, '\n')
  return parts.rest ? `${section}${SEPARATOR}${parts.rest}` : section
}
