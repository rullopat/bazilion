import type { AboutYou, SetAboutYouRequest, Team } from '@bazilion/api-types'
import { ApiClientError } from '@bazilion/client'
import { createFileRoute, Link } from '@tanstack/react-router'
import { createServerFn } from '@tanstack/react-start'
import { UserRound, UsersRound } from 'lucide-react'
import { ConfigPage } from '../../components/ConfigPage'
import { NotesEditor } from '../../components/NotesEditor'
import { CardEmpty, CardList, Chip, ListRow, SetupCard } from '../../components/ui/parts'
import { api } from '../../lib/api'
import { daemonClient } from '../../lib/daemon-client'

// Before first run is settled the daemon answers only what Setup needs, and there are no Teams to
// list: the page is then the text alone.
const fetchTeams = createServerFn({ method: 'GET' }).handler(() =>
  daemonClient()
    .get<Team[]>('/api/teams')
    .catch((error: unknown) => {
      if (error instanceof ApiClientError && error.status === 409) return null
      throw error
    }),
)

export const Route = createFileRoute('/config/about-you')({
  loader: () => fetchTeams(),
  component: AboutYouPage,
})

function AboutYouPage() {
  const teams = Route.useLoaderData()
  return (
    <ConfigPage
      title="About you"
      description="What your Agents are told about you in every Team: who you are and how you like to work. Each Team adds its own notes."
    >
      <NotesEditor
        labelledBy="about-you"
        icon={<UserRound className="size-5" />}
        title="About you"
        description="Written once, read by the Agents of every Team on every turn. They add to it as they learn about you."
        name="About you"
        fieldLabel="About you"
        placeholder={
          '# About me\n\nI am Lena. I run a small note-taking app, from Lisbon (WET).\n\n# How I like to work\n\nShort answers. Ask before spending money.'
        }
        savedText="Saved. Agents read it from their next turn."
        source="about-you"
        load={async () => (await api<AboutYou>('/api/about-you')).text}
        save={async (text, expected) => {
          const body: SetAboutYouRequest = { text, expected }
          await api('/api/about-you', { method: 'PUT', body })
        }}
        changedCode="about_you_changed"
      />
      {teams && (
        <SetupCard
          labelledBy="about-you-teams"
          icon={<UsersRound className="size-5" />}
          title="Teams"
          description="A Team’s Agents are told About you and the Team’s own notes. A Team that works for someone else can leave About you out."
        >
          {teams.length === 0 ? (
            <CardEmpty title="No Teams yet">The first Agent you make starts one.</CardEmpty>
          ) : (
            <CardList>
              {teams.map((team) => (
                <ListRow
                  key={team.id}
                  title={team.name}
                  chip={
                    team.readsAboutYou ? (
                      <Chip tone="success">Reads About you</Chip>
                    ) : (
                      <Chip tone="neutral">Its own notes only</Chip>
                    )
                  }
                  meta={team.userMd.trim() ? 'Has notes of its own' : 'No notes of its own yet'}
                  actions={
                    <Link
                      to="/"
                      search={{ team: team.id, panel: 'team', section: 'user-md' }}
                      className="ghost-btn"
                    >
                      Open
                    </Link>
                  }
                />
              ))}
            </CardList>
          )}
        </SetupCard>
      )}
    </ConfigPage>
  )
}
