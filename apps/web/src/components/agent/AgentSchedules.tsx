// An Agent's schedules: messages it gets at set times, as if the operator had written them, and
// what happened the last times they ran. The Agent can set its own (schedule_add); those are
// marked, and the owner changes or removes any of them. The end of each run is told to the
// owner's devices unless a schedule is quiet. Times are this computer's, where the daemon runs.

import type {
  Agent,
  AgentTrigger,
  CreateTriggerRequest,
  ListTriggersResponse,
  TriggerDispatch,
  UpdateTriggerRequest,
} from '@bazilion/api-types'
import { CalendarClock, History, Plus } from 'lucide-react'
import { type FormEvent, memo, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { useKeptList } from '../../lib/kept'
import type { Tone } from '../../lib/model-facts'
import {
  describeSchedule,
  draftOf,
  EMPTY_SCHEDULE,
  onceWords,
  REPEATS,
  type Repeat,
  type ScheduleDraft,
  type ScheduleField,
  scheduleRequest,
  WEEKDAYS,
} from '../../lib/schedules'
import { useHydrated, useResource } from '../../lib/use-resource'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { Dialog } from '../Dialog'
import { SelectField, SwitchRow, TextAreaField, TextField } from '../ui/form'
import { CardEmpty, CardList, Chip, ListRow, Notice, RowMenu, SetupCard, Switch } from '../ui/parts'

export function AgentSchedules({ agent }: { agent: Agent }) {
  const path = `/api/agents/${encodeURIComponent(agent.id)}/triggers`
  const data = useResource((signal) => api<ListTriggersResponse>(path, { signal }), [path])
  if (!data.data) {
    return data.error ? (
      <Notice role="alert" title="The schedules could not be loaded.">
        {data.error}
      </Notice>
    ) : (
      <p role="status" className="m-0 text-sm text-muted-foreground">
        Loading the schedules…
      </p>
    )
  }
  return (
    <SchedulesView
      agentId={agent.id}
      agentName={agent.name}
      {...data.data}
      onChanged={data.reload}
    />
  )
}

/** "Next run in 5 min", "Next run Mon 24 Nov, 09:00": when a schedule runs next, in words. */
export function nextRunWords(at: number, now: number): string {
  const wait = at - now
  if (wait < 60_000) return 'Next run now'
  if (wait < 3_600_000) return `Next run in ${Math.round(wait / 60_000)} min`
  return `Next run ${new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })}`
}

const RUN: Record<TriggerDispatch['status'], { label: string; tone: Tone }> = {
  pending: { label: 'Waiting for the Agent', tone: 'neutral' },
  running: { label: 'Running', tone: 'success' },
  succeeded: { label: 'Done', tone: 'success' },
  failed: { label: 'Failed', tone: 'warning' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
}

/** The schedules and their recent runs, as loaded. */
export function SchedulesView({
  agentId,
  agentName = 'The Agent',
  triggers,
  dispatches,
  nextRuns,
  schedulerOff,
  onChanged,
}: ListTriggersResponse & {
  agentId: string
  agentName?: string
  onChanged: () => Promise<void>
}) {
  const [adding, setAdding] = useState(false)
  const [changing, setChanging] = useState<AgentTrigger | null>(null)
  const [removing, setRemoving] = useState<AgentTrigger | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // Dates are written in the browser's own format, which the server cannot know.
  const hydrated = useHydrated()
  const when = (at: number) => (hydrated ? new Date(at).toLocaleString() : '')
  const clock = hydrated ? (at: number) => onceWords(at) : undefined
  const byId = new Map(triggers.map((trigger) => [trigger.id, trigger]))

  // A reload that brings a schedule again unchanged keeps it: its row is not drawn again.
  const kept = useKeptList(triggers, (trigger) => trigger.id)
  // The rows hold these for good; they act with what this render has.
  const latest = useRef({ change: (_trigger: AgentTrigger, _body: UpdateTriggerRequest) => {} })
  const actions = useMemo<ScheduleActions>(
    () => ({
      change: (trigger, body) => latest.current.change(trigger, body),
      edit: (trigger) => setChanging(trigger),
      remove: (trigger) => setRemoving(trigger),
    }),
    [],
  )

  async function change(trigger: AgentTrigger, body: UpdateTriggerRequest) {
    setBusyId(trigger.id)
    setError(null)
    try {
      await api(`/api/triggers/${encodeURIComponent(trigger.id)}`, { method: 'PATCH', body })
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusyId(null)
    }
  }

  latest.current.change = (trigger, body) => void change(trigger, body)

  return (
    <div className="grid gap-5">
      <SetupCard
        labelledBy="agent-schedules"
        icon={<CalendarClock className="size-5" />}
        title="Schedules"
        description={`Each one sends ${agentName} its message at the times it says.`}
        action={
          triggers.length > 0 && (
            <Button variant="primary" onClick={() => setAdding(true)}>
              <Plus className="size-4" aria-hidden="true" />
              Add a schedule
            </Button>
          )
        }
      >
        {error && (
          <div className="border-t border-border px-4 py-3 sm:px-5">
            <Notice role="alert" title="That did not work.">
              {error}
            </Notice>
          </div>
        )}
        {schedulerOff && triggers.length > 0 && (
          <div className="border-t border-border px-4 py-3 sm:px-5">
            <Notice title="No schedule runs on this daemon">
              It was started with <code>BAZILION_SCHEDULER=off</code>.
            </Notice>
          </div>
        )}
        {triggers.length === 0 ? (
          <CardEmpty
            icon={<CalendarClock className="size-5" />}
            title="No schedules yet"
            action={
              <Button variant="primary" onClick={() => setAdding(true)}>
                <Plus className="size-4" aria-hidden="true" />
                Add a schedule
              </Button>
            }
          >
            A schedule gives {agentName} a message at set times: a morning check, a weekly summary.
          </CardEmpty>
        ) : (
          <CardList>
            {kept.map((trigger) => (
              <ScheduleRow
                key={trigger.id}
                trigger={trigger}
                agentName={agentName}
                hydrated={hydrated}
                nextRun={nextRuns[trigger.id]}
                busy={busyId === trigger.id}
                actions={actions}
              />
            ))}
          </CardList>
        )}
      </SetupCard>

      <SetupCard
        labelledBy="agent-schedule-runs"
        icon={<History className="size-5" />}
        title="Recent runs"
        description="Each time a schedule came due, and how it went."
      >
        {dispatches.length === 0 ? (
          <CardEmpty title="Nothing has run yet">
            A schedule's first run shows here once its time comes.
          </CardEmpty>
        ) : (
          <CardList>
            {dispatches.map((dispatch) => {
              const run = RUN[dispatch.status]
              const trigger = byId.get(dispatch.triggerId)
              return (
                <ListRow
                  key={dispatch.id}
                  inline
                  title={when(dispatch.scheduledAt) || '…'}
                  chip={<Chip tone={run.tone}>{run.label}</Chip>}
                  meta={
                    <span>
                      {trigger ? describeSchedule(trigger, clock).text : 'A deleted schedule'}
                    </span>
                  }
                >
                  {dispatch.error && (
                    <p className="m-0 break-words text-sm text-danger">{dispatch.error}</p>
                  )}
                </ListRow>
              )
            })}
          </CardList>
        )}
      </SetupCard>

      {(adding || changing) && (
        <ScheduleDialog
          agentId={agentId}
          agentName={agentName}
          {...(changing ? { changing } : {})}
          onClose={() => {
            setAdding(false)
            setChanging(null)
          }}
          onSaved={async () => {
            setAdding(false)
            setChanging(null)
            await onChanged()
          }}
        />
      )}

      <ConfirmDialog
        open={removing !== null}
        title="Delete this schedule?"
        description={
          <p className="m-0">
            {removing ? describeSchedule(removing, clock).text : 'The schedule'} stops, and its run
            history goes with it. {agentName} and its conversations stay.
          </p>
        }
        confirmLabel="Delete the schedule"
        onConfirm={async () => {
          if (!removing) return
          await api(`/api/triggers/${encodeURIComponent(removing.id)}`, { method: 'DELETE' })
          await onChanged()
        }}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
      />
    </div>
  )
}

/** What a schedule being changed shows: an Agent's, or a template's (no time of its own). */
export type ChangingSchedule = Pick<
  AgentTrigger,
  'kind' | 'intervalSec' | 'cronExpr' | 'message' | 'notify'
> & { runAt?: number | null; setBy?: AgentTrigger['setBy'] }

/** A schedule as the dialog sends it: the timing only when it is new or was changed. */
export type ScheduleBody = (CreateTriggerRequest | UpdateTriggerRequest) & { notify: boolean }

/**
 * Add a schedule, or change one (`changing`), whoever set it. An Agent's by default; `save` and
 * `repeats` make it a template's (BAZ-140).
 */
export function ScheduleDialog({
  agentId,
  agentName,
  inSentence = agentName,
  changing,
  repeats = REPEATS,
  save,
  onClose,
  onSaved,
}: {
  agentId?: string
  agentName: string
  /** The name inside a sentence, when it is not a name ("each Agent"). */
  inSentence?: string
  changing?: ChangingSchedule & { id: string }
  repeats?: readonly { value: Repeat; label: string }[]
  /** Where it goes; an Agent's schedules by default. */
  save?: (body: ScheduleBody, changing: string | undefined) => Promise<void>
  onClose: () => void
  onSaved: () => Promise<void>
}) {
  const [draft, setDraft] = useState<ScheduleDraft>(() =>
    changing ? draftOf(changing) : EMPTY_SCHEDULE,
  )
  // A change sends the timing only when it was touched, so a timing the presets cannot show
  // (an interval in seconds, a one-time schedule that has run) stays as it is.
  const [timingTouched, setTimingTouched] = useState(!changing)
  const [notify, setNotify] = useState(changing?.notify ?? true)
  const [tried, setTried] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const set = <Key extends keyof ScheduleDraft>(key: Key, value: ScheduleDraft[Key]) => {
    setDraft((current) => ({ ...current, [key]: value }))
    if (key !== 'message') setTimingTouched(true)
    setError(null)
  }
  const message = draft.message.trim()
  const built = timingTouched
    ? scheduleRequest(draft)
    : message
      ? ({ request: { message }, problem: null, field: null } as const)
      : ({ request: null, problem: 'Write the message the Agent gets.', field: 'message' } as const)
  // The schedule in words as soon as it is valid, before the message is written.
  const timing = timingTouched ? scheduleRequest({ ...draft, message: message || '…' }) : null
  const preview = timing?.request ? describeSchedule(timing.request, (at) => onceWords(at)) : null
  const problemOf = (field: ScheduleField) =>
    tried && built.field === field ? built.problem : undefined

  async function submit(event: FormEvent) {
    event.preventDefault()
    setTried(true)
    if (!built.request) return
    setBusy(true)
    try {
      if (save) {
        await save({ ...built.request, notify } as ScheduleBody, changing?.id)
      } else if (changing) {
        await api(`/api/triggers/${encodeURIComponent(changing.id)}`, {
          method: 'PATCH',
          body: { ...built.request, notify } satisfies UpdateTriggerRequest,
        })
      } else {
        await api(`/api/agents/${encodeURIComponent(agentId ?? '')}/triggers`, {
          // Without a change to edit, the timing is always part of it.
          body: { ...(built.request as CreateTriggerRequest), notify },
        })
      }
      await onSaved()
    } catch (cause) {
      setError(errorMessage(cause))
      setBusy(false)
    }
  }

  return (
    <Dialog
      title={changing ? 'Change this schedule' : 'Add a schedule'}
      description={
        changing?.setBy === 'agent'
          ? `${agentName} set this schedule for itself and gets the message at these times.`
          : `${agentName} gets the message at these times, as if you had written it.`
      }
      busy={busy}
      onClose={onClose}
    >
      <form onSubmit={(event) => void submit(event)} className="grid gap-4">
        <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
          <SelectField<Repeat>
            label="Repeat"
            value={draft.repeat}
            options={repeats}
            disabled={busy}
            onChange={(value) => set('repeat', value)}
            className="max-w-none"
          />
          {draft.repeat === 'minutes' && (
            <TextField
              label="Every how many minutes"
              value={draft.minutes}
              inputMode="numeric"
              disabled={busy}
              problem={problemOf('minutes')}
              className="max-w-none"
              onChange={(value) => set('minutes', value.replace(/\D/g, ''))}
            />
          )}
          {(draft.repeat === 'daily' || draft.repeat === 'weekdays') && (
            <TextField
              label="At"
              type="time"
              value={draft.time}
              problem={problemOf('time')}
              disabled={busy}
              className="max-w-none"
              onChange={(value) => set('time', value)}
            />
          )}
          {draft.repeat === 'once' && (
            <TextField
              label="On"
              type="datetime-local"
              value={draft.at}
              problem={problemOf('at')}
              disabled={busy}
              className="max-w-none"
              onChange={(value) => set('at', value)}
            />
          )}
          {draft.repeat === 'cron' && (
            <TextField
              label="Cron expression"
              value={draft.cron}
              problem={problemOf('cron')}
              mono
              placeholder="*/15 9-17 * * 1-5"
              disabled={busy}
              className="max-w-none"
              hint="Minute, hour, day of the month, month, day of the week."
              onChange={(value) => set('cron', value)}
            />
          )}
        </div>
        {draft.repeat === 'weekly' && (
          <div className="grid items-start gap-x-3 gap-y-4 sm:grid-cols-2">
            <SelectField
              label="On"
              value={draft.day}
              options={WEEKDAYS}
              disabled={busy}
              onChange={(value) => set('day', value)}
              className="max-w-none"
            />
            <TextField
              label="At"
              type="time"
              value={draft.time}
              problem={problemOf('time')}
              disabled={busy}
              className="max-w-none"
              onChange={(value) => set('time', value)}
            />
          </div>
        )}
        <TextAreaField
          label="Message"
          value={draft.message}
          rows={3}
          disabled={busy}
          placeholder="Morning check: what is blocked, what ships today?"
          problem={problemOf('message')}
          onChange={(value) => set('message', value)}
        />
        <SwitchRow
          label="Notify my devices when it ends"
          description={`What ${inSentence} says shows on your phone or other devices, as when it answers you. Not while you are looking at Bazilion.`}
          checked={notify}
          disabled={busy}
          onChange={setNotify}
        />
        {preview && (
          <p className="m-0 text-sm text-muted-foreground">
            {preview.raw ? (
              <>
                {agentName} gets it when <code>{preview.text}</code> matches, on this computer's
                clock.
              </>
            ) : (
              <>
                {agentName} gets it: {preview.text.charAt(0).toLowerCase() + preview.text.slice(1)},
                on this computer's clock.
              </>
            )}
          </p>
        )}
        {error && (
          <Notice
            role="alert"
            title={changing ? 'The schedule was not changed.' : 'The schedule was not added.'}
          >
            {error}
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="primary" type="submit" disabled={busy}>
            {changing
              ? busy
                ? 'Saving…'
                : 'Save the schedule'
              : busy
                ? 'Adding…'
                : 'Add the schedule'}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
        </div>
      </form>
    </Dialog>
  )
}

/** What a schedule's row does; the same object for the life of the list. */
interface ScheduleActions {
  change: (trigger: AgentTrigger, body: UpdateTriggerRequest) => void
  edit: (trigger: AgentTrigger) => void
  remove: (trigger: AgentTrigger) => void
}

/** One schedule, drawn again only when it, its next run or its being busy changes. */
const ScheduleRow = memo(function ScheduleRow({
  trigger,
  agentName,
  hydrated,
  nextRun,
  busy,
  actions,
}: {
  trigger: AgentTrigger
  agentName: string
  hydrated: boolean
  nextRun: number | null | undefined
  busy: boolean
  actions: ScheduleActions
}) {
  const when = (at: number) => (hydrated ? new Date(at).toLocaleString() : '')
  const schedule = describeSchedule(trigger, hydrated ? (at: number) => onceWords(at) : undefined)
  // A one-time schedule has run once its last run is at or after its time.
  const done =
    trigger.kind === 'once' &&
    trigger.lastFiredAt !== null &&
    trigger.runAt !== null &&
    trigger.lastFiredAt >= trigger.runAt
  return (
    <ListRow
      inline
      title={
        schedule.raw ? (
          <code className="font-mono text-[0.92em]">{schedule.text}</code>
        ) : (
          schedule.text
        )
      }
      chip={
        <>
          {done ? (
            <Chip tone="neutral">Done</Chip>
          ) : trigger.enabled ? (
            <Chip tone="success">On</Chip>
          ) : (
            <Chip tone="neutral">Paused</Chip>
          )}
          {trigger.setBy === 'agent' && <Chip tone="neutral">Set by {agentName}</Chip>}
          {!trigger.notify && <Chip tone="neutral">No notification</Chip>}
        </>
      }
      meta={
        <>
          {hydrated && typeof nextRun === 'number' && (
            <span>{nextRunWords(nextRun, Date.now())}</span>
          )}
          <span>
            {trigger.lastFiredAt ? `Last ran ${when(trigger.lastFiredAt)}` : 'Has not run yet'}
          </span>
          {trigger.conversationId && <span>In the conversation it was set in</span>}
        </>
      }
      actions={
        <>
          {!done && (
            <Switch
              label={`${schedule.text}: ${trigger.enabled ? 'on' : 'paused'}`}
              checked={trigger.enabled}
              disabled={busy}
              onChange={() => actions.change(trigger, { enabled: !trigger.enabled })}
            />
          )}
          <RowMenu
            label={`More for ${schedule.text}`}
            items={[
              { label: 'Change…', onSelect: () => actions.edit(trigger) },
              {
                label: trigger.notify ? 'Stop notifying me' : 'Notify me when it ends',
                onSelect: () => actions.change(trigger, { notify: !trigger.notify }),
              },
              { label: 'Delete…', danger: true, onSelect: () => actions.remove(trigger) },
            ]}
          />
        </>
      }
    >
      <p className="m-0 whitespace-pre-wrap break-words rounded-xl bg-muted/50 px-3 py-2 text-sm text-foreground">
        {trigger.message}
      </p>
    </ListRow>
  )
})
