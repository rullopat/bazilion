import { type ContextUse, formatTokens } from '@bazilion/api-types'
import { cn } from '../../lib/utils'

/** What the meter says: `41k / 272k`, `272k window` before the first reply, or null. */
export function windowLabel(context: ContextUse | null): string | null {
  if (!context) return null
  const { tokens, window } = context
  if (tokens === null) return window ? `${formatTokens(window)} window` : null
  return window ? `${formatTokens(tokens)} / ${formatTokens(window)}` : formatTokens(tokens)
}

/**
 * How full the model's window is with this conversation: what the model read for its last reply.
 * Unknown after a compaction until the next reply; nothing when the model's window is unknown too.
 * It sits beside the message box, its figures over its bar, which is as wide as they are: the
 * row's width is the box's to write in. Its figures are never cut short.
 */
export function WindowMeter({
  context,
  className,
}: {
  context: ContextUse | null
  className?: string
}) {
  const label = windowLabel(context)
  if (!context || !label) return null
  const { tokens, window } = context
  const share = tokens !== null && window ? Math.min(1, tokens / window) : null
  const title =
    share === null
      ? 'The size of this conversation shows after the next reply. Near the end of the window, older messages are summarized to make room.'
      : `This conversation fills ${Math.round(share * 100)}% of the model's window. Near the end, older messages are summarized to make room.`
  return (
    <span
      title={title}
      className={cn('inline-flex shrink-0 flex-col gap-1 whitespace-nowrap', className)}
      {...(share === null
        ? {}
        : {
            role: 'meter',
            'aria-label': 'Conversation size',
            'aria-valuemin': 0,
            'aria-valuemax': 100,
            'aria-valuenow': Math.round(share * 100),
            'aria-valuetext': `${label} tokens`,
          })}
    >
      <span className="font-mono leading-none">{label}</span>
      {share !== null && (
        <span className="h-1 shrink-0 overflow-hidden rounded-full bg-frost" aria-hidden="true">
          <span
            className={`block h-full rounded-full ${share >= 0.8 ? 'bg-warning' : 'bg-sapphire'}`}
            style={{ width: `${Math.max(4, share * 100)}%` }}
          />
        </span>
      )}
    </span>
  )
}
