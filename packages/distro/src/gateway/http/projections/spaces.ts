import type { RuntimeUserSpaceRecord } from "#outer/gateway/http/types"

export function spaceWorkspaceSummary(workingDirectory: string | null) {
  const explicitPath = workingDirectory?.trim()
  return explicitPath
    ? ({ kind: "explicit", path: explicitPath } as const)
    : ({ kind: "managed" } as const)
}

export function toUserSpaceResponse(space: RuntimeUserSpaceRecord) {
  return {
    id: space.id,
    ownerPrincipal: space.ownerPrincipal,
    slug: space.slug,
    displayName: space.displayName,
    description: space.description,
    spaceAvatar: null,
    spaceColor: null,
    workspaceMode: space.workspaceMode,
    createdAt: space.createdAt,
    updatedAt: space.updatedAt,
    activeThreadId: null,
    workspace: spaceWorkspaceSummary(space.workingDirectory),
    sandbox: {
      status: "none",
      serviceId: null,
      providerId: null,
      displayName: null,
      available: false,
      reason: "No place provider is enabled for this space.",
    },
  }
}
