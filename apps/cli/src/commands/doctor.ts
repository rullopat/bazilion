import type { HealthReport } from '@bazilion/api-types'
import { defineCommand } from 'citty'
import { createClient } from '../client.ts'
import { terminalSafe } from '../command-helpers.ts'

export const doctorCommand = defineCommand({
  meta: { name: 'doctor', description: 'Diagnose your bazilion install' },
  async run() {
    const r = await createClient().get<HealthReport>('/api/health/details')
    const check = (label: string, condition: boolean, hint?: string) =>
      console.log(checkLine(label, condition, hint))

    console.log(`bazilion ${r.version}`)
    console.log(`bazilion home: ${r.home}`)
    console.log()
    console.log('paths')
    check('home dir exists', r.paths.home)
    check('database exists', r.paths.db, 'run: bazilion serve (auto-bootstraps on first run)')
    check('auth.json exists', r.paths.auth, 'run: bazilion serve (auto-bootstraps on first run)')
    check('profiles dir exists', r.paths.profiles)
    check('agents dir exists', r.paths.agents)
    check('skills dir exists', r.paths.skills)

    if (r.database) {
      console.log()
      console.log('database')
      if (r.database.ok) {
        console.log(`  ${r.database.profiles} profile(s)`)
        console.log(
          `  ${r.database.activeAgents} active agent(s) (${r.database.totalAgents} total)`,
        )
        console.log(`  ${r.database.teams} team(s)`)
      } else {
        check('open database', false, r.database.error)
      }
    }

    console.log()
    console.log('skills library')
    console.log(`  ${r.skills.installed} skill(s) installed`)
    if (r.skills.parseErrors > 0) {
      check('all skills parse', false, `${r.skills.parseErrors} skill(s) have errors`)
      for (const skill of r.skills.broken ?? []) console.log(`    ${skill.name}: ${skill.error}`)
    }

    console.log()
    console.log('providers (enable one and save at least one model for chat)')
    if (r.providers.configured.length === 0) {
      console.log('  - no cloud providers configured')
      console.log('    (set e.g. ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY)')
    } else {
      for (const name of r.providers.configured) {
        console.log(`  ✓ ${name}`)
      }
    }
    console.log(
      `  ✓ lmstudio: ${
        r.providers.lmstudio.customEndpointConfigured
          ? 'custom endpoint configured'
          : 'default local endpoint'
      }${r.providers.lmstudio.keyConfigured ? ' (API key configured)' : ''}`,
    )
    console.log(
      `  ✓ ollama:   ${
        r.providers.ollama.customEndpointConfigured
          ? 'custom endpoint configured'
          : 'default local endpoint'
      }`,
    )

    console.log()
    console.log('web search')
    if (r.webSearch.braveConfigured) {
      console.log('  ✓ Brave Search configured')
    } else {
      console.log('  - Brave Search (set BRAVE_API_KEY — free at https://brave.com/search/api/)')
    }
    if (r.webSearch.searxngConfigured) {
      console.log('  ✓ SearXNG configured')
    } else {
      console.log('  - SearXNG (set SEARXNG_URL if you self-host one)')
    }
    if (!r.webSearch.braveConfigured && !r.webSearch.searxngConfigured) {
      console.log('  - no Brave/SearXNG: Agents on OpenAI/ChatGPT models use hosted search')
      console.log('    backend (BAZILION_WEB_SEARCH_ROUTE) and status: bazilion config list')
    }

    console.log()
    console.log('openclaw integration')
    if (r.openclaw.exists) {
      console.log(`  ✓ ${r.openclaw.path} found`)
      console.log('    try: bazilion skill import --from openclaw')
    } else {
      console.log(`  - ${r.openclaw.path} not found (fine if you don't use OpenClaw)`)
    }

    console.log()
    console.log('background jobs')
    console.log(
      `  ${r.scheduler.enabled ? '✓' : '-'} scheduler${
        r.scheduler.enabled ? ` (tick ${r.scheduler.tickMs}ms)` : ' (BAZILION_SCHEDULER=off)'
      }`,
    )
    for (const line of backupDoctorLines(r)) console.log(line)
    for (const line of chromeExtensionDoctorLines(r)) console.log(line)

    console.log()
    for (const line of runtimeDoctorLines(r)) console.log(line)

    console.log()
    console.log('operational counts')
    console.log(`  ${r.triggers.active} active trigger(s), ${r.triggers.disabled} disabled`)
    console.log(`  ${r.tokens.active} active web token(s)`)

    const hasProfiles = (r.database?.ok ? r.database.profiles : 0) > 0
    const hasAgents = (r.database?.ok ? r.database.totalAgents : 0) > 0

    console.log()
    if (!r.ok) {
      console.log('installation issues found ✗')
      process.exitCode = 1
      return
    }
    console.log('install is healthy ✓')
    if (!hasProfiles || !hasAgents) {
      console.log('next steps')
      const todo: string[] = []
      if (!hasProfiles) {
        todo.push('  - connect a provider: bazilion provider connect <provider>')
        todo.push(
          '    (anthropic, openai, google, openai-codex after `bazilion provider chatgpt login`,',
        )
        todo.push('    or a local lmstudio / ollama; `bazilion provider list --all` has the rest)')
      }
      // A daemon from before 0.69.0 says nothing of it, and asks nothing.
      if (r.setup && !r.setup.commands) {
        todo.push(
          '  - say where Agents run commands: bazilion config set BAZILION_BASH_SANDBOX docker',
          '    (a fresh container without network for every command), or `off` (on this computer,',
          '    as you, with nothing isolated). A new installation is asked; nothing is assumed.',
        )
      }
      if (!hasAgents) todo.push('  - spawn an agent: bazilion agent spawn --template <id>')
      for (const line of todo) console.log(line)
    }
  },
})

