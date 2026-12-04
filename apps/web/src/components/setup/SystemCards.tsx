// The cards of the System page: the release it runs and updating to a newer one, whether the
// installation is in order, how Agents run commands, and a backup of everything, by hand and on
// a schedule.

import {
  type BackupStatus,
  type HealthReport,
  RECORD_REQUESTS_SETTING,
  type ServiceCard,
  type ServiceState,
  type UpdateStatus,
  updateWaitsFor,
} from '@bazilion/api-types'
import {
  Archive,
  ArrowUpCircle,
  Download,
  HeartPulse,
  Lock,
  RefreshCw,
  ScanSearch,
  SquareTerminal,
  Tag,
} from 'lucide-react'
import { useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { keptLabel, lastBackupLabel, nextBackupLabel, useBackupStatus } from '../../lib/backup'
import { dayLabel, timeOfDay } from '../../lib/message-time'
import type { Tone } from '../../lib/model-facts'
import { recordsRequests } from '../../lib/model-requests'
import {
  cancelUpdate,
  checkForUpdate,
  dismissUpdateOutcome,
  setUpdateChecks,
  startUpdate,
  useUpdateStatus,
} from '../../lib/update'
import { useHydrated } from '../../lib/use-resource'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CopyButton } from '../CopyButton'
import { Problem, SwitchRow } from '../ui/form'
import { CardBody, CardRow, Chip, Fact, Facts, GroupHeader, Notice, SetupCard } from '../ui/parts'
import { SettingsForm } from './ToolCard'

const TONE: Record<ServiceState['tone'], Tone> = {
  on: 'success',
  warning: 'warning',
  off: 'neutral',
}

/** One line of what a failed update said, as it was printed. */
function Said({ text }: { text: string }) {
  return (
    <details className="mt-2">
      <summary className="cursor-pointer font-semibold">What it said</summary>
      <pre className="m-0 mt-2 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 text-xs">
        {text}
      </pre>
    </details>
  )
}

function running(count: number, one: string, many: string): string {
  return count === 1 ? one : many.replace('#', String(count))
}

/**
 * The Bazilion release this installation runs, the newest one, and updating to it (BAZ-113).
 * `update` is what the page was rendered with; the live feed keeps it current.
 */
