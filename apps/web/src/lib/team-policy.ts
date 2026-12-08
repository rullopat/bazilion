import {
  type AgentStatus,
  OUTSIDE_TEAM,
  type Profile,
  type ReasoningLevel,
  type TeamPolicy,
  type TeamPolicyEdge,
  type TeamPolicyMode,
  type TeamTemplate,
  type TeamTemplateEndpoint,
  type TeamTemplateInput,
} from '@bazilion/api-types'

export const OUTSIDE = OUTSIDE_TEAM

/**
 * A Team's mode by what it does. The CLI and the API keep `open` and `restricted`; the web says
 * what each means, so nobody wonders whether teammates need a connection.
 */
export const MODE_NAME: Record<TeamPolicyMode, string> = {
  open: 'Everyone',
  restricted: 'Connections only',
}

export const MODE_SENTENCE: Record<TeamPolicyMode, string> = {
  open: 'Everyone can message everyone',
  restricted: 'Only along connections',
}

export interface PolicyPosition {
  x: number
  y: number
}

/** A node of the editor. `key` is the Agent id in a live Team and a local slot key in a template. */
export interface PolicyMember {
  key: string
  name: string
  profileId: string
  status?: AgentStatus
  modelOverride?: string | null
  reasoningLevel?: ReasoningLevel | null
  /** Where a template's slot was placed on the map; absent, the map places it (`ringPosition`). */
  position?: PolicyPosition
}

/**
 * Directed allow edge between member keys or `outside`. With `answersOnly` its sender writes only
 * in answer: one message for each message the other end sent it.
 */
export interface PolicyEdge {
  from: string
  to: string
  answersOnly?: boolean
}

/** What one end may write to another: nothing, any message, or answers only. */
export type Reach = 'none' | 'message' | 'answer'

/** "answers" after one Agent's name, "answer" after the other Teams. */
const answers = (name: string) => (name === 'Other Teams' ? 'answer' : 'answers')

/** The tick that makes a connection one for answers only, named by its two ends. */
export function onlyAnswersLabel(from: string, to: string): string {
  return `${from} only ${answers(from)} ${to}`
}

export interface PolicyDocument {
  kind: 'live' | 'template'
  name: string
  userMd: string | null
  /** A template's: whether a Team made from it reads About you. A live Team's is on its card. */
  readsAboutYou: boolean
  mode: TeamPolicyMode
  members: PolicyMember[]
  edges: PolicyEdge[]
}

export function edgeKey(from: string, to: string): string {
  return `${from}>${to}`
}

/**
 * The connections of a document as a set, made once per list of connections: the map and the
 * table ask about every pair, and a Team of many members has many pairs.
 */
const edgeSets = new WeakMap<
  readonly PolicyEdge[],
  { pairs: Set<string>; answers: Set<string>; ends: Set<string> }
>()
function edgeIndex(edges: readonly PolicyEdge[]) {
  let index = edgeSets.get(edges)
  if (!index) {
    index = {
      pairs: new Set(edges.map((edge) => edgeKey(edge.from, edge.to))),
      answers: new Set(
        edges.filter((edge) => edge.answersOnly).map((edge) => edgeKey(edge.from, edge.to)),
      ),
      ends: new Set(edges.flatMap((edge) => [edge.from, edge.to])),
    }
    edgeSets.set(edges, index)
  }
  return index
}

export function hasEdge(document: PolicyDocument, from: string, to: string): boolean {
  return edgeIndex(document.edges).pairs.has(edgeKey(from, to))
}

/** What the document's connection from `from` to `to` allows. */
export function reachOf(document: PolicyDocument, from: string, to: string): Reach {
  const index = edgeIndex(document.edges)
  const key = edgeKey(from, to)
  if (!index.pairs.has(key)) return 'none'
  return index.answers.has(key) ? 'answer' : 'message'
}

/** Two teammates of an open Team: they need no connection to message each other. */
export function needsNoConnection(document: PolicyDocument, from: string, to: string): boolean {
  return document.mode === 'open' && from !== OUTSIDE && to !== OUTSIDE
}

/**
 * What holds from one end to another: what their connection allows, and without one any message
 * between teammates of an open Team. A connection for answers only holds in either mode.
 */
export function inForce(document: PolicyDocument, from: string, to: string): Reach {
  const reach = reachOf(document, from, to)
  return reach === 'none' && needsNoConnection(document, from, to) ? 'message' : reach
}

/**
 * Make a connection one for answers only, or for any message again. Teammates of an open Team
 * have none to make so: answers only draws the one that says it.
 */