/** The backups Bazilion makes by itself; a daemon from before 0.71.0 says nothing of them. */
export function backupDoctorLines(report: Partial<Pick<HealthReport, 'backup'>>): string[] {
  const backup = report.backup
  if (!backup) return []
  if (backup.failure !== null) {
    // The reason may name a file of a Team, which an Agent named: shown, not sent.
    return [checkLine(`scheduled backup (${backup.schedule})`, false, terminalSafe(backup.failure))]
  }
  return backup.schedule === 'off'
    ? ['  - scheduled backup (BAZILION_BACKUP_SCHEDULE=off): bazilion backup status']
    : [checkLine(`scheduled backup (${backup.schedule})`, true)]
}

/** Bazilion's extension in the owner's Chrome; a daemon from before it says nothing of it. */
export function chromeExtensionDoctorLines(
  report: Partial<Pick<HealthReport, 'chromeExtension'>>,
): string[] {
  const extension = report.chromeExtension
  if (!extension) return []
  if (extension.connected) {
    return [
      checkLine(
        `Chrome extension connected (${terminalSafe(extension.browser ?? 'Chrome')})`,
        true,
      ),
    ]
  }
  return [
    extension.otherRelease
      ? checkLine(
          'Chrome extension',
          false,
          'from another release: reload it at chrome://extensions',
        )
      : '  - Chrome extension: not connected. Agents work in your Chrome only through it: bazilion chrome-extension',
  ]
}

/** Sandbox and approval apply the same way to every turn: chat, Telegram, schedules and inbox. */
export function runtimeDoctorLines(
  report: Pick<HealthReport, 'shellSecurity'> & Partial<Pick<HealthReport, 'setup'>>,
): string[] {
  const shell = report.shellSecurity
  const lines = ['agent runtime (every turn: chat, Telegram, schedules, inbox)']
  if (!shell.ok) {
    lines.push(checkLine('valid shell-security configuration', false, shell.error))
    return lines
  }
  if (report.setup && !report.setup.commands) {
    lines.push(
      '  - sandbox: not said yet — no Agent is made until you say where commands run',
      '    bazilion config set BAZILION_BASH_SANDBOX docker   (or off: this computer, unisolated)',
    )
    return lines
  }
  if (shell.sandboxMode === 'docker') {
    lines.push(
      `  - sandbox: docker (${shell.sandboxImage}) — bash runs in a network-disabled container; host file tools hidden`,
    )
    if (shell.docker) {
      lines.push(
        checkLine(
          `Docker ready (${shell.docker.image})`,
          shell.docker.ready,
          shell.docker.reason ?? undefined,
        ),
      )
      if (shell.docker.remediation) lines.push(`    remediation: ${shell.docker.remediation}`)
    }
  } else {
    lines.push(
      '  - sandbox: off — bash and file tools run on the host, unisolated',
      '    set BAZILION_BASH_SANDBOX=docker to sandbox bash',
    )
  }
  lines.push(
    shell.approvalMode === 'dangerous'
      ? '  - dangerous-command approval: on — chat can allow once; unattended turns auto-deny'
      : shell.approvalMode === 'review'
        ? '  - dangerous-command approval: review — a review model first, then you; unattended turns deny what it passes on'
        : '  - dangerous-command approval: off — set BAZILION_BASH_APPROVAL=dangerous to opt in',
  )
  return lines
}

function checkLine(label: string, condition: boolean, hint?: string): string {
  const mark = condition ? '✓' : '✗'
  const tail = !condition && hint ? ` — ${hint}` : ''
  return `  ${mark} ${label}${tail}`
}
