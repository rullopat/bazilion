import type { ModelsResponse, ProviderConfigEntry } from '@bazilion/api-types'
import {
  AudioLines,
  Clapperboard,
  Images,
  LifeBuoy,
  MessageSquare,
  Music,
  Plug,
  ShieldCheck,
  Sparkles,
  Speech,
} from 'lucide-react'
import { memo, type ReactNode, useState } from 'react'
import {
  accountsFor,
  agentCount,
  bestAccounts,
  type Choosable,
  chatShares,
  fallbackShares,
  MEDIA,
  MEDIA_ORDER,
  type MediaAbility,
  mediaChoice,
  missingAbilities,
  orList,
  type Share,
} from '../../lib/abilities'
import { modelName } from '../../lib/model-facts'
import { cn } from '../../lib/utils'
import { Button } from '../Button'
import { SetupCard } from '../ui/parts'
import { ProviderAvatar } from './provider-parts'

const MEDIA_ICON: Record<MediaAbility, ReactNode> = {
  images: <Images className="size-5" />,
  video: <Clapperboard className="size-5" />,
  audio: <Music className="size-5" />,
  speech: <Speech className="size-5" />,
  transcription: <AudioLines className="size-5" />,
}

/** The colours of a spread's parts, in order; a long spread goes round them again. */
const SHARE_COLOURS = ['bg-primary', 'bg-primary/55', 'bg-primary/25', 'bg-muted-foreground/40']

/**
 * What your Agents can do: one line per ability, with the model that does it and its account.
 * Chat and the fallback can differ from Agent to Agent, so their lines show how the Agents are
 * spread over models; every other ability is one choice for all of them.
 */
export function AbilitiesCard({
  models,
  onChoose,
}: {
  models: ModelsResponse
  /** Open the chooser of an ability. */
  onChoose: (ability: Choosable) => void
}) {
  const { chat, fallback, commandReview } = models
  const chatSpread = chatShares(chat)
  const onChat = chatSpread.reduce((sum, share) => sum + share.agents.length, 0)
  const fallbackSpread = fallbackShares(fallback, chat)
  const setupFallback = fallback.selected
    ? chat.find((model) => model.value === fallback.selected)
    : undefined
  const reviewModel = chat.find((model) => model.value === commandReview.selected)
  const reviewAsked = commandReview.approvalMode === 'review'

  return (
    <SetupCard
      labelledBy="setup-abilities"
      icon={<Sparkles className="size-5" />}
      title="What your Agents can do"
      description="One line per ability. Chat and the fallback can differ from Agent to Agent, so their lines show how your Agents are spread; every other ability is one choice for all of them."
    >
      <ul className="m-0 list-none p-0">
        <AbilityLine
          icon={<MessageSquare className="size-5" />}
          name="Chat"
          purpose="Think, write, use tools"
          on={chat.length > 0}
          action={
            <a
              href="#setup-accounts"
              className="inline-flex min-h-10 items-center rounded-xl px-3 text-sm font-semibold text-primary hover:bg-accent/50"
            >
              Chat models
            </a>
          }
        >
          {onChat > 0 ? (
            <Spread
              label="Chat models"
              shares={chatSpread}
              summary={`${agentCount(onChat)} on ${chatSpread.length === 1 ? '1 model' : `${chatSpread.length} models`}. A new Agent takes its template’s model.`}
            />
          ) : (
            <Detail
              text={
                chat.length > 0
                  ? 'No Agent yet. A new Agent takes its template’s model.'
                  : 'No chat model yet: Agents cannot answer until an account gives one.'
              }
              warning={chat.length === 0}
            />
          )}
        </AbilityLine>

        <AbilityLine
          icon={<LifeBuoy className="size-5" />}
          name="Fallback"
          purpose="When a reply is refused"
          on={fallbackSpread.some((share) => share.label !== 'None')}
          action={
            <Button
              variant="ghost"
              disabled={chat.length === 0}
              onClick={() => onChoose('fallback')}
            >
              {fallback.selected ? 'Change' : 'Choose'}
            </Button>
          }
        >
          {fallbackSpread.length > 1 ? (
            <Spread
              label="Fallback models"
              shares={fallbackSpread}
              summary="Answers once when a provider refuses a reply. Setup’s choice, unless an Agent chose its own."
            />
          ) : fallback.selected ? (
            <Chosen
              model={setupFallback ? modelName(setupFallback) : fallback.selected}
              account={setupFallback?.providerName}
              detail="Answers once when a provider refuses a reply, for every Agent that did not choose its own."
            />
          ) : (
            <Detail text="None: a reply the provider refuses fails, and the turn stops there." />
          )}
        </AbilityLine>

        {MEDIA_ORDER.map((ability) => (
          <MediaLine
            key={ability}
            ability={ability}
            choice={mediaChoice(models, ability)}
            onChoose={onChoose}
          />
        ))}

        <AbilityLine
          icon={<ShieldCheck className="size-5" />}
          name="Command review"
          purpose="First look at risky commands"
          on={Boolean(commandReview.selected) && reviewAsked}
          action={
            <Button variant="ghost" disabled={chat.length === 0} onClick={() => onChoose('review')}>
              {commandReview.selected ? 'Change' : 'Turn on'}
            </Button>
          }
        >
          {commandReview.selected ? (
            <Chosen
              model={reviewModel ? modelName(reviewModel) : commandReview.selected}
              account={reviewModel?.providerName}
              detail={
                reviewAsked
                  ? 'Looks first at a risky command: allows it, refuses it or passes it to you.'
                  : 'Chosen, not asked: Commands (Setup → Tools) does not ask a review model now.'
              }
              warning={!reviewAsked}
            />
          ) : (
            <Detail text="Risky commands wait for you. Any chat model above can look first." />
          )}
        </AbilityLine>
      </ul>
    </SetupCard>
  )
}

