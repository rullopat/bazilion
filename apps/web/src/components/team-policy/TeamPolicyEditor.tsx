import type { Profile, TeamPolicyMode, TeamTemplate } from '@bazilion/api-types'
import { Plus } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { api, errorMessage } from '../../lib/api'
import { useKeptList } from '../../lib/kept'
import {
  connectionNeedsSwitch,
  endpointLabel,
  isolated,
  MODE_NAME,
  needsNoConnection,
  OUTSIDE,
  onlyAnswersLabel,
  type PolicyDocument,
  type PolicyMember,
  reachOf,
  ringPosition,
  SWITCH_QUESTION,
  sameDocument,
  setAnswersOnly,
  setEdge,
  switchAndConnect,
  templateDocument,
  templateInput,
} from '../../lib/team-policy'
import { Button } from '../Button'
import { ConfirmDialog } from '../ConfirmDialog'
import { ConnectionsMap, type MapMember, pairId, pairOf } from '../connections/ConnectionsMap'
import { type DirectionActions, PairInspector } from '../connections/PairInspector'
import { Segmented } from '../Segmented'
import { UnsavedChangesGuard } from '../UnsavedChangesGuard'
import { CheckboxRow, SelectField, SwitchRow, TextField } from '../ui/form'
import { Notice } from '../ui/parts'
import { TeamPolicyMatrix } from './TeamPolicyMatrix'

/** A template's Agents have exchanged no messages: no line says how many. */
const NO_TRAFFIC: ReadonlyMap<string, number> = new Map()

const MODE_HELP: Record<TeamPolicyMode, string> = {
  open: 'Every member can message every other member, with no connections needed; a connection matters for messages to and from other Teams, when it is for answers only, or if the Team is set to Connections only.',
  restricted: 'Members message each other only along connections.',
}

