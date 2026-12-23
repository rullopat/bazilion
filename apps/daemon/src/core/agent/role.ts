// An Agent's ROLE.md: what it does and the rules it works by (BAZ-152). A role given when it is
// added (`spawnAgent`) is its first section, `# Your role`, closed by the sentence saying who added
// it; rules go under `## How you work`. Saved as a template, the role is kept without that sentence
// (BAZ-140). Teammates read the file as the Agent's card; Agents of other Teams the role alone.

const HEADING = '# Your role'
/** The sentence under a role that says who added the Agent to which Team, and when. */
const WHO_ADDED =
  /^(?:The operator|[^\n]+ \(Agent id [^)\n]+\)) added you to the Team [^\n]* on \d{4}-\d{2}-\d{2}[^\n]*$/

/**
 * The role section a ROLE.md starts with, and what follows it; null when it starts otherwise. The
 * section ends with the sentence saying who added the Agent, or else before the next heading: a
 * role may hold headings of its own, which only that sentence tells from the rules after it.
 */
function roleSection(text: string): { lines: string[]; rest: string } | null {
  const body = text.replace(/\r\n/g, '\n')
  if (!body.startsWith(`${HEADING}\n`)) return null
  const lines = body.split('\n')
  const who = lines.findIndex((line, at) => at > 0 && WHO_ADDED.test(line))
  const heading = lines.findIndex((line, at) => at > 0 && /^#{1,6} /.test(line))
  const end = who >= 0 ? who + 1 : heading >= 0 ? heading : lines.length
  return { lines: lines.slice(0, end), rest: lines.slice(end).join('\n').trim() }
}

/** `roleFile` with `role` on top, in place of a role it had: an Agent has one job at a time. */
export function withRole(roleFile: string, role: string, who: string): string {
  const rest = (roleSection(roleFile)?.rest ?? roleFile).trim()
  return `${[HEADING, '', role, '', who].join('\n')}\n${rest ? `\n${rest}\n` : ''}`
}

/**
 * `roleFile` without the sentence under its role that names the Team it was added to, the day and
 * whom to report to: an Agent spawned from a template joins another Team, on another day.
 */
export function withoutWhoAdded(roleFile: string): string {
  const parts = roleSection(roleFile)
  if (!parts) return roleFile
  const section = parts.lines
    .filter((line, at) => at === 0 || !WHO_ADDED.test(line))
    .join('\n')
    .trimEnd()
  return `${section}\n${parts.rest ? `\n${parts.rest}\n` : ''}`
}

/**
 * What an Agent of another Team reads of `roleFile`: the role it was given, without the heading,
 * who added it or the rules under it, which may be meant for its own Team. Empty when the file
 * does not start with a role.
 */
export function roleForOtherTeams(roleFile: string): string {
  const parts = roleSection(roleFile)
  if (!parts) return ''
  return parts.lines
    .slice(1)
    .filter((line) => !WHO_ADDED.test(line))
    .join('\n')
    .trim()
}