/** A media ability's line: the model that does it for every Agent, or what it needs. */
const MediaLine = memo(function MediaLine({
  ability,
  choice,
  onChoose,
}: {
  ability: MediaAbility
  choice: ReturnType<typeof mediaChoice>
  onChoose: (ability: Choosable) => void
}) {
  const info = MEDIA[ability]
  const selected = choice.routes.find((route) => route.id === choice.selected)
  const anyReady = choice.routes.some((route) => route.ready)
  return (
    <AbilityLine
      icon={MEDIA_ICON[ability]}
      name={info.name}
      purpose={info.purpose}
      on={selected?.ready === true}
      action={
        <Button variant="ghost" onClick={() => onChoose(ability)}>
          {choice.selected === 'off' ? 'Turn on' : 'Change'}
        </Button>
      }
    >
      {selected?.ready ? (
        <Chosen model={selected.model} account={selected.providerName} detail={selected.billing} />
      ) : selected ? (
        <Detail text={`${selected.model} needs ${selected.needs}.`} warning />
      ) : choice.selected !== 'off' ? (
        <Detail
          text={`${info.field} is set to “${choice.selected}”, which is not ${info.unknown}.`}
          warning
        />
      ) : anyReady ? (
        <Detail text={`Off. ${info.offText}`} />
      ) : (
        <Detail text={`Needs ${orList(accountsFor(choice))}.`} />
      )}
    </AbilityLine>
  )
})

/** One ability: its mark, its name and purpose, what does it, and how to change that. */
function AbilityLine({
  icon,
  name,
  purpose,
  on,
  action,
  children,
}: {
  icon: ReactNode
  name: string
  purpose: string
  on: boolean
  action: ReactNode
  children: ReactNode
}) {
  return (
    <li className="flex flex-wrap items-start gap-x-4 gap-y-2 border-t border-border px-4 py-3 sm:px-5">
      <span
        aria-hidden="true"
        className={cn(
          'flex size-10 shrink-0 items-center justify-center rounded-xl',
          on ? 'bg-accent text-accent-foreground' : 'bg-muted text-muted-foreground',
        )}
      >
        {icon}
      </span>
      <div className="min-w-0 basis-40 pt-0.5">
        <h3 className="m-0 font-body text-base font-semibold text-foreground">{name}</h3>
        <p className="m-0 text-sm text-muted-foreground">{purpose}</p>
      </div>
      <div className="min-w-0 flex-1 basis-72 pt-0.5">{children}</div>
      {/* One width for every line's action, so that the spreads above end together. */}
      <div className="ml-auto flex shrink-0 justify-end sm:w-32">{action}</div>
    </li>
  )
}

/** The model chosen for every Agent, its account and what to know about it. */
function Chosen({
  model,
  account,
  detail,
  warning = false,
}: {
  model: string
  account?: string
  detail: string
  warning?: boolean
}) {
  return (
    <div className="text-sm">
      <span className="font-semibold text-foreground">{model}</span>
      {account && <span className="text-muted-foreground"> · {account}</span>}
      <p className={cn('m-0', warning ? 'font-semibold text-warning' : 'text-muted-foreground')}>
        {detail}
      </p>
    </div>
  )
}

function Detail({ text, warning = false }: { text: string; warning?: boolean }) {
  return (
    <p
      className={cn(
        'm-0 text-sm',
        warning ? 'font-semibold text-warning' : 'text-muted-foreground',
      )}
    >
      {text}
    </p>
  )
}

/**
 * How the Agents are spread over models: a bar with a part per model, as wide as its Agents, and
 * under it each model with its Agents, which open to their names.
 */