export function setAnswersOnly(
  document: PolicyDocument,
  from: string,
  to: string,
  only: boolean,
): PolicyDocument {
  const now = reachOf(document, from, to)
  if (now === 'none') {
    return only && from !== to && needsNoConnection(document, from, to)
      ? { ...document, edges: [...document.edges, { from, to, answersOnly: true }] }
      : document
  }
  if ((now === 'answer') === only) return document
  return {
    ...document,
    edges: document.edges.map((edge) =>
      edge.from === from && edge.to === to
        ? { from, to, ...(only ? { answersOnly: true } : {}) }
        : edge,
    ),
  }
}

/**
 * An answers-only connection has something to answer only where its other end can write first:
 * along a connection for any message, or as a teammate of an open Team that is not held to
 * answers itself.
 */
export function nothingToAnswer(document: PolicyDocument, from: string, to: string): boolean {
  return reachOf(document, from, to) === 'answer' && inForce(document, to, from) !== 'message'
}

/** What two ends may write each other (`inForce`), in a sentence; null when neither may write. */
export function pairSentence(a: string, b: string, out: Reach, back: Reach): string | null {
  const answering = (asker: string, answerer: string) =>
    `${asker} can message ${answerer}, which only ${answers(answerer)}`
  const unasked = (answerer: string, other: string) =>
    `${answerer} only ${answers(answerer)} ${other}, which cannot message ${answerer === 'Other Teams' ? 'them' : 'it'}`
  if (out === 'message' && back === 'message') return `${a} and ${b} can message each other`
  if (out === 'message' && back === 'answer') return answering(a, b)
  if (out === 'answer' && back === 'message') return answering(b, a)
  if (out === 'answer' && back === 'answer') {
    return `${a} and ${b} only answer each other, so neither writes first`
  }
  if (out === 'message') return `${a} can message ${b}`
  if (back === 'message') return `${b} can message ${a}`
  if (out === 'answer') return unasked(a, b)
  if (back === 'answer') return unasked(b, a)
  return null
}

/** Add or remove one allow edge; an endpoint never connects to itself. A new one allows any message. */
export function setEdge(
  document: PolicyDocument,
  from: string,
  to: string,
  allowed: boolean,
): PolicyDocument {
  if (from === to || hasEdge(document, from, to) === allowed) return document
  const edges = allowed
    ? [...document.edges, { from, to }]
    : document.edges.filter((edge) => edge.from !== from || edge.to !== to)
  return { ...document, edges }
}

/**
 * A connection for any message between two teammates of an open Team would change nothing:
 * drawing one asks to switch the Team to Connections only first. One to or from other Teams
 * applies in either mode, and so does one for answers only (`setAnswersOnly`).
 */
export function connectionNeedsSwitch(
  document: PolicyDocument,
  from: string,
  to: string,
  allowed: boolean,
): boolean {
  return allowed && needsNoConnection(document, from, to)
}

/** The draft with the Team switched to Connections only and the connection drawn. */
export function switchAndConnect(
  document: PolicyDocument,
  from: string,
  to: string,
): PolicyDocument {
  return { ...setEdge(document, from, to, true), mode: 'restricted' }
}

export const SWITCH_QUESTION = {
  title: 'Switch the Team to Connections only?',
  description:
    'Everyone in this Team can already message everyone, so a connection between two teammates would change nothing. With Connections only, connections decide who can message whom: a teammate without one can then only talk to you. To have one teammate only answer another you need no switch: tick it beside the map. Nothing changes until you save.',
  confirm: 'Switch and connect',
} as const

/** In a Team where only connections count, a member without any can talk to nobody but you. */
export function isolated(document: PolicyDocument, key: string): boolean {
  return document.mode === 'restricted' && !edgeIndex(document.edges).ends.has(key)
}

/** The members' names by key, made once per list of members. */
const memberNames = new WeakMap<readonly PolicyMember[], Map<string, string>>()

export function endpointLabel(document: PolicyDocument, key: string): string {
  return labelAmong(document.members, key)
}

/** An end's name among these members: a member's own, or Other Teams for the outside. */
export function labelAmong(members: readonly PolicyMember[], key: string): string {
  if (key === OUTSIDE) return 'Other Teams'
  let names = memberNames.get(members)
  if (!names) {
    names = new Map(members.map((member) => [member.key, member.name]))
    memberNames.set(members, names)
  }
  return names.get(key) || key
}

/** Members on an ellipse, the first at the top: every pair gets a line of its own. */
export function ringPosition(index: number, count: number): PolicyPosition {
  if (count === 1) return { x: 220, y: 140 }
  const radius = Math.max(135, count * 38)
  const angle = (index / count) * 2 * Math.PI - Math.PI / 2
  return {
    x: Math.round(40 + radius * 1.3 * (1 + Math.cos(angle))),
    y: Math.round(40 + radius * (1 + Math.sin(angle))),
  }
}