export function VersionCard({ version, update }: { version: string; update: UpdateStatus | null }) {
  const status = useUpdateStatus(update)
  const hydrated = useHydrated()
  const [asking, setAsking] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const latest = status?.latest ?? null
  const available = Boolean(status?.available && latest)
  const idle = status?.phase === 'idle'
  const canUpdate = available && idle && status?.updater.inPlace && !status.needsNode

  return (
    <SetupCard
      labelledBy="system-version"
      icon={<Tag className="size-5" />}
      title="Version"
      description="The Bazilion release this installation runs, and the newest one."
      action={
        status &&
        latest &&
        (available ? (
          <Chip tone="warning">Update available</Chip>
        ) : (
          <Chip tone="success">Up to date</Chip>
        ))
      }
    >
      <Facts>
        <Fact label="Bazilion">{version}</Fact>
        {status && (
          <Fact label="Newest release">
            {latest ? (
              <>
                {available ? latest : `${latest}, the one that runs`}
                {' · '}
                <a href={status.whatsNew} target="_blank" rel="noreferrer" className="underline">
                  What’s new
                </a>
              </>
            ) : status.checkError ? (
              <span className="text-warning">
                The registry could not be asked: {status.checkError}
              </span>
            ) : status.checks ? (
              'Not asked yet'
            ) : (
              'Not looked for'
            )}
          </Fact>
        )}
        {status && (
          <Fact label="Last looked">
            <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <span>
                {status.checkedAt === null
                  ? 'Not yet'
                  : hydrated
                    ? `${dayLabel(status.checkedAt)}, ${timeOfDay(status.checkedAt)}`
                    : '…'}
              </span>
              <Button
                variant="ghost"
                disabled={asking}
                onClick={() => {
                  setAsking(true)
                  setError(null)
                  checkForUpdate()
                    .catch((cause) => setError(errorMessage(cause)))
                    .finally(() => setAsking(false))
                }}
              >
                <RefreshCw className="size-4" aria-hidden="true" />
                {asking ? 'Looking…' : 'Look now'}
              </Button>
            </span>
          </Fact>
        )}
      </Facts>

      {status && (status.last || available || error) && (
        <CardBody>
          {error && <Problem>{error}</Problem>}
          {status.last && (
            <Notice
              tone={status.last.ok ? 'success' : 'warning'}
              role={status.last.ok ? 'status' : 'alert'}
              title={status.last.message}
              actions={
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void run(dismissUpdateOutcome)}
                >
                  Dismiss
                </Button>
              }
            >
              {status.last.detail && <Said text={status.last.detail} />}
            </Notice>
          )}
          {available && status.phase === 'waiting' && (
            <Notice
              tone="neutral"
              title={`Bazilion updates to ${status.target} once ${updateWaitsFor(status.running)} finished.`}
              actions={
                <Button variant="ghost" disabled={busy} onClick={() => void run(cancelUpdate)}>
                  Do not update
                </Button>
              }
            />
          )}
          {available && idle && status.needsNode && (
            <Notice
              tone="warning"
              title={`Bazilion ${latest} needs Node.js ${status.needsNode}, which this install does not have.`}
            >
              {status.updater.command && !status.updater.bringsNode && (
                <p className="m-0">Install that Node.js first, then update Bazilion.</p>
              )}
              {status.updater.command && <ByHand command={status.updater.command} />}
            </Notice>
          )}
          {available && idle && !status.needsNode && !status.updater.inPlace && (
            <Notice tone="neutral" title={`Bazilion ${latest} is out.`}>
              <p className="m-0">This install cannot update itself. {status.updater.why}</p>
              {status.updater.command && <ByHand command={status.updater.command} />}
            </Notice>
          )}
          {canUpdate && (
            <Notice
              tone="neutral"
              title={`Bazilion ${latest} is out.`}
              actions={
                <Button variant="primary" disabled={busy} onClick={() => setConfirming(true)}>
                  <ArrowUpCircle className="size-4" aria-hidden="true" />
                  Update now
                </Button>
              }
            >
              Updating restarts Bazilion, which takes about a minute. If {latest} does not start,{' '}
              {version} comes back by itself.
            </Notice>
          )}
        </CardBody>
      )}

      {status && (
        <CardRow className="py-4">
          <div className="min-w-0 flex-1">
            <SwitchRow
              label="Look for new releases"
              description="When it starts and once a day, Bazilion asks the npm registry which release is the newest, and says so here and at the top of every page. It installs nothing by itself."
              notes={
                status.checksFromEnvironment && (
                  <div className="text-sm text-muted-foreground">
                    Set by <code>BAZILION_UPDATE_CHECK</code> in the daemon’s environment.
                  </div>
                )
              }
              checked={status.checks}
              disabled={busy || status.checksFromEnvironment}
              onChange={(on) => void run(() => setUpdateChecks(on))}
            />
          </div>
        </CardRow>
      )}

      {status && latest && (
        <ConfirmDialog
          open={confirming}
          title={`Update Bazilion to ${latest}?`}
          confirmLabel="Update now"
          confirmVariant="primary"
          onOpenChange={setConfirming}
          onConfirm={() => startUpdate(latest)}
          description={
            <>
              <p className="m-0">
                Bazilion {version} restarts as {latest}, which takes about a minute. If {latest}{' '}
                does not start, {version} comes back by itself.
              </p>
              {status.running.turns + status.running.media > 0 && (
                <p className="m-0 mt-2">
                  It waits until {updateWaitsFor(status.running)} finished.
                </p>
              )}
              {status.running.jobs > 0 && (
                <p className="m-0 mt-2">
                  {running(
                    status.running.jobs,
                    'The background job that is running is stopped, and its Agent told',
                    'The # background jobs that are running are stopped, and their Agents told',
                  )}
                  , as at any restart.
                </p>
              )}
            </>
          }
        />
      )}
    </SetupCard>
  )
}

/** The command that updates this install, to copy into a terminal. */
function ByHand({ command }: { command: string }) {
  return (
    <p className="m-0 mt-1.5 flex flex-wrap items-center gap-2">
      <span>In a terminal:</span>
      <code className="break-all">{command}</code>
      <CopyButton value={command} ariaLabel="Copy the command" title="Copy the command" />
    </p>
  )
}

/** Whether the home, the database and what they hold are in order, and if not, what is not. */
export function HealthCard({ ok, problems }: { ok: boolean; problems: string[] }) {
  return (
    <SetupCard
      labelledBy="system-health"
      icon={<HeartPulse className="size-5" />}
      title="Health"
      description="The Bazilion home, its database and what they hold."
      action={<Chip tone={ok ? 'success' : 'warning'}>{ok ? 'Healthy' : 'Issues found'}</Chip>}
    >
      <CardBody>
        {ok ? (
          <p className="m-0 text-sm text-muted-foreground">
            Run <code>bazilion doctor</code> in a terminal for the full report.
          </p>
        ) : (
          <Notice tone="warning" title="Something in the installation is not as it should be.">
            {problems.length > 0 ? (
              <ul className="m-0 mt-1 list-disc space-y-1 pl-5">
                {problems.map((problem) => (
                  <li key={problem} className="break-words">
                    {problem}
                  </li>
                ))}
              </ul>
            ) : null}
            <p className="m-0 mt-1.5">
              {problems.some((problem) => problem.startsWith('The skill ')) && (
                <>
                  Fix or remove a broken skill under <a href="/skills">Manage → Skills</a>.{' '}
                </>
              )}
              <code>bazilion doctor</code> in a terminal gives the full report.
            </p>
          </Notice>
        )}
      </CardBody>
    </SetupCard>
  )
}

