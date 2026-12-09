import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import { Context, Layer } from "effect"

export type RuntimePackRequirementBindings = Readonly<
  Record<string, RuntimePackRequirement>
>

export class RuntimePackRequirementRegistry extends Context.Service<
  RuntimePackRequirementRegistry,
  RuntimePackRequirementBindings
>()("@outer/distro/RuntimePackRequirementRegistry") {}

export function runtimePackRequirementRegistryLayer(
  requirements: RuntimePackRequirementBindings,
) {
  return Layer.succeed(RuntimePackRequirementRegistry, {
    ...requirements,
  })
}
