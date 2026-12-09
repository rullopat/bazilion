// The repeating schedules an Agent template gives every Agent it spawns (BAZ-140).

import { randomUUID } from 'node:crypto'
import type {
  RepeatingTriggerKind,
  TemplateSchedule,
  TriggerKind,
  TriggerTiming,
} from '@bazilion/api-types'
import type { BazilionDb } from '../db/client.ts'

/** A timing a template's schedule can have: one that repeats. */
export type RepeatingTiming = Exclude<TriggerTiming, { kind: 'once' }>

interface RawTemplateTrigger {
  id: string
  profile_id: string
  kind: string
  interval_sec: number | null
  cron_expr: string | null
  message: string
  enabled: number
  notify: number
  created_at: number
}

function toSchedule(r: RawTemplateTrigger): TemplateSchedule {
  return {
    id: r.id,
    profileId: r.profile_id,
    kind: r.kind as RepeatingTriggerKind,
    intervalSec: r.interval_sec,
    cronExpr: r.cron_expr,
    message: r.message,
    enabled: r.enabled === 1,
    notify: r.notify === 1,
    createdAt: r.created_at,
  }
}

/** A repeating schedule's timing (a template's, or an Agent's), as its kind says. */
export function timingOf(schedule: {
  kind: TriggerKind
  intervalSec: number | null
  cronExpr: string | null
}): RepeatingTiming {
  if (schedule.kind === 'interval' && schedule.intervalSec !== null)
    return { kind: 'interval', intervalSec: schedule.intervalSec }
  if (schedule.kind === 'cron' && schedule.cronExpr !== null)
    return { kind: 'cron', cronExpr: schedule.cronExpr }
  throw new Error(`a ${schedule.kind} schedule has no repeating timing`)
}

/** A schedule as a template holds it, its timing already checked. */
export type TemplateScheduleFields = {
  message: string
  enabled?: boolean
  notify?: boolean
} & RepeatingTiming

export type InsertTemplateScheduleInput = { profileId: string } & TemplateScheduleFields

export function insert(db: BazilionDb, input: InsertTemplateScheduleInput): TemplateSchedule {
  const id = randomUUID()
  db.raw.run(
    `INSERT INTO profile_triggers
       (id, profile_id, kind, interval_sec, cron_expr, message, enabled, notify, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      input.profileId,
      input.kind,
      input.kind === 'interval' ? input.intervalSec : null,
      input.kind === 'cron' ? input.cronExpr : null,
      input.message,
      input.enabled === false ? 0 : 1,
      input.notify === false ? 0 : 1,
      Date.now(),
    ],
  )
  return get(db, id) as TemplateSchedule
}

export function get(db: BazilionDb, id: string): TemplateSchedule | null {
  const row = db.raw
    .query<RawTemplateTrigger, [string]>('SELECT * FROM profile_triggers WHERE id = ?')
    .get(id)
  return row ? toSchedule(row) : null
}

export function listForProfile(db: BazilionDb, profileId: string): TemplateSchedule[] {
  return db.raw
    .query<RawTemplateTrigger, [string]>(
      // In the order they were written, also several in the same millisecond.
      'SELECT * FROM profile_triggers WHERE profile_id = ? ORDER BY created_at ASC, rowid ASC',
    )
    .all(profileId)
    .map(toSchedule)
}

export function setTiming(db: BazilionDb, id: string, timing: RepeatingTiming): void {
  db.raw.run('UPDATE profile_triggers SET kind = ?, interval_sec = ?, cron_expr = ? WHERE id = ?', [
    timing.kind,
    timing.kind === 'interval' ? timing.intervalSec : null,
    timing.kind === 'cron' ? timing.cronExpr : null,
    id,
  ])
}

export function setMessage(db: BazilionDb, id: string, message: string): void {
  db.raw.run('UPDATE profile_triggers SET message = ? WHERE id = ?', [message, id])
}

export function setEnabled(db: BazilionDb, id: string, enabled: boolean): void {
  db.raw.run('UPDATE profile_triggers SET enabled = ? WHERE id = ?', [enabled ? 1 : 0, id])
}

export function setNotify(db: BazilionDb, id: string, notify: boolean): void {
  db.raw.run('UPDATE profile_triggers SET notify = ? WHERE id = ?', [notify ? 1 : 0, id])
}

export function remove(db: BazilionDb, id: string): void {
  db.raw.run('DELETE FROM profile_triggers WHERE id = ?', [id])
}