/**
 * How Agents run commands. The sandbox and the approval apply the same way to every turn: chat,
 * Telegram, schedules and inbox.
 */
export function RuntimeCard({
  shell,
  state,
}: {
  shell: HealthReport['shellSecurity']
  /** What the Commands card under Tools says is in effect. */
  state?: ServiceState | null
}) {
  return (
    <SetupCard
      labelledBy="system-runtime"
      icon={<SquareTerminal className="size-5" />}
      title="Agent runtime"
      description="How Agents run commands in every kind of turn: chat, Telegram, schedules and inbox. Unattended turns deny dangerous commands by themselves."
      action={state && <Chip tone={TONE[state.tone]}>{state.label}</Chip>}
    >
      {shell.ok ? (
        <Facts>
          <Fact label="Sandbox">
            {shell.sandboxMode === 'docker'
              ? `Docker (${shell.sandboxImage}) — bash in a network-disabled container`
              : 'Off — bash and file tools run on the host, unisolated'}
          </Fact>
          {shell.docker && (
            <Fact label="Docker" tone={shell.docker.ready ? 'success' : 'warning'}>
              {shell.docker.ready ? 'Ready' : `Unavailable — ${shell.docker.reason}`}
            </Fact>
          )}
          {shell.docker?.remediation && <Fact label="Remediation">{shell.docker.remediation}</Fact>}
          <Fact label="Dangerous-command approval">
            {shell.approvalMode === 'ask'
              ? 'On — chat can allow once; unattended turns auto-deny'
              : shell.approvalMode === 'review'
                ? 'On — a review model answers first, then you; unattended turns deny what it passes on'
                : 'Off'}
          </Fact>
        </Facts>
      ) : (
        <CardBody>
          <Notice tone="warning" role="alert" title="The command settings cannot be used.">
            {shell.error}
          </Notice>
        </CardBody>
      )}
      <CardRow className="bg-muted/50 py-3 text-sm text-muted-foreground">
        <span>
          These are set on the Commands card under{' '}
          <a href="/config/tools#tool-commands" className="font-semibold">
            Tools
          </a>
          .
        </span>
      </CardRow>
    </SetupCard>
  )
}

const SCHEDULE: Record<BackupStatus['schedule'], string> = {
  off: 'Off',
  daily: 'Every day',
  weekly: 'Every week',
}

/** An age recipient short enough for a line: its start and its end. */
export function shortRecipient(recipient: string): string {
  return recipient.length > 20 ? `${recipient.slice(0, 10)}…${recipient.slice(-6)}` : recipient
}

/**
 * A backup of everything: the archive `bazilion backup create` writes, saved by the browser
 * straight from the daemon, and the ones Bazilion makes by itself on a schedule (BAZ-117). Once an
 * age recipient is saved (Encrypt to), the download is encrypted to it by the daemon, as the
 * scheduled ones are.
 */
