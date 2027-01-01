export interface RegisterTeamRequest {
  /** Slug (lowercase, digits, hyphens): the row id and the directory `~/.bazilion/teams/<slug>/`. */
  id: string
  /** What it is called (`teamNameProblem`, and no other Team's). Defaults to `id`. */
  name?: string
  /**
   * Symlink target: the Team slot becomes a symlink to this existing directory instead of a new
   * one, so agents work on an existing project tree.
   */
  link?: string
  /** Whether its Agents are told About you. Default: yes. */
  readsAboutYou?: boolean
}

/** Body for `PATCH /api/teams/:id`: a new name. The ID never changes. */
export interface UpdateTeamRequest {
  name: string
}

/**
 * Body for `DELETE /api/teams/:id`; none is needed for a Team without Agents. A Team that has
 * Agents is deleted with them, and only with exactly those named here: the ones its owner was
 * shown. When they are no longer the Team's Agents the delete is refused (409, code
 * `team_agents_changed`), and without `agents` a Team that has some is refused too (400, code
 * `team_has_agents`).
 */
export interface DeleteTeamRequest {
  /** The ids of all the Team's Agents, the archived ones too. */
  agents?: string[]
}

/** Body for `PUT /api/teams/:id/user-md`. */
export interface SetTeamUserMdRequest {
  userMd: string
  /**
   * The text the editor started from. When given, the save is refused (409, code
   * `user_md_changed`) if USER.md no longer reads so: an Agent wrote to it meanwhile.
   */
  expected?: string
}

/** Body for `PUT /api/teams/:id/about-you`: whether the Team's Agents are told About you. */
export interface SetTeamReadsAboutYouRequest {
  reads: boolean
}

/**
 * About you (`GET /api/about-you`): what the Agents of every Team that reads it are told about
 * the human, beside their Team's own notes.
 */
export interface AboutYou {
  text: string
  /** When it was last written; null while nothing has been. */
  updatedAt: number | null
}

/** Body for `PUT /api/about-you`. */
export interface SetAboutYouRequest {
  text: string
  /**
   * The text the editor started from. When given, the save is refused (409, code
   * `about_you_changed`) if About you no longer reads so: an Agent wrote to it meanwhile.
   */
  expected?: string
}

/**
 * Body for `PUT /api/teams/order` (the Teams) and `PUT /api/teams/:id/agents/order` (one Team's
 * Agents): those named come first, in this order, and the rest follow in the order they had.
 * Agents may be named by id, unambiguous id prefix, or name in the Team.
 */
export interface SetOrderRequest {
  ids: string[]
}
