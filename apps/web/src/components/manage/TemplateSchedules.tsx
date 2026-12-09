// The schedules an Agent template gives every Agent spawned from it (BAZ-140): each new Agent gets
// a copy as one of its own, set by you. They repeat; a one-time schedule is tied to its date.

import type {
  CreateTemplateScheduleRequest,
  TemplateSchedule,
  UpdateTemplateScheduleRequest,
} from '@bazilion/api-types'
import { CalendarClock, Plus } from 'lucide-react'
import { memo, useMemo, useRef, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { describeSchedule, REPEATING } from '../../lib/schedules'
import { ScheduleDialog } from '../agent/AgentSchedules'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { CardEmpty, CardList, Chip, ListRow, Notice, RowMenu, SetupCard, Switch } from '../ui/parts'

const schedulePath = (id: string) => `/api/template-schedules/${encodeURIComponent(id)}`

interface Actions {
  change: (schedule: TemplateSchedule, body: UpdateTemplateScheduleRequest) => void
  edit: (schedule: TemplateSchedule) => void
  remove: (schedule: TemplateSchedule) => void
}

export function TemplateSchedulesCard({
  profileId,
  schedules,
  onChanged,
}: {
  profileId: string
  schedules: readonly TemplateSchedule[]
  /** Resolves once the page has the template's schedules again. */
  onChanged: () => Promise<void>
}) {
  const [adding, setAdding] = useState(false)
  const [changing, setChanging] = useState<TemplateSchedule | null>(null)
  const [removing, setRemoving] = useState<TemplateSchedule | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // The rows hold these for good; they act with what this render has.
  const latest = useRef({ change: (_: TemplateSchedule, __: UpdateTemplateScheduleRequest) => {} })
  const actions = useMemo<Actions>(
    () => ({
      change: (schedule, body) => latest.current.change(schedule, body),
      edit: (schedule) => setChanging(schedule),
      remove: (schedule) => setRemoving(schedule),
    }),
    [],
  )

  async function change(schedule: TemplateSchedule, body: UpdateTemplateScheduleRequest) {
    setBusyId(schedule.id)
    setError(null)
    try {
      await api(schedulePath(schedule.id), { method: 'PATCH', body })
      await onChanged()
    } catch (cause) {
      setError(errorMessage(cause))
    } finally {
      setBusyId(null)
    }
  }
  latest.current.change = (schedule, body) => void change(schedule, body)

  const add = (
    <Button variant="primary" onClick={() => setAdding(true)}>
      <Plus className="size-4" aria-hidden="true" />
      Add a schedule
    </Button>
  )

  return (
    <SetupCard
      labelledBy="template-schedules"
      icon={<CalendarClock className="size-5" />}
      title="Schedules"
      description="Every Agent spawned from this template starts with these, as schedules of its own."
      action={schedules.length > 0 && add}
    >
      {error && (
        <div className="border-t border-border px-4 py-3 sm:px-5">
          <Notice role="alert" title="That did not work.">
            {error}
          </Notice>
        </div>
      )}
      {schedules.length === 0 ? (
        <CardEmpty icon={<CalendarClock className="size-5" />} title="No schedules" action={add}>
          A schedule gives each new Agent a message at set times: a morning check, a weekly summary.
          Agents already spawned keep their own.
        </CardEmpty>
      ) : (
        <CardList>
          {schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              schedule={schedule}
              busy={busyId === schedule.id}
              actions={actions}
            />
          ))}
        </CardList>
      )}

      {(adding || changing) && (
        <ScheduleDialog
          agentName="Each Agent"
          inSentence="each Agent"
          repeats={REPEATING}
          {...(changing ? { changing } : {})}
          save={async (body, id) => {
            if (id) await api(schedulePath(id), { method: 'PATCH', body })
            else
              await api(`/api/profiles/${encodeURIComponent(profileId)}/schedules`, {
                body: body as CreateTemplateScheduleRequest,
              })
          }}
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
            {removing ? describeSchedule(removing).text : 'The schedule'} leaves the template.
            Agents already spawned from it keep theirs.
          </p>
        }
        confirmLabel="Delete the schedule"
        onConfirm={async () => {
          if (!removing) return
          await api(schedulePath(removing.id), { method: 'DELETE' })
          await onChanged()
        }}
        onOpenChange={(open) => {
          if (!open) setRemoving(null)
        }}
      />
    </SetupCard>
  )
}

/** One schedule, drawn again only when it or its being busy changes. */
const ScheduleRow = memo(function ScheduleRow({
  schedule,
  busy,
  actions,
}: {
  schedule: TemplateSchedule
  busy: boolean
  actions: Actions
}) {
  const words = describeSchedule(schedule)
  return (
    <ListRow
      inline
      title={words.raw ? <code className="font-mono text-[0.92em]">{words.text}</code> : words.text}
      chip={
        <>
          {schedule.enabled ? (
            <Chip tone="success">On</Chip>
          ) : (
            <Chip tone="neutral">Starts paused</Chip>
          )}
          {!schedule.notify && <Chip tone="neutral">No notification</Chip>}
        </>
      }
      actions={
        <>
          <Switch
            label={`${words.text}: ${schedule.enabled ? 'on' : 'starts paused'}`}
            checked={schedule.enabled}
            disabled={busy}
            onChange={() => actions.change(schedule, { enabled: !schedule.enabled })}
          />
          <RowMenu
            label={`More for ${words.text}`}
            items={[
              { label: 'Change…', onSelect: () => actions.edit(schedule) },
              {
                label: schedule.notify ? 'Stop notifying me' : 'Notify me when it ends',
                onSelect: () => actions.change(schedule, { notify: !schedule.notify }),
              },
              { label: 'Delete…', danger: true, onSelect: () => actions.remove(schedule) },
            ]}
          />
        </>
      }
    >
      <p className="m-0 whitespace-pre-wrap break-words rounded-xl bg-muted/50 px-3 py-2 text-sm text-foreground">
        {schedule.message}
      </p>
    </ListRow>
  )
})
