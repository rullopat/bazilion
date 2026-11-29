// What every page says about an update (BAZ-113): that Bazilion is updating, while it is away;
// that it waits for running turns; and how the last update went, until that is dismissed. The
// newer release itself is announced in the header and on Setup → System.

import { ArrowUpCircle, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { errorMessage } from '../lib/api'
import { useServerUpdated } from '../lib/build'
import { cancelUpdate, dismissUpdateOutcome, useUpdateStore } from '../lib/update'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { Waiting } from './ui/parts'

function turns(count: number): string {
  return count === 1 ? 'the turn that is running has' : `the ${count} turns that are running have`
}

export function UpdateNotices() {
  const { status, following, away } = useUpdateStore()
  const reloadOffered = useServerUpdated()
  const [error, setError] = useState<string | null>(null)

  const run = (action: () => Promise<void>) => {
    setError(null)
    action().catch((cause) => setError(errorMessage(cause)))
  }

  // Bazilion is away, or about to be: nothing on the page would work, so the page says why.
  if (following && (away || status?.phase === 'restarting')) {
    return (
      <Dialog
        busy
        onClose={() => {}}
        title={`Updating Bazilion to ${following}`}
        description="Bazilion is installing the release and starting again. This takes about a minute, and this page comes back by itself."
        className="max-w-md"
      >
        <Waiting>Updating…</Waiting>
      </Dialog>
    )
  }

  const last = status?.last
  const waiting = status?.phase === 'waiting'
  // A page of the release before offers Reload (UpdatedNotice), which says the same.
  const outcome = last && !(last.ok && reloadOffered) ? last : null
  if (!waiting && !outcome) return null

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-40 flex justify-center px-3">
      <div
        role="status"
        className="pointer-events-auto flex max-w-2xl flex-wrap items-center gap-3 rounded-2xl border border-sapphire-light bg-snow px-4 py-2.5 text-sm text-chocolate shadow-baziu-lg"
      >
        {waiting ? (
          <>
            <ArrowUpCircle className="size-4 shrink-0 text-sapphire" aria-hidden="true" />
            <span className="min-w-0 flex-1 basis-56">
              Bazilion updates to {status.target} once {turns(status.running.turns)} finished.
            </span>
            <Button variant="ghost" onClick={() => run(cancelUpdate)}>
              Do not update
            </Button>
          </>
        ) : outcome ? (
          <>
            {outcome.ok ? (
              <ArrowUpCircle className="size-4 shrink-0 text-sapphire" aria-hidden="true" />
            ) : (
              <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1 basis-56">{outcome.message}</span>
            {outcome.ok ? (
              <a href={status?.whatsNew} target="_blank" rel="noreferrer" className="font-semibold">
                What’s new
              </a>
            ) : (
              <a href="/config/system#system-version" className="font-semibold">
                What it said
              </a>
            )}
            <Button variant="ghost" onClick={() => run(dismissUpdateOutcome)}>
              Dismiss
            </Button>
          </>
        ) : null}
        {error && (
          <span role="alert" className="basis-full text-danger">
            {error}
          </span>
        )}
      </div>
    </div>
  )
}
