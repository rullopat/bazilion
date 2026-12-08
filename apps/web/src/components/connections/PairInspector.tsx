// One pair of actors on a Team's map (two Agents, or an Agent and the other Teams): each direction
// as a switch, with a tick that leaves its sender answers only, and both cut at once. The
// Connections view and the Team template editor show it.

import { ArrowRight } from 'lucide-react'
import {
  endpointLabel,
  hasEdge,
  needsNoConnection,
  nothingToAnswer,
  OUTSIDE,
  onlyAnswersLabel,
  type PolicyDocument,
  reachOf,
} from '../../lib/team-policy'
import { Button } from '../Button'
import { CheckboxRow } from '../ui/form'

/** What changes one direction: connected or not, and for answers only or for any message. */
export interface DirectionActions {
  onToggle: (from: string, to: string, allowed: boolean) => void
  onAnswersOnly: (from: string, to: string, only: boolean) => void
}

/**
 * One direction between two actors: a switch, and where a message can go (along a connection, or
 * between teammates of an open Team, who need none) a tick that leaves its sender answers only.
 */
export function Direction({
  document,
  from,
  to,
  onToggle,
  onAnswersOnly,
}: {
  document: PolicyDocument
  from: string
  to: string
} & DirectionActions) {
  const reach = reachOf(document, from, to)
  const allowed = reach !== 'none'
  // In an open Team teammates need no connection to message each other.
  const implied = needsNoConnection(document, from, to)
  const sender = endpointLabel(document, from)
  const receiver = endpointLabel(document, to)
  return (
    <div>
      <button
        type="button"
        role="switch"
        aria-checked={allowed}
        onClick={() => onToggle(from, to, !allowed)}
        className={`unstyled flex min-h-10 w-full items-center gap-2 rounded-[10px] border px-2.5 py-1.5 text-left text-sm ${
          allowed ? 'border-primary/30 bg-accent/60' : 'border-border bg-card hover:bg-muted'
        }`}
      >
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <span className="min-w-0 truncate font-semibold text-foreground">{sender}</span>
          <ArrowRight className="size-3.5 shrink-0 text-mocha" aria-hidden="true" />
          <span className="min-w-0 truncate font-semibold text-foreground">{receiver}</span>
        </span>
        <span
          className={`shrink-0 text-xs font-semibold ${allowed ? 'text-accent-foreground' : 'text-muted-foreground'}`}
        >
          {reach === 'answer'
            ? 'Answers only'
            : allowed
              ? 'Connected'
              : implied
                ? 'No connection needed'
                : 'Not connected'}
        </span>
      </button>
      {(allowed || implied) && (
        <div className="mt-1.5 px-2.5">
          <CheckboxRow
            label={onlyAnswersLabel(sender, receiver)}
            checked={reach === 'answer'}
            onChange={(only) => onAnswersOnly(from, to, only)}
          />
          {reach === 'answer' && (
            <p className="m-0 mt-1 text-xs leading-relaxed text-mocha">
              One message for each message {receiver} sent, and none first.
              {nothingToAnswer(document, from, to)
                ? ` ${receiver} cannot write to ${sender} yet, so there is nothing to answer: connect that direction for any message.`
                : ''}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

export function PairInspector({
  document,
  pair: [a, b],
  onToggle,
  onAnswersOnly,
  onClear,
}: {
  document: PolicyDocument
  pair: [string, string]
  onClear: () => void
} & DirectionActions) {
  const connected = hasEdge(document, a, b) || hasEdge(document, b, a)
  return (
    <div>
      <h2 className="m-0 font-body text-sm font-semibold text-foreground">
        {endpointLabel(document, a)} and {endpointLabel(document, b)}
      </h2>
      <p className="m-0 mt-1 text-xs leading-relaxed text-mocha">
        Each direction is its own connection, for any message or for answers only.
        {a === OUTSIDE || b === OUTSIDE
          ? ' Reaching another Team also needs that Team to connect its Agent to “Other Teams”.'
          : ''}
      </p>
      <div className="mt-3 space-y-1.5">
        <Direction
          document={document}
          from={a}
          to={b}
          onToggle={onToggle}
          onAnswersOnly={onAnswersOnly}
        />
        <Direction
          document={document}
          from={b}
          to={a}
          onToggle={onToggle}
          onAnswersOnly={onAnswersOnly}
        />
      </div>
      {connected && (
        <div className="mt-2.5">
          <Button
            variant="danger"
            className="min-h-8 px-3 py-1 text-xs"
            onClick={() => {
              onToggle(a, b, false)
              onToggle(b, a, false)
              onClear()
            }}
          >
            Disconnect both ways
          </Button>
        </div>
      )}
    </div>
  )
}
