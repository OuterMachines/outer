import {
  managedMcpServerDenial,
  managedPermissionWriteRefusal,
  managedWriteRefusals,
  managedPlaceDenial,
  type EffectiveManagedPolicy,
} from "@outer/gate/contracts/managed-policy"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"

function attachedPlaceIds(rules: SpaceRules | null) {
  return new Set(
    [
      ...(rules?.places?.attached ?? []),
      ...(rules?.places?.agents ?? []),
      ...(rules?.places?.programs ?? []),
    ].map((entry) => entry.placeId),
  )
}

export function managedRulesRefusal(input: {
  readonly policy: EffectiveManagedPolicy
  readonly before: SpaceRules | null
  readonly after: SpaceRules
}) {
  const locked =
    input.before === null
      ? undefined
      : managedWriteRefusals({
          file: "space.json",
          value: input.after,
          before: input.before,
          policy: input.policy,
        })[0]
  if (locked !== undefined) return locked.message
  const allowed = input.policy.limits.places
  if (allowed !== undefined) {
    const held = attachedPlaceIds(input.before)
    const added = [...attachedPlaceIds(input.after)].find(
      (placeId) => !held.has(placeId) && !allowed.includes(placeId),
    )
    if (added !== undefined) return managedPlaceDenial(input.policy, added)
  }
  for (const line of input.after.mcpServers) {
    if (line.server === undefined) continue
    const before = input.before?.mcpServers.find(
      (candidate) => candidate.serverId === line.serverId,
    )
    if (canonicalJson(before?.server ?? null) === canonicalJson(line.server))
      continue
    const refusal = managedMcpServerDenial(input.policy, {
      serverId: line.serverId,
      url: "url" in line.server ? line.server.url : undefined,
    })
    if (refusal !== undefined) return refusal
  }
  for (const entry of input.after.permissions) {
    const before = input.before?.permissions.find(
      (candidate) =>
        candidate.placeId === entry.placeId &&
        candidate.computer === entry.computer,
    )
    if (canonicalJson(before ?? null) === canonicalJson(entry)) continue
    const refusal = managedPermissionWriteRefusal({
      policy: input.policy,
      placeId: entry.placeId,
      choice: entry.choice,
      webAccess: entry.webAccess,
    })
    if (refusal !== undefined) return refusal
  }
  return undefined
}
