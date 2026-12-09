/** A file an Agent delivered or generated, saved by the daemon. */
export interface AgentResult {
  id: string
  teamId: string
  agentId: string
  /** The conversation it was delivered in. */
  conversationId: string
  toolCallId: string
  /** Position among the images of one image_generate call; 0 otherwise. */
  sourceIndex: number
  name: string
  mimeType: string
  byteLength: number
  sha256: string
  /** The model that made it (a picture, a video, a sound, speech); null for delivered files. */
  model: string | null
  createdAt: number
}

/** Kept in the tool result of the transcript; resolved through the daemon. */
export interface ResultReference {
  resultId: string
}

export interface ResultListResponse {
  results: AgentResult[]
  total: number
  offset: number
  limit: number
}
