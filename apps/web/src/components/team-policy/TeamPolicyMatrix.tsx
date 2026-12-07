import { Check, Minus, Reply, X } from 'lucide-react'
import { memo, useMemo, useRef } from 'react'
import { labelAmong, OUTSIDE, type PolicyDocument, reachOf } from '../../lib/team-policy'

interface TeamPolicyMatrixProps {
  document: PolicyDocument
  selectedId: string | null
  onSelect: (id: string | null) => void
  onToggle: (from: string, to: string, allowed: boolean) => void
}

export function TeamPolicyMatrix({
  document,
  selectedId,
  onSelect,
  onToggle,
}: TeamPolicyMatrixProps) {
  const actors = useMemo(
    () => [...document.members.map((member) => member.key), OUTSIDE],
    [document.members],
  )
  const members = document.members
  const names = useMemo(
    () => new Map(actors.map((key) => [key, labelAmong(members, key)])),
    [actors, members],
  )
  // The cells hold these for good; they act with what this render has.
  const latest = useRef({ onSelect, onToggle })
  latest.current = { onSelect, onToggle }
  const actions = useMemo(
    () => ({
      select: (id: string) => latest.current.onSelect(id),
      toggle: (from: string, to: string, allowed: boolean) =>
        latest.current.onToggle(from, to, allowed),
    }),
    [],
  )

  return (
    <div className="h-full min-h-[420px] overflow-auto bg-ivory p-4 sm:p-6">
      <div className="mb-4">
        <h2 className="m-0 font-body text-base font-semibold text-chocolate">
          Who may message whom
        </h2>
        <p className="mt-1 text-xs text-mocha-light">
          Rows send; columns receive. Every cell edits the same connections as the map, and what a
          connection allows (any message, or answers only) is set beside the table.
        </p>
      </div>
      <table className="m-0 min-w-[620px] table-fixed overflow-visible rounded-md text-xs">
        <thead>
          <tr>
            <th className="sticky left-0 z-20 w-40 bg-ivory">from / to</th>
            {actors.map((target) => (
              <th key={target} className="w-24 max-w-24 text-center normal-case tracking-normal">
                <button
                  type="button"
                  onClick={() => actions.select(target)}
                  className={`w-full truncate rounded-sm px-1 py-1 hover:bg-sapphire-glow ${
                    selectedId === target ? 'text-sapphire' : 'text-mocha'
                  }`}
                  title={names.get(target)}
                >
                  {names.get(target)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {actors.map((source) => (
            <MatrixRow
              key={source}
              source={source}
              actors={actors}
              names={names}
              allowed={actors
                .filter((target) => reachOf(document, source, target) === 'message')
                .join('\n')}
              answering={actors
                .filter((target) => reachOf(document, source, target) === 'answer')
                .join('\n')}
              selected={selectedId === source}
              actions={actions}
            />
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * One sender's row, drawn again only when what it may send, its name or its being selected
 * changes: one cell toggled draws its own row, not the whole table.
 */
const MatrixRow = memo(function MatrixRow({
  source,
  actors,
  names,
  allowed: allowedList,
  answering: answeringList,
  selected,
  actions,
}: {
  source: string
  actors: readonly string[]
  names: ReadonlyMap<string, string>
  /** The receivers this row may message, one per line. */
  allowed: string
  /** The receivers this row may only answer, one per line. */
  answering: string
  selected: boolean
  actions: {
    select: (id: string) => void
    toggle: (from: string, to: string, allowed: boolean) => void
  }
}) {
  const answers = new Set(answeringList.split('\n'))
  const allowedTo = new Set([...allowedList.split('\n'), ...answers])
  const name = names.get(source) ?? source
  return (
    <tr>
      <th className="sticky left-0 z-10 max-w-40 bg-snow normal-case tracking-normal">
        <button
          type="button"
          onClick={() => actions.select(source)}
          className={`w-full truncate rounded-sm px-1 py-1 text-left hover:bg-sapphire-glow ${
            selected ? 'text-sapphire' : 'text-mocha'
          }`}
          title={name}
        >
          {name}
        </button>
      </th>
      {actors.map((target) => {
        const allowed = allowedTo.has(target)
        const only = answers.has(target)
        const label = `${name} to ${names.get(target) ?? target}`
        return (
          <td key={target} className="h-14 p-1 text-center">
            {source !== target ? (
              <button
                type="button"
                onClick={() => actions.toggle(source, target, !allowed)}
                aria-pressed={allowed}
                aria-label={`${allowed ? 'Deny' : 'Allow'} ${label}${only ? ', answers only' : ''}`}
                title={`${only ? 'Answers only' : allowed ? 'Allowed' : 'Not allowed'}: ${label}`}
                className={`mx-auto flex h-9 w-9 items-center justify-center rounded-md border transition-colors ${
                  only
                    ? 'border-sapphire bg-sapphire-glow text-sapphire hover:bg-frost'
                    : allowed
                      ? 'border-sapphire bg-sapphire text-snow hover:bg-sapphire-deep'
                      : 'border-frost bg-ivory text-mocha-light hover:border-rose-baziu hover:text-rose-baziu'
                }`}
              >
                {only ? (
                  <Reply className="h-4 w-4" />
                ) : allowed ? (
                  <Check className="h-4 w-4" />
                ) : (
                  <X className="h-4 w-4" />
                )}
              </button>
            ) : (
              <span className="mx-auto flex h-9 w-9 items-center justify-center text-mocha-light">
                <Minus className="h-4 w-4" />
              </span>
            )}
          </td>
        )
      })}
    </tr>
  )
})
