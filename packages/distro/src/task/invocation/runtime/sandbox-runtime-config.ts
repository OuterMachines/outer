import type { GatewaySpace } from "@outer/gate"
import type {
  SandboxHostRuntimeSettings,
  SandboxModelDescriptor,
  SandboxSpaceTarget,
} from "@outer/services/sandbox"
import { Schema } from "effect"
import { resolvedSpaceCompositionFromManifest } from "#outer/spaces/space-composition"

const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000
const DEFAULT_MAX_OUTPUT_BYTES = 10 * 1024 * 1024

function parsePositiveInteger(value: string | undefined, fallback: number) {
  const parsed = Number.parseInt(value ?? "", 10)
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback
}

const isModelDescriptor = Schema.is(
  Schema.Struct({ providerID: Schema.String, modelID: Schema.String }),
)

export function runtimeModel(
  space: GatewaySpace,
): SandboxModelDescriptor | undefined {
  const model = resolvedSpaceCompositionFromManifest(space.space.manifest)
    .runtime?.model
  return isModelDescriptor(model) ? model : undefined
}

export function runtimeSettings(): SandboxHostRuntimeSettings {
  return {
    defaultTimeoutMs: parsePositiveInteger(
      process.env.CONTAINER_TIMEOUT,
      DEFAULT_TIMEOUT_MS,
    ),
    idleTimeoutMs: parsePositiveInteger(
      process.env.IDLE_TIMEOUT,
      DEFAULT_TIMEOUT_MS,
    ),
    maxOutputBytes: parsePositiveInteger(
      process.env.CONTAINER_MAX_OUTPUT_SIZE,
      DEFAULT_MAX_OUTPUT_BYTES,
    ),
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  }
}

export function spaceTarget(
  space: GatewaySpace,
  personId: string,
): SandboxSpaceTarget {
  return {
    id: space.space.id,
    personId,
    slug: space.space.slug,
    displayName: space.space.displayName,
    createdAt: new Date().toISOString(),
  }
}
