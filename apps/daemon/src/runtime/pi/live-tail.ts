// What a running turn has on its way that no saved message holds yet: the reply being written,
// the steps running and what each has printed so far, the steps that ended and whose result is
// not saved yet, what the owner told it that the Agent has not read yet, and what its model is
// at while a reply is on its way (BAZ-164). A reader that joins the turn (BAZ-160) is given the
// conversation as it is saved and this, and then holds what the turn's own client holds.

import type { SessionEvent } from '@bazilion/api-types'

type Call = Extract<SessionEvent, { type: 'tool_call' }>
type Progress = Extract<SessionEvent, { type: 'tool_progress' }>
type Ended = Extract<SessionEvent, { type: 'tool_result' | 'tool_error' }>
type Told = Extract<SessionEvent, { type: 'told' }>
type AtModel = Extract<SessionEvent, { type: 'model' }>

export interface LiveTail {
  /** Follow the turn's events, in the order its client is sent them. */
  see(event: SessionEvent): void
  /** A reply starts: what an attempt before it wrote without being saved is gone. */
  replyStarts(): void
  /** A step's result is in a saved message from now on. */
  resultSaved(id: string): void
  /**
   * What is on its way now, as events a reader applies after the saved messages. With `calls`,
   * for a reader that holds no saved message: the call of each step that runs too, which is
   * otherwise in the saved reply that made it.
   */
  events(options?: { calls?: boolean }): SessionEvent[]
}

export function liveTail(): LiveTail {
  // The text of the reply being written: its message is saved when it ends.
  let writing = ''
  // Each step that runs, with its latest output: its call is saved with the reply that made it.
  const running = new Map<string, { call: Call; progress: Progress | null }>()
  // The steps that ended and whose result is not saved yet: Pi saves the results of calls made
  // side by side once the last of them has ended, and a reader that joins meanwhile would see
  // an ended step run on.
  const ended = new Map<string, Ended>()
  // Told to the turn, and not with the Agent yet.
  const told = new Map<string, Told>()
  let summarizing = false
  // What the model is at, from the moment it is asked until its reply has ended.
  let model: AtModel | null = null
  return {
    see(event) {
      switch (event.type) {
        case 'model':
          model = event
          break
        case 'assistant_delta':
          writing += event.delta
          break
        case 'assistant_message':
        case 'error':
          writing = ''
          model = null
          break
        case 'tool_call':
          // Calls come with the end of the reply that made them, after its text.
          writing = ''
          model = null
          running.set(event.id, { call: event, progress: null })
          break
        case 'tool_progress': {
          const step = running.get(event.id)
          if (step) step.progress = event
          break
        }
        case 'tool_result':
        case 'tool_error':
          if (running.delete(event.id)) ended.set(event.id, event)
          break
        case 'compaction':
          summarizing = event.state === 'running'
          break
        case 'told':
          told.set(event.id, event)
          break
        case 'user_message':
          if (event.told) told.delete(event.told)
          break
      }
    },
    replyStarts() {
      writing = ''
    },
    resultSaved(id) {
      ended.delete(id)
    },
    events(options = {}) {
      const events: SessionEvent[] = [...told.values(), ...ended.values()]
      for (const step of running.values()) {
        if (options.calls) events.push(step.call)
        if (step.progress) events.push(step.progress)
      }
      if (summarizing) events.push({ type: 'compaction', state: 'running' })
      if (model) events.push(model)
      if (writing) events.push({ type: 'assistant_delta', delta: writing })
      return events
    },
  }
}
