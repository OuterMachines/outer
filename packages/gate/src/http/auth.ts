export function getBearerToken(
  authHeader: string | ReadonlyArray<string> | undefined,
): string | undefined {
  const value = Array.isArray(authHeader) ? authHeader[0] : authHeader
  if (!value) return undefined

  const [scheme, token] = value.split(/\s+/, 2)
  if (!scheme || !token) return undefined
  if (scheme.toLowerCase() !== "bearer") return undefined

  const trimmed = token.trim()
  return trimmed || undefined
}
