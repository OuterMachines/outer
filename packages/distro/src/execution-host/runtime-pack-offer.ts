import type { ExecutionSurfaceOffer } from "@outer/gate/contracts/execution-surface-placement"
import type { DeclaredJobRequest } from "@outer/gate/contracts/space-resources"

export function packsOffered(
  offer: ExecutionSurfaceOffer,
  requirements:
    | NonNullable<DeclaredJobRequest["job"]["require"]["runtimePacks"]>
    | readonly [],
) {
  return (
    new Set(requirements.map((item) => item.entrypoint)).size ===
      requirements.length &&
    requirements.every((required) =>
      offer.profile.runtimePackAvailability.some(
        (pack) =>
          pack.packId === required.packId &&
          pack.state === "available" &&
          pack.version !== null &&
          (pack.mode === "managed" || pack.mode === "ambient") &&
          Bun.semver.satisfies(pack.version, required.versionRange),
      ),
    )
  )
}
