/** A saved file's record on the daemon: read it, delete it. Its bytes: `savedFile`. */
export const resultPath = (id: string) => `/api/results/${encodeURIComponent(id)}`

/** The archive of a Team's, an Agent's or a conversation's saved files. */
export function archivePath(filter: {
  teamId?: string
  agentId?: string
  conversationId?: string
}): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(filter)) if (value) params.set(key, value)
  return `/api/results/archive?${params}`
}