/**
 * The rows of three the template editor put slots in until 0.78.0, and saved with every template.
 * A template whose slots all sit there was never arranged by hand: the map places them anew.
 */
function formerGridPosition(index: number): PolicyPosition {
  return { x: 40 + (index % 3) * 250, y: 40 + Math.floor(index / 3) * 130 }
}

function placedByHand(slots: TeamTemplate['slots']): boolean {
  return slots.some((slot, index) => {
    const at = slot.layoutPosition
    const grid = formerGridPosition(index)
    return at !== null && (at.x !== grid.x || at.y !== grid.y)
  })
}

export function liveDocument(policy: TeamPolicy): PolicyDocument {
  return {
    kind: 'live',
    name: policy.teamId,
    userMd: null,
    readsAboutYou: true,
    mode: policy.mode,
    members: policy.members.map((agent) => ({
      key: agent.id,
      name: agent.name,
      profileId: agent.profileId,
      status: agent.status,
    })),
    edges: policy.edges.map((edge) => ({ from: edge.from, to: edge.to, ...only(edge) })),
  }
}

/** An edge's `answersOnly`, present only when it is so, as the daemon gives and takes it. */
function only(edge: { answersOnly?: boolean }): { answersOnly?: true } {
  return edge.answersOnly ? { answersOnly: true } : {}
}

export function liveEdges(document: PolicyDocument): TeamPolicyEdge[] {
  return document.edges.map((edge) => ({ from: edge.from, to: edge.to, ...only(edge) }))
}

export function templateDocument(template: TeamTemplate): PolicyDocument {
  const key = (end: TeamTemplateEndpoint) => (end === OUTSIDE ? OUTSIDE : `slot:${end}`)
  const placed = placedByHand(template.slots)
  return {
    kind: 'template',
    name: template.name,
    userMd: template.userMd,
    readsAboutYou: template.readsAboutYou,
    mode: template.policyMode,
    members: template.slots.map((slot, index) => ({
      key: `slot:${index}`,
      name: slot.agentName,
      profileId: slot.profileId,
      modelOverride: slot.modelOverride,
      reasoningLevel: slot.reasoningLevel,
      ...(placed && slot.layoutPosition ? { position: slot.layoutPosition } : {}),
    })),
    edges: template.edges.map((edge) => ({
      from: key(edge.from),
      to: key(edge.to),
      ...only(edge),
    })),
  }
}

/** The PUT body for a template draft; slots are numbered by their order in the draft. */
export function templateInput(document: PolicyDocument, profiles: Profile[]): TeamTemplateInput {
  const profileIds = new Set(profiles.map((profile) => profile.id))
  const position = new Map(document.members.map((member, index) => [member.key, index]))
  const endpoint = (key: string): TeamTemplateEndpoint => {
    if (key === OUTSIDE) return OUTSIDE
    const index = position.get(key)
    if (index === undefined) throw new Error(`Edge names a removed slot: ${key}`)
    return index
  }
  return {
    name: document.name,
    userMd: document.userMd,
    readsAboutYou: document.readsAboutYou,
    policyMode: document.mode,
    slots: document.members.map((member) => {
      if (!profileIds.has(member.profileId)) {
        throw new Error(`Missing Agent template: ${member.profileId || '(none)'}`)
      }
      return {
        profileId: member.profileId,
        agentName: member.name,
        modelOverride: member.modelOverride ?? null,
        reasoningLevel: member.reasoningLevel ?? null,
        layoutPosition: member.position ?? null,
      }
    }),
    edges: document.edges.map((edge) => ({
      from: endpoint(edge.from),
      to: endpoint(edge.to),
      ...only(edge),
    })),
  }
}

/** A live Team stores no layout, so dragging its nodes never makes the draft dirty. */
export function sameDocument(left: PolicyDocument, right: PolicyDocument): boolean {
  const edges = (document: PolicyDocument) =>
    document.edges
      .map((edge) => `${edgeKey(edge.from, edge.to)}${edge.answersOnly ? '>answers' : ''}`)
      .sort()
      .join('|')
  if (left.mode !== right.mode || edges(left) !== edges(right)) return false
  if (left.kind === 'live') return true
  return (
    left.name === right.name &&
    left.userMd === right.userMd &&
    left.readsAboutYou === right.readsAboutYou &&
    JSON.stringify(left.members) === JSON.stringify(right.members)
  )
}