export function BackupCard({
  status: rendered,
  settings,
  justSaved,
  onSaved,
  onWritten,
}: {
  /** The schedule as the page was rendered with it; null when the daemon did not say. */
  status: BackupStatus | null
  /** The schedule's settings, as the daemon lists them with the tools; null as above. */
  settings: ServiceCard | null
  /** The schedule was saved a moment ago. */
  justSaved: boolean
  /** Called after a save; resolves once the page has the new state. */
  onSaved: () => Promise<void>
  /** A backup the card watched being written is there, or failed: the page says so elsewhere too. */
  onWritten: () => void
}) {
  const status = useBackupStatus(rendered, onWritten)
  const hydrated = useHydrated()
  const [last] = status?.archives ?? []
  const next = status && hydrated ? nextBackupLabel(status) : null
  const recipient = status?.recipient ?? null
  return (
    <SetupCard
      labelledBy="system-backup"
      icon={<Archive className="size-5" />}
      title="Backup"
      description="One archive of the Bazilion home: Agents, conversations, settings and credentials."
      action={
        <a
          href={recipient ? '/api/backup?encrypted=true' : '/api/backup'}
          download
          className="btn-primary no-underline"
        >
          {recipient ? (
            <Lock className="size-4" aria-hidden="true" />
          ) : (
            <Download className="size-4" aria-hidden="true" />
          )}
          {recipient ? 'Download encrypted backup' : 'Download backup'}
        </a>
      }
    >
      <CardBody>
        {recipient ? (
          <Notice tone="success">
            The download is encrypted to <code title={recipient}>{shortRecipient(recipient)}</code>,
            the age recipient saved in Encrypt to{settings ? ' below' : ''}. Only its identity opens
            it.
          </Notice>
        ) : (
          <Notice tone="warning">
            The archive is not encrypted and holds every stored credential.{' '}
            {settings
              ? 'To encrypt it, save an age recipient in Encrypt to below, or run'
              : 'For an encrypted copy run'}{' '}
            <code>bazilion backup create --recipient &lt;age1…&gt;</code>.
          </Notice>
        )}
        <p className="m-0 text-sm text-muted-foreground">
          {recipient ? (
            <>
              It is a tar.gz encrypted with age. Restore it with{' '}
              <code>bazilion backup restore --identity &lt;file&gt;</code> while the daemon is
              stopped.
            </>
          ) : (
            <>
              It is a tar.gz. Restore it with <code>bazilion backup restore</code> while the daemon
              is stopped.
            </>
          )}
        </p>
      </CardBody>
      {status && settings && (
        <>
          <GroupHeader
            title="On a schedule"
            meta="Bazilion makes the same archive by itself, into a folder you name."
            action={
              status.failure ? (
                <Chip tone="warning">Failed</Chip>
              ) : (
                <Chip tone={status.schedule === 'off' ? 'neutral' : 'success'}>
                  {SCHEDULE[status.schedule]}
                </Chip>
              )
            }
          />
          {(status.schedule !== 'off' || last) && (
            <Facts>
              <Fact label="Last backup">
                {hydrated ? lastBackupLabel(last) : '…'}
                {last && (
                  <span className="mt-0.5 block text-xs font-normal">
                    <code className="break-all">{last.file}</code>
                  </span>
                )}
              </Fact>
              {status.schedule !== 'off' && <Fact label="Next backup">{next ?? '…'}</Fact>}
              {status.archives.length > 1 && <Fact label="In the folder">{keptLabel(status)}</Fact>}
            </Facts>
          )}
          {status.failure && (
            <CardBody>
              <Notice tone="warning" role="alert" title="The last scheduled backup failed.">
                <span className="break-words">{status.failure.message}</span>
                <p className="m-0 mt-1.5">Bazilion tries again by itself.</p>
              </Notice>
            </CardBody>
          )}
          <SettingsForm card={settings} justSaved={justSaved} onSaved={onSaved} />
        </>
      )}
    </SetupCard>
  )
}

/**
 * Developer tools (BAZ-120): while on, each request Bazilion hands the model is recorded beside
 * its conversation, with what the provider read from its cache, to read under Requests to the
 * model. Saved as soon as it is switched.
 */
export function DeveloperCard({
  settings,
  onSaved,
}: {
  /** The card's settings, as the daemon lists them with the tools. */
  settings: ServiceCard
  /** Called after a save; resolves once the page has the new state. */
  onSaved: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const field = settings.fields.find((entry) => entry.envVar === RECORD_REQUESTS_SETTING)
  if (field?.input.type !== 'switch') return null
  const { on, off } = field.input
  const recording = recordsRequests([settings])

  async function turn(next: boolean) {
    setBusy(true)
    setError(null)
    try {
      await api(`/api/config/fields/${RECORD_REQUESTS_SETTING}`, {
        method: 'PUT',
        body: { value: next ? on : off },
      })
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SetupCard
      labelledBy="system-developer"
      icon={<ScanSearch className="size-5" />}
      title="Developer tools"
      description="How each conversation is sent to the model: to see why a turn was slow, or cost more than it should."
      action={
        <Chip tone={recording ? 'success' : 'neutral'}>{recording ? 'Recording' : 'Off'}</Chip>
      }
    >
      {error && (
        <CardBody>
          <Problem>{error}</Problem>
        </CardBody>
      )}
      <CardRow className="py-4">
        <div className="min-w-0 flex-1">
          <SwitchRow
            label={field.label}
            description="Keeps every request Bazilion sends the model beside its conversation, to read under Requests to the model in the conversation’s menu. It takes about as much room again as the conversations."
            notes={
              field.environment && (
                <div className="text-sm text-muted-foreground">
                  Set by <code>{RECORD_REQUESTS_SETTING}</code> in the daemon’s environment.
                </div>
              )
            }
            checked={recording}
            disabled={busy || field.environment === true}
            onChange={(next) => void turn(next)}
          />
        </div>
      </CardRow>
    </SetupCard>
  )
}
