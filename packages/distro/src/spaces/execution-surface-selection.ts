export function selectedExecutionSurfaceIdForComposition(input: {
  readonly executionSurfaces?: ReadonlyArray<{
    readonly surfaceId?: string | null
  }>
}): string | null {
  const surfaceIds = new Set<string>()
  for (const surface of input.executionSurfaces ?? []) {
    const surfaceId = surface.surfaceId?.trim()
    if (surfaceId) surfaceIds.add(surfaceId)
  }

  return surfaceIds.size === 1 ? [...surfaceIds][0]! : null
}