function Spread({ label, shares, summary }: { label: string; shares: Share[]; summary: string }) {
  const total = shares.reduce((sum, share) => sum + share.agents.length, 0)
  return (
    <div className="grid gap-2">
      {total > 0 && (
        <div aria-hidden="true" className="flex h-2.5 overflow-hidden rounded-full bg-muted">
          {shares.map((share, index) =>
            share.agents.length > 0 ? (
              <span
                key={share.key}
                className={cn('h-full', SHARE_COLOURS[index % SHARE_COLOURS.length])}
                style={{ flexGrow: share.agents.length }}
              />
            ) : null,
          )}
        </div>
      )}
      <ul aria-label={label} className="m-0 grid list-none gap-1 p-0">
        {shares.map((share, index) => (
          <ShareRow
            key={share.key}
            share={share}
            colour={SHARE_COLOURS[index % SHARE_COLOURS.length] ?? ''}
          />
        ))}
      </ul>
      <p className="m-0 text-sm text-muted-foreground">{summary}</p>
    </div>
  )
}

function ShareRow({ share, colour }: { share: Share; colour: string }) {
  const [open, setOpen] = useState(false)
  const count = share.agents.length
  return (
    <li className="text-sm">
      <div className="flex flex-wrap items-center gap-x-2">
        <span aria-hidden="true" className={cn('size-2.5 shrink-0 rounded-full', colour)} />
        <span className="font-semibold text-foreground">{share.label}</span>
        {share.account && <span className="text-muted-foreground">· {share.account}</span>}
        {share.note && <span className="text-muted-foreground">· {share.note}</span>}
        {count > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((was) => !was)}
            className="ml-auto rounded-md px-1.5 font-semibold text-primary hover:bg-accent/50"
          >
            {agentCount(count)}
          </button>
        ) : (
          <span className="ml-auto text-muted-foreground">No Agent yet</span>
        )}
      </div>
      {open && (
        <p className="m-0 pl-[1.125rem] text-muted-foreground">
          {share.agents.map((agent) => agent.name).join(', ')}
        </p>
      )}
    </li>
  )
}

/**
 * The media abilities no connected account gives, and the accounts that would turn on the most
 * of them, each with all it would turn on. Nothing shows while every ability has an account.
 */
export function MissingAbilitiesCard({
  models,
  providers,
  onConnect,
  onBrowse,
}: {
  models: ModelsResponse
  providers: ProviderConfigEntry[]
  onConnect: (providerId: string) => void
  /** Open Add a provider on the accounts that give an ability. */
  onBrowse: (ability: MediaAbility) => void
}) {
  const missing = missingAbilities(models)
  if (missing.length === 0) return null
  const best = bestAccounts(providers, missing)
  const names = missing.map((ability) => MEDIA[ability].name)
  const sentence =
    names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  const count =
    missing.length === 1 ? 'One ability needs' : `${spelled(missing.length)} abilities need`
  return (
    <SetupCard
      labelledBy="setup-missing"
      icon={<Plug className="size-5" />}
      title={`${count} another account`}
      description={`${sentence} ${missing.length === 1 ? 'needs' : 'need'} an account you have not connected.${best.length > 0 ? ` ${best.length === 1 ? 'This one turns' : 'These turn'} on the most:` : ''}`}
    >
      <ul className="m-0 list-none p-0">
        {best.map(({ provider, turnsOn }) => (
          <li
            key={provider.id}
            className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-3 sm:px-5"
          >
            <ProviderAvatar name={provider.displayName} />
            <div className="min-w-0 flex-1 basis-56">
              <div className="text-base font-semibold text-foreground">
                {provider.displayName}{' '}
                <span className="text-sm font-normal text-muted-foreground">
                  turns on {turnsOn.length}
                </span>
              </div>
              <div className="text-sm text-muted-foreground">
                {turnsOn.map((ability) => MEDIA[ability].name).join(', ')}
              </div>
            </div>
            <Button variant="ghost" onClick={() => onConnect(provider.id)}>
              Connect {provider.displayName}
            </Button>
          </li>
        ))}
        <li className="flex flex-wrap gap-2 border-t border-border bg-muted/40 px-4 py-3 sm:px-5">
          <span className="self-center text-sm text-muted-foreground">
            Every account that gives
          </span>
          {missing.map((ability) => (
            <Button
              key={ability}
              variant="ghost"
              className="min-h-8 px-3 py-1 text-xs"
              onClick={() => onBrowse(ability)}
            >
              {MEDIA[ability].name}
            </Button>
          ))}
        </li>
      </ul>
    </SetupCard>
  )
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five']

/** A small count as a word at the start of a sentence; a larger one as digits. */
function spelled(count: number): string {
  return WORDS[count] ?? String(count)
}
