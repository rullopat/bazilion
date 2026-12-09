import type {
  Agent,
  TeamPolicy,
  TeamPolicyEdge,
  TeamPolicyMode,
  TeamTemplateEdge,
  TeamTemplateSlot,
} from './entities.ts'

/** Body for `POST /api/team-templates` (with `id`) and `PUT /api/team-templates/:id`. */
export interface TeamTemplateInput {
  id?: string
  name: string
  userMd?: string | null
  policyMode?: TeamPolicyMode
  /** Whether a Team made from it reads About you. Default: yes; unchanged on an update. */
  readsAboutYou?: boolean
  slots?: Array<
    Pick<TeamTemplateSlot, 'profileId' | 'agentName'> &
      Partial<Omit<TeamTemplateSlot, 'profileId' | 'agentName'>>
  >
  edges?: TeamTemplateEdge[]
}

/** Body for `POST /api/team-templates/:id/spawn`: a new Team is created when `teamId` is unknown. */
export interface SpawnTeamTemplateRequest {
  teamId: string
  /** The name of a Team this creates; defaults to `teamId`. Refused for a Team that exists. */
  teamName?: string
  /** USER.md for a newly created Team; defaults to the template's. */
  userMd?: string
  /** Whether a newly created Team reads About you; defaults to what the template says. */
  readsAboutYou?: boolean
}

export interface SpawnTeamTemplateResponse {
  agents: Agent[]
  team: TeamPolicy
}

/** Body for `PATCH /api/teams/:id/policy`; omitted fields keep their value. */
export interface UpdateTeamPolicyRequest {
  mode?: TeamPolicyMode
  edges?: TeamPolicyEdge[]
}

/** Body for `POST /api/teams/:id/policy/save-as-template`. */
export interface SaveTeamAsTemplateRequest {
  id: string
  name: string
  /**
   * The Agents whose slot names the template they were spawned from. Every other Agent gets a new
   * Agent template, made from it as it is (BAZ-140).
   */
  keepTemplates?: string[]
}