/** A Team template's roster and connections, as a map or a table. */
export function TeamPolicyEditor({
  template,
  profiles,
  onSaved,
  onDirtyChange,
}: {
  template: TeamTemplate
  profiles: Profile[]
  /** Called after a save, so that the page around it shows the saved roster. */
  onSaved?: () => Promise<void>
  /** Told whether there are unsaved changes, so the page does not act on the saved roster. */
  onDirtyChange?: (dirty: boolean) => void
}) {
  const [server, setServer] = useState(() => templateDocument(template))
  const [draft, setDraft] = useState(server)
  const [view, setView] = useState<'map' | 'table'>('map')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null)
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const dirty = !sameDocument(server, draft)
  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange])
  const incomplete = useMemo(
    () =>
      new Set(
        draft.members
          .filter((member) => !profiles.some((profile) => profile.id === member.profileId))
          .map((member) => member.key),
      ),
    [draft.members, profiles],
  )

  const templateNames = useMemo(
    () =>
      Object.fromEntries(
        profiles.map((profile) => [profile.id, `${profile.name || profile.id} template`]),
      ),
    [profiles],
  )

  // What the map and the table draw: the roster and its connections, the same object while they
  // are the same. Typing the template's name or its notes about you draws neither again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the map reads the roster and the connections alone.
  const shape = useMemo(() => draft, [draft.mode, draft.members, draft.edges])
  // Laid out as the workspace's Connections map lays out a Team: what nobody placed goes on a ring.
  const built = useMemo(
    () =>
      shape.members.map<MapMember>((member, index) => ({
        id: member.key,
        name: member.name || 'Agent',
        identity: null,
        detail: templateNames[member.profileId] ?? 'No template',
        problem: incomplete.has(member.key)
          ? 'No template'
          : isolated(shape, member.key)
            ? 'No connections'
            : undefined,
        position: member.position ?? ringPosition(index, shape.members.length),
      })),
    [shape, templateNames, incomplete],
  )
  const members = useKeptList(built, (member) => member.id)

  // In an open template a teammate connection does nothing: drawing one asks to switch first.
  const [proposed, setProposed] = useState<{ from: string; to: string } | null>(null)
  const toggle = (from: string, to: string, allowed: boolean) => {
    if (connectionNeedsSwitch(draft, from, to, allowed)) {
      setProposed({ from, to })
      return
    }
    setDraft((current) => setEdge(current, from, to, allowed))
  }
  const answersOnly = (from: string, to: string, only: boolean) =>
    setDraft((current) => setAnswersOnly(current, from, to, only))
  // A cell of the table: the pair it changed is the selection, as a line drawn on the map is.
  const toggleCell = (from: string, to: string, allowed: boolean) => {
    toggle(from, to, allowed)
    setSelectedId(pairId(from, to))
  }

  const save = async () => {
    setSaving(true)
    setNotice(null)
    try {
      const saved = templateDocument(
        await api<TeamTemplate>(`/api/team-templates/${encodeURIComponent(template.id)}`, {
          method: 'PUT',
          body: templateInput(draft, profiles),
        }),
      )
      setServer(saved)
      setDraft(saved)
      setSelectedId(null)
      setNotice({ text: 'Saved.', ok: true })
      await onSaved?.()
    } catch (error) {
      setNotice({ text: errorMessage(error), ok: false })
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <UnsavedChangesGuard when={dirty} subject="Team template draft" />
      <section
        className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-baziu-sm"
        aria-label="Roster and connections"
      >
        <header className="flex flex-wrap items-end gap-x-3 gap-y-3 border-b border-border px-4 py-4 sm:px-5">
          <div className="min-w-0 flex-1 basis-60">
            <TextField
              label="Name"
              value={draft.name}
              disabled={saving}
              required
              className="max-w-none"
              problem={draft.name.trim() ? undefined : 'A template needs a name.'}
              onChange={(name) => setDraft((current) => ({ ...current, name }))}
            />
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-semibold text-foreground">Messaging</span>
            <Segmented
              label="Messaging"
              value={draft.mode}
              onChange={(mode) => setDraft((current) => ({ ...current, mode }))}
              options={[
                { id: 'open', label: MODE_NAME.open },
                { id: 'restricted', label: MODE_NAME.restricted },
              ]}
            />
          </div>
          <div className="grid gap-1.5">
            <span className="text-sm font-semibold text-foreground">Show as</span>
            <Segmented
              label="Show as"
              value={view}
              onChange={setView}
              options={[
                { id: 'map', label: 'Map' },
                { id: 'table', label: 'Table' },
              ]}
            />
          </div>
          <p className="m-0 basis-full text-sm text-muted-foreground">{MODE_HELP[draft.mode]}</p>
        </header>
        <div className="grid min-h-[620px] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_280px]">
          <div className="min-h-[480px] overflow-hidden">
            {view === 'map' ? (
              <ConnectionsMap
                document={shape}
                members={members}
                traffic={NO_TRAFFIC}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onConnect={(from, to) => {
                  toggle(from, to, true)
                  setSelectedId(pairId(from, to))
                }}
                onMove={(key, position) =>
                  setDraft((current) => ({
                    ...current,
                    members: current.members.map((member) =>
                      member.key === key ? { ...member, position } : member,
                    ),
                  }))
                }
                onOpenMember={setSelectedId}
              />
            ) : (
              <TeamPolicyMatrix
                document={shape}
                selectedId={selectedId}
                onSelect={setSelectedId}
                onToggle={toggleCell}
              />
            )}
          </div>
          <aside className="border-t border-border p-4 lg:border-l lg:border-t-0">
            <Inspector
              document={draft}
              selectedId={selectedId}
              profiles={profiles}
              onDraft={setDraft}
              onSelect={setSelectedId}
              onToggle={toggle}
              onAnswersOnly={answersOnly}
            />
          </aside>
        </div>
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border px-4 py-4 sm:px-5">
          <Button
            variant="primary"
            disabled={!dirty || saving || !draft.name.trim()}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save'}
          </Button>
          {dirty && (
            <Button variant="ghost" disabled={saving} onClick={() => setConfirmDiscard(true)}>
              Discard changes
            </Button>
          )}
          <p
            role="status"
            className={`m-0 min-w-0 flex-1 basis-56 text-sm font-medium ${
              notice && !notice.ok
                ? 'text-warning'
                : dirty
                  ? 'text-warning'
                  : notice
                    ? 'text-success'
                    : 'text-muted-foreground'
            }`}
          >
            {notice && !notice.ok
              ? `Nothing was saved: ${notice.text}`
              : dirty
                ? 'Not saved yet.'
                : notice
                  ? 'Saved. Teams spawned from now on get this roster.'
                  : 'Teams already spawned keep their own Agents and connections.'}
          </p>
        </footer>
      </section>
      <ConfirmDialog
        open={proposed !== null}
        title={SWITCH_QUESTION.title}
        description={<p>{SWITCH_QUESTION.description}</p>}
        confirmLabel={SWITCH_QUESTION.confirm}
        onConfirm={() => {
          if (proposed) setDraft((current) => switchAndConnect(current, proposed.from, proposed.to))
          setProposed(null)
        }}
        onOpenChange={(open) => {
          if (!open) setProposed(null)
        }}
      />
      <ConfirmDialog
        open={confirmDiscard}
        title="Discard your changes to this template?"
        description={<p>The saved roster and connections stay as they are.</p>}
        confirmLabel="Discard changes"
        onConfirm={() => {
          setDraft(server)
          setSelectedId(null)
          setNotice(null)
        }}
        onOpenChange={setConfirmDiscard}
      />
    </>
  )
}

