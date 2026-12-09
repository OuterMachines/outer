const SERVER_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/

export function normalizeMcpServerId(serverId: string): string {
  const normalized = serverId.trim().toLowerCase()
  if (!SERVER_ID_PATTERN.test(normalized)) {
    throw new Error(
      `Invalid server id "${serverId}". Use lowercase letters, numbers, hyphens, or underscores.`,
    )
  }
  return normalized
}
