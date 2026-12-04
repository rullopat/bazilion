// One pair of actors on a Team's map (two Agents, or an Agent and the other Teams): each direction
// as a switch, and both cut at once. The Connections view and the Team template editor show it.

import { ArrowRight } from 'lucide-react'
import { endpointLabel, hasEdge, OUTSIDE, type PolicyDocument } from '../../lib/team-policy'
import { Button } from '../Button'

/** One direction between two actors, as a switch. */
export function Direction({
  document,
  from,
  to,
  onToggle,
}: {
  document: PolicyDocument
  from: string
  to: string
  onToggle: (from: string, to: string, allowed: boolean) => void
}) {
  const allowed = hasEdge(document, from, to)
  // In an open Team teammates need no connection to message each other.
  const implied = document.mode === 'open' && from !== OUTSIDE && to !== OUTSIDE
  return (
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
        <span className="min-w-0 truncate font-semibold text-foreground">
          {endpointLabel(document, from)}
        </span>
        <ArrowRight className="size-3.5 shrink-0 text-mocha" aria-hidden="true" />
        <span className="min-w-0 truncate font-semibold text-foreground">
          {endpointLabel(document, to)}
        </span>
      </span>
      <span
        className={`shrink-0 text-xs font-semibold ${allowed ? 'text-accent-foreground' : 'text-muted-foreground'}`}
      >
        {allowed ? 'Connected' : implied ? 'No connection needed' : 'Not connected'}
      </span>
    </button>
  )
}

export function PairInspector({
  document,
  pair: [a, b],
  onToggle,
  onClear,
}: {
  document: PolicyDocument
  pair: [string, string]
  onToggle: (from: string, to: string, allowed: boolean) => void
  onClear: () => void
}) {
  const connected = hasEdge(document, a, b) || hasEdge(document, b, a)
  return (
    <div>
      <h2 className="m-0 font-body text-sm font-semibold text-foreground">
        {endpointLabel(document, a)} and {endpointLabel(document, b)}
      </h2>
      <p className="m-0 mt-1 text-xs leading-relaxed text-mocha">
        Each direction is its own connection.
        {a === OUTSIDE || b === OUTSIDE
          ? ' Reaching another Team also needs that Team to connect its Agent to “Other Teams”.'
          : ''}
      </p>
      <div className="mt-3 space-y-1.5">
        <Direction document={document} from={a} to={b} onToggle={onToggle} />
        <Direction document={document} from={b} to={a} onToggle={onToggle} />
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
