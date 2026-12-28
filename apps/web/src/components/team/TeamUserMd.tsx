import type { SetTeamReadsAboutYouRequest, SetTeamUserMdRequest, Team } from '@bazilion/api-types'
import { Link, useRouter } from '@tanstack/react-router'
import { UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { api } from '../../lib/api'
import { NotesEditor } from '../NotesEditor'
import { SwitchRow } from '../ui/form'

/**
 * What a Team's Agents are told about the operator: About you, which every Team shares (unless
 * this Team leaves it out), and the Team's own notes, edited here.
 */
export function TeamUserMd({ team }: { team: Team }) {
  const router = useRouter()
  const path = `/api/teams/${encodeURIComponent(team.id)}`
  const [reads, setReads] = useState(team.readsAboutYou)
  // What the switch read when the card was last saved.
  const [savedReads, setSavedReads] = useState(team.readsAboutYou)
  // biome-ignore lint/correctness/useExhaustiveDependencies: another Team, another switch.
  useEffect(() => {
    setReads(team.readsAboutYou)
    setSavedReads(team.readsAboutYou)
  }, [team.id])

  return (
    <NotesEditor
      labelledBy="team-user-md"
      icon={<UserRound className="size-5" />}
      title="About you in this Team"
      description="Your role here and what this Team is for. Its Agents add to it as they learn about you."
      name="this Team’s notes"
      fieldLabel="This Team’s notes"
      placeholder={'I am the editor here.\n\nWe ship version 2 on Friday.'}
      savedText="Saved. Members read it from their next turn."
      source={team.id}
      load={async () => {
        // The page's copy of the Team may be older than a change made elsewhere (the CLI).
        const fresh = await api<Team>(path)
        setReads(fresh.readsAboutYou)
        setSavedReads(fresh.readsAboutYou)
        return fresh.userMd
      }}
      save={async (userMd, expected) => {
        const body: SetTeamUserMdRequest = { userMd, expected }
        await api(`${path}/user-md`, { method: 'PUT', body })
        await router.invalidate({ sync: true })
      }}
      changedCode="user_md_changed"
      settings={{
        dirty: reads !== savedReads,
        save: async () => {
          const body: SetTeamReadsAboutYouRequest = { reads }
          await api(`${path}/about-you`, { method: 'PUT', body })
          setSavedReads(reads)
          await router.invalidate({ sync: true })
        },
        controls: (
          <SwitchRow
            label="Read About you"
            description={
              <>
                Its Agents are also told{' '}
                <Link
                  to="/config/you"
                  search={{ open: 'about-you' }}
                  className="underline underline-offset-2"
                >
                  About you
                </Link>
                , which every Team shares. Turn it off for a Team that works for someone else: its
                Agents are then told only what is written here.
              </>
            }
            checked={reads}
            onChange={setReads}
          />
        ),
      }}
    />
  )
}