function Inspector({
  document,
  selectedId,
  profiles,
  onDraft,
  onSelect,
  onToggle,
  onAnswersOnly,
}: {
  document: PolicyDocument
  selectedId: string | null
  profiles: Profile[]
  onDraft: React.Dispatch<React.SetStateAction<PolicyDocument>>
  onSelect: (id: string | null) => void
} & DirectionActions) {
  const actors = [...document.members.map((member) => member.key), OUTSIDE]
  const pair = pairOf(selectedId)
  const selected = selectedId && actors.includes(selectedId) ? selectedId : null
  const member = document.members.find((item) => item.key === selected)
  const updateMember = (change: Partial<PolicyMember>) =>
    onDraft((current) => ({
      ...current,
      members: current.members.map((item) =>
        item.key === member?.key ? { ...item, ...change } : item,
      ),
    }))

  if (pair) {
    return (
      <PairInspector
        document={document}
        pair={pair}
        onToggle={onToggle}
        onAnswersOnly={onAnswersOnly}
        onClear={() => onSelect(null)}
      />
    )
  }

  if (!selected) {
    return (
      <div className="grid gap-4">
        <div className="grid gap-1">
          <h3 className="m-0 font-body text-sm font-semibold text-foreground">
            {document.members.length === 1 ? '1 Agent' : `${document.members.length} Agents`} ·{' '}
            {document.edges.length === 1 ? '1 connection' : `${document.edges.length} connections`}
          </h3>
          <p className="m-0 text-sm text-muted-foreground">
            Select an Agent to choose who it may message, or a line to switch each direction; drag
            from one Agent to another to connect them. A message to another Team needs a connection
            to Other Teams here, and one from Other Teams in that Team.
          </p>
        </div>
        <div>
          <label
            htmlFor="team-template-user-md"
            className="m-0 text-sm font-semibold text-foreground"
          >
            About you in this Team
          </label>
          <textarea
            id="team-template-user-md"
            rows={6}
            value={document.userMd ?? ''}
            onChange={(event) => {
              const userMd = event.target.value
              onDraft((current) => ({ ...current, userMd: userMd || null }))
            }}
            className="mt-1.5 font-mono text-[0.85em]"
          />
          <span className="mt-1 block text-xs text-muted-foreground">
            The notes about you a Team spawned from it starts with.
          </span>
        </div>
        <SwitchRow
          label="Read About you"
          description="The Agents of a Team spawned from it are told About you, which every Team shares. Turn it off in a template for Teams that work for someone else."
          checked={document.readsAboutYou}
          onChange={(readsAboutYou) => onDraft((current) => ({ ...current, readsAboutYou }))}
        />
        <div>
          <Button
            variant="ghost"
            onClick={() =>
              onDraft((current) => ({
                ...current,
                members: [
                  ...current.members,
                  {
                    key: `draft:${crypto.randomUUID()}`,
                    profileId: profiles[0]?.id ?? '',
                    name: `Agent ${current.members.length + 1}`,
                  },
                ],
              }))
            }
          >
            <Plus className="size-4" aria-hidden="true" /> Add an Agent
          </Button>
        </div>
      </div>
    )
  }

  const known = member && profiles.some((profile) => profile.id === member.profileId)
  return (
    <div className="grid gap-4">
      <h3 className="m-0 font-body text-sm font-semibold text-foreground">
        {member ? member.name || 'Agent' : 'Other Teams'}
      </h3>
      {member && (
        <>
          <TextField
            label="Name"
            value={member.name}
            className="max-w-none"
            onChange={(name) => updateMember({ name })}
          />
          <SelectField
            label="Template"
            value={member.profileId}
            className="max-w-none"
            options={[
              ...(known
                ? []
                : [{ value: member.profileId, label: member.profileId || 'Choose a template' }]),
              ...profiles.map((profile) => ({
                value: profile.id,
                label: profile.name || profile.id,
              })),
            ]}
            onChange={(profileId) => updateMember({ profileId })}
          />
          {!known && (
            <Notice tone="warning">
              Choose a template: an Agent cannot be spawned without one.
            </Notice>
          )}
        </>
      )}
      <fieldset className="m-0 grid min-w-0 gap-3 border-0 p-0">
        <legend className="mb-2 p-0 text-sm font-semibold text-foreground">May message</legend>
        {actors
          .filter((target) => target !== selected)
          .map((target) => {
            const reach = reachOf(document, selected, target)
            return (
              <SwitchRow
                key={target}
                label={endpointLabel(document, target)}
                checked={reach !== 'none'}
                onChange={(allowed) => onToggle(selected, target, allowed)}
                notes={
                  (reach !== 'none' || needsNoConnection(document, selected, target)) && (
                    <div className="mt-1.5">
                      <CheckboxRow
                        label={onlyAnswersLabel(
                          endpointLabel(document, selected),
                          endpointLabel(document, target),
                        )}
                        checked={reach === 'answer'}
                        onChange={(only) => onAnswersOnly(selected, target, only)}
                      />
                    </div>
                  )
                }
              />
            )
          })}
      </fieldset>
      {member && (
        <div>
          <Button
            variant="danger"
            onClick={() => {
              onDraft((current) => ({
                ...current,
                members: current.members.filter((item) => item.key !== member.key),
                edges: current.edges.filter(
                  (item) => item.from !== member.key && item.to !== member.key,
                ),
              }))
              onSelect(null)
            }}
          >
            Remove this Agent
          </Button>
        </div>
      )}
    </div>
  )
}
