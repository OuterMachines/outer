import { Effect } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"

const MAX_READABLE_CAPABILITY_SEGMENT_LENGTH = 48

function readableCapabilitySegment(value: string): string {
  const normalized = value
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/\s+/g, "-")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, MAX_READABLE_CAPABILITY_SEGMENT_LENGTH)
    .replace(/[-_.]+$/g, "")
  return normalized || "capability"
}

function pluginIdentitySegment(pluginId: string) {
  return durableIdentityDigest("outer.plugin-capability.plugin.v1", [
    pluginId,
  ]).pipe(Effect.map((digest) => `plugin-sha256-${digest}`))
}

export function pluginCapabilitySpecifier(input: {
  readonly pluginId: string
  readonly exportId: string
}) {
  return Effect.gen(function* () {
    const pluginSegment = yield* pluginIdentitySegment(input.pluginId)
    const specifierDigest = yield* durableIdentityDigest(
      "outer.plugin-capability.specifier.v1",
      [input.pluginId, input.exportId],
    )
    return `${pluginSegment}/${readableCapabilitySegment(input.exportId)}-sha256-${specifierDigest}`
  })
}

export function isPluginCapabilitySpecifier(value: string): boolean {
  return /^plugin-sha256-[a-f0-9]{64}\/[a-z0-9._-]+-sha256-[a-f0-9]{64}$/.test(
    value,
  )
}
