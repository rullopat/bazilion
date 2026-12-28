import type { Agent, Profile, TeamPolicy, TeamTemplate } from '@bazilion/api-types'
import { describe, expect, test } from 'vitest'
import {
  connectionNeedsSwitch,
  inForce,
  isolated,
  liveDocument,
  liveEdges,
  nothingToAnswer,
  onlyAnswersLabel,
  pairSentence,
  reachOf,
  ringPosition,
  sameDocument,
  setAnswersOnly,
  setEdge,
  templateDocument,
  templateInput,
} from '../src/lib/team-policy'

const profile: Profile = {
  id: 'profile',
  name: 'Profile',
  dir: '/profiles/profile',
  defaultModel: 'provider:model',
  skillsMode: 'selected',
  reasoningLevel: 'medium',
  fallbackModel: null,
  abilityModels: {},
  createdAt: 1,
  updatedAt: 1,
}

describe('team policy editor document', () => {
  test('a template round-trips its slots by position and its edges, outside included', () => {
    const document = templateDocument(template())
    expect(document.members.map((member) => member.name)).toEqual(['one', 'two'])
    expect(document.edges).toEqual([
      { from: 'slot:0', to: 'slot:1' },
      { from: 'slot:1', to: 'outside' },
    ])
    expect(templateInput(document, [profile])).toMatchObject({
      name: 'Team',
      policyMode: 'restricted',
      slots: [{ agentName: 'one' }, { agentName: 'two' }],
      edges: [
        { from: 0, to: 1 },
        { from: 1, to: 'outside' },
      ],
    })
  })

  test('removing a template slot renumbers the edges of the slots after it', () => {
    const document = templateDocument(template())
    const withoutFirst = {
      ...document,
      members: document.members.slice(1),
      edges: document.edges.filter((edge) => edge.from !== 'slot:0' && edge.to !== 'slot:0'),
    }
    expect(templateInput(withoutFirst, [profile]).edges).toEqual([{ from: 0, to: 'outside' }])
  })

  test('a template slot without a known Agent template cannot be saved', () => {
    expect(() => templateInput(templateDocument(template()), [])).toThrow(/Missing Agent template/)
  })

  test('a template keeps whether its Teams read About you, and changing it is a change', () => {
    const reads = templateDocument(template())
    expect(reads.readsAboutYou).toBe(true)
    expect(templateInput(reads, [profile]).readsAboutYou).toBe(true)
    const not = templateDocument({ ...template(), readsAboutYou: false })
    expect(templateInput(not, [profile]).readsAboutYou).toBe(false)
    expect(sameDocument(reads, { ...reads, readsAboutYou: false })).toBe(false)
    expect(sameDocument(reads, { ...reads })).toBe(true)
  })

  test('a live Team keeps Agent ids as endpoints', () => {
    const document = liveDocument(livePolicy())
    expect(document.members.map((member) => member.key)).toEqual(['agent-a', 'agent-b'])
    expect(liveEdges(document)).toEqual([{ from: 'agent-a', to: 'outside' }])
  })

  test('dragging a live Team node is not a change, but mode and edges are', () => {
    const saved = liveDocument(livePolicy())
    const dragged = {
      ...saved,
      members: saved.members.map((member) => ({
        ...member,
        position: { x: 50, y: 90 },
      })),
    }
    expect(sameDocument(saved, dragged)).toBe(true)
    expect(sameDocument(saved, { ...saved, mode: 'restricted' })).toBe(false)
    expect(sameDocument(saved, setEdge(saved, 'agent-b', 'agent-a', true))).toBe(false)
  })

  test('moving a template node is a change because templates store their layout', () => {
    const saved = templateDocument(template())
    const moved = {
      ...saved,
      members: saved.members.map((member, index) =>
        index === 0 ? { ...member, position: { x: 999, y: 1 } } : member,
      ),
    }
    expect(sameDocument(saved, moved)).toBe(false)
  })

  test('a slot nobody placed is placed by the map, and saved as such', () => {
    const document = templateDocument(template())
    expect(document.members.map((member) => member.position)).toEqual([undefined, undefined])
    expect(templateInput(document, [profile]).slots?.map((slot) => slot.layoutPosition)).toEqual([
      null,
      null,
    ])
    const moved = {
      ...document,
      members: document.members.map((member, index) =>
        index === 1 ? { ...member, position: { x: 512, y: 77 } } : member,
      ),
    }
    expect(templateInput(moved, [profile]).slots?.map((slot) => slot.layoutPosition)).toEqual([
      null,
      { x: 512, y: 77 },
    ])
  })

  test('slots saved where the former editor put them are placed by the map; placed ones stay', () => {
    const at = (x: number, y: number) => ({ ...slot('s'), layoutPosition: { x, y } })
    // The rows of three every template was saved in before 0.78.0.
    const former = templateDocument({
      ...template(),
      slots: [at(40, 40), at(290, 40), at(540, 40), at(40, 170)],
      edges: [],
    })
    expect(former.members.every((member) => member.position === undefined)).toBe(true)
    const arranged = templateDocument({
      ...template(),
      slots: [at(40, 40), at(333, 210)],
      edges: [],
    })
    expect(arranged.members.map((member) => member.position)).toEqual([
      { x: 40, y: 40 },
      { x: 333, y: 210 },
    ])
  })

  test('the map puts members on a ring, the first at the top, each in a place of its own', () => {
    for (const count of [2, 3, 4, 6, 9]) {
      const places = Array.from({ length: count }, (_, index) => ringPosition(index, count))
      expect(places[0]?.y).toBe(Math.min(...places.map((place) => place.y)))
      expect(new Set(places.map((place) => `${place.x},${place.y}`)).size).toBe(count)
    }
  })

  test('only a member of a Team where connections count is cut off without one', () => {
    const document = liveDocument(livePolicy())
    expect(isolated(document, 'agent-b')).toBe(false)
    const restricted = { ...document, mode: 'restricted' as const }
    expect(isolated(restricted, 'agent-b')).toBe(true)
    expect(isolated(restricted, 'agent-a')).toBe(false)
  })

  test('an endpoint never gets an edge to itself', () => {
    const document = liveDocument(livePolicy())
    expect(setEdge(document, 'agent-a', 'agent-a', true)).toBe(document)
    expect(setEdge(document, 'outside', 'outside', true)).toBe(document)
    const removed = setEdge(document, 'agent-a', 'outside', false)
    expect(removed.edges).toEqual([])
  })

  test('a connection is for any message until it is made one for answers only, and back', () => {
    const open = liveDocument(livePolicy())
    const document = setEdge({ ...open, mode: 'restricted' }, 'agent-b', 'agent-a', true)
    expect(reachOf(document, 'agent-b', 'agent-a')).toBe('message')
    expect(reachOf(document, 'agent-a', 'agent-b')).toBe('none')
    const only = setAnswersOnly(document, 'agent-b', 'agent-a', true)
    expect(reachOf(only, 'agent-b', 'agent-a')).toBe('answer')
    // It is a change to save, sent as the daemon takes it: said only where it is so.
    expect(sameDocument(document, only)).toBe(false)
    expect(liveEdges(only)).toEqual([
      { from: 'agent-a', to: 'outside' },
      { from: 'agent-b', to: 'agent-a', answersOnly: true },
    ])
    expect(liveDocument({ ...livePolicy(), edges: liveEdges(only) }).edges).toEqual(only.edges)
    // Set as it is, or where there is no connection, nothing changes.
    expect(setAnswersOnly(only, 'agent-b', 'agent-a', true)).toBe(only)
    expect(setAnswersOnly(document, 'agent-b', 'agent-a', false)).toBe(document)
    expect(setAnswersOnly(document, 'agent-a', 'agent-b', true)).toBe(document)
    // Back to any message, it is the document it was; cut and drawn again, it is for any message.
    expect(sameDocument(document, setAnswersOnly(only, 'agent-b', 'agent-a', false))).toBe(true)
    const again = setEdge(setEdge(only, 'agent-b', 'agent-a', false), 'agent-b', 'agent-a', true)
    expect(reachOf(again, 'agent-b', 'agent-a')).toBe('message')
    // Drawn where it is, it stays what it is.
    expect(setEdge(only, 'agent-b', 'agent-a', true)).toBe(only)
  })

  test('a template keeps which of its connections are for answers only', () => {
    const document = templateDocument({
      ...template(),
      edges: [
        { from: 0, to: 1 },
        { from: 1, to: 0, answersOnly: true },
      ],
    })
    expect(reachOf(document, 'slot:1', 'slot:0')).toBe('answer')
    expect(templateInput(document, [profile]).edges).toEqual([
      { from: 0, to: 1 },
      { from: 1, to: 0, answersOnly: true },
    ])
  })

  test('answers only has something to answer where the other end can write first', () => {
    const open = liveDocument(livePolicy())
    const restricted = { ...open, mode: 'restricted' as const }
    const only = setAnswersOnly(
      setEdge(restricted, 'agent-b', 'agent-a', true),
      'agent-b',
      'agent-a',
      true,
    )
    expect(nothingToAnswer(only, 'agent-b', 'agent-a')).toBe(true)
    expect(nothingToAnswer(setEdge(only, 'agent-a', 'agent-b', true), 'agent-b', 'agent-a')).toBe(
      false,
    )
    // Two ends that only answer each other never start.
    const both = setAnswersOnly(
      setEdge(only, 'agent-a', 'agent-b', true),
      'agent-a',
      'agent-b',
      true,
    )
    expect(nothingToAnswer(both, 'agent-b', 'agent-a')).toBe(true)
    // In an open Team a teammate writes first without a connection, unless it only answers too.
    expect(nothingToAnswer({ ...only, mode: 'open' }, 'agent-b', 'agent-a')).toBe(false)
    expect(nothingToAnswer({ ...both, mode: 'open' }, 'agent-b', 'agent-a')).toBe(true)
    // Other Teams reach a member only along its connection from them.
    const outward = setAnswersOnly(open, 'agent-a', 'outside', true)
    expect(nothingToAnswer(outward, 'agent-a', 'outside')).toBe(true)
    expect(
      nothingToAnswer(setEdge(outward, 'outside', 'agent-a', true), 'agent-a', 'outside'),
    ).toBe(false)
    // A connection for any message, or none, has nothing to say here.
    expect(nothingToAnswer(restricted, 'agent-a', 'outside')).toBe(false)
    expect(nothingToAnswer(restricted, 'agent-b', 'agent-a')).toBe(false)
  })

  test('in an open Team teammates need no connection, and answers only draws the one that says it', () => {
    const open = liveDocument(livePolicy())
    expect(inForce(open, 'agent-b', 'agent-a')).toBe('message')
    expect(inForce(open, 'outside', 'agent-a')).toBe('none')
    // A connection for any message would change nothing there, and asks to switch the Team.
    expect(connectionNeedsSwitch(open, 'agent-b', 'agent-a', true)).toBe(true)
    const only = setAnswersOnly(open, 'agent-b', 'agent-a', true)
    expect(only.mode).toBe('open')
    expect(liveEdges(only)).toEqual([
      { from: 'agent-a', to: 'outside' },
      { from: 'agent-b', to: 'agent-a', answersOnly: true },
    ])
    expect(inForce(only, 'agent-b', 'agent-a')).toBe('answer')
    expect(inForce(only, 'agent-a', 'agent-b')).toBe('message')
    expect(nothingToAnswer(only, 'agent-b', 'agent-a')).toBe(false)
    expect(sameDocument(open, only)).toBe(false)
    // For any message again, the connection stays: it is what the two had.
    expect(liveEdges(setAnswersOnly(only, 'agent-b', 'agent-a', false))).toEqual([
      { from: 'agent-a', to: 'outside' },
      { from: 'agent-b', to: 'agent-a' },
    ])
    // Where a connection is needed, there is none to make one for answers only.
    const restricted = { ...open, mode: 'restricted' as const }
    expect(inForce(restricted, 'agent-b', 'agent-a')).toBe('none')
    expect(setAnswersOnly(restricted, 'agent-b', 'agent-a', true)).toBe(restricted)
    expect(setAnswersOnly(open, 'outside', 'agent-a', true)).toBe(open)
    expect(setAnswersOnly(open, 'agent-b', 'agent-a', false)).toBe(open)
  })

  test('what two ends may write each other is said in a sentence', () => {
    expect(pairSentence('Lead', 'Peer', 'message', 'message')).toBe(
      'Lead and Peer can message each other',
    )
    expect(pairSentence('Lead', 'Peer', 'message', 'answer')).toBe(
      'Lead can message Peer, which only answers',
    )
    expect(pairSentence('Lead', 'Peer', 'answer', 'message')).toBe(
      'Peer can message Lead, which only answers',
    )
    expect(pairSentence('Lead', 'Peer', 'answer', 'answer')).toBe(
      'Lead and Peer only answer each other, so neither writes first',
    )
    expect(pairSentence('Lead', 'Peer', 'message', 'none')).toBe('Lead can message Peer')
    expect(pairSentence('Lead', 'Peer', 'none', 'message')).toBe('Peer can message Lead')
    expect(pairSentence('Lead', 'Peer', 'answer', 'none')).toBe(
      'Lead only answers Peer, which cannot message it',
    )
    expect(pairSentence('Lead', 'Peer', 'none', 'answer')).toBe(
      'Peer only answers Lead, which cannot message it',
    )
    expect(pairSentence('Lead', 'Peer', 'none', 'none')).toBe(null)
    // The other Teams are many.
    expect(pairSentence('Lead', 'Other Teams', 'message', 'answer')).toBe(
      'Lead can message Other Teams, which only answer',
    )
    expect(pairSentence('Lead', 'Other Teams', 'none', 'answer')).toBe(
      'Other Teams only answer Lead, which cannot message them',
    )
    expect(pairSentence('Lead', 'Other Teams', 'answer', 'none')).toBe(
      'Lead only answers Other Teams, which cannot message it',
    )
    expect(onlyAnswersLabel('Peer', 'Lead')).toBe('Peer only answers Lead')
    expect(onlyAnswersLabel('Other Teams', 'Lead')).toBe('Other Teams only answer Lead')
  })
})

function template(): TeamTemplate {
  return {
    id: 'team',
    name: 'Team',
    userMd: null,
    readsAboutYou: true,
    policyMode: 'restricted',
    slots: [slot('one'), slot('two')],
    edges: [
      { from: 0, to: 1 },
      { from: 1, to: 'outside' },
    ],
    createdAt: 1,
    updatedAt: 2,
  }
}

function slot(agentName: string) {
  return {
    profileId: 'profile',
    agentName,
    modelOverride: null,
    reasoningLevel: null,
    layoutPosition: null,
  }
}

function livePolicy(): TeamPolicy {
  return {
    teamId: 'team',
    mode: 'open',
    edges: [{ from: 'agent-a', to: 'outside' }],
    members: [agent('agent-a', 'one'), agent('agent-b', 'two')],
  }
}

function agent(id: string, name: string): Agent {
  return {
    id,
    name,
    profileId: 'profile',
    teamId: 'team',
    modelOverride: null,
    fallbackModel: null,
    reasoningLevel: 'medium',
    status: 'idle',
    dir: `/agents/${id}`,
    telegramTopicId: null,
    telegramMirrorMode: 'minimal',
    telegramIconEmoji: null,
    createdAt: 1,
    archivedAt: null,
  }
}
