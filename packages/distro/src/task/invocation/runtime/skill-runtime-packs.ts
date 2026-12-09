import type { EffectiveSkillManifest } from "@outer/gate/contracts/prepared-skill"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import type { GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { mergeRuntimePackChildEnvironments } from "#outer/task/invocation/runtime/runtime-pack-child-environment-merge"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Data, Effect } from "effect"

export class SkillRuntimePackError extends Data.TaggedError(
  "SkillRuntimePackError",
)<{
  readonly message: string
}> {}

export function apiAccessPlugins(
  sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>,
) {
  return new Set(
    sources.flatMap((source) =>
      (source.runtimePacks ?? []).some(
        (requirement) => requirement.usage === "attempt-api-client",
      )
        ? [source.pluginId]
        : [],
    ),
  )
}

export function selectedSkillRuntimePacks(input: {
  readonly manifest?: EffectiveSkillManifest
  readonly sources: ReadonlyArray<GatewayPluginArtifactRuntimeSource>
  readonly requirements: ReadonlyArray<RuntimePackRequirement>
}) {
  return Effect.gen(function* () {
    const requirements = [
      ...input.requirements,
      ...input.sources.flatMap((source) =>
        (source.runtimePacks ?? []).filter(
          (requirement) => requirement.usage === "attempt-api-client",
        ),
      ),
    ]
    for (const entry of input.manifest?.entries ?? []) {
      if (entry.source.kind !== "prepared_plugin") continue
      const source = input.sources.find(
        (candidate) => candidate.pluginId === entry.source.sourceId,
      )
      if (
        !source?.artifactFingerprint ||
        `sha256:${source.artifactFingerprint.replace(/^sha256:/u, "")}` !==
          entry.source.bundleFingerprint
      )
        return yield* Effect.fail(
          new SkillRuntimePackError({
            message:
              "Selected Skill runtime-pack requirements no longer match their prepared source.",
          }),
        )
      requirements.push(...(source.runtimePacks ?? []))
    }
    const selected = new Map<string, RuntimePackRequirement>()
    for (const requirement of requirements) {
      const key = `${requirement.packId}\0${requirement.entrypoint}`
      const previous = selected.get(key)
      if (previous === undefined) {
        selected.set(key, requirement)
        continue
      }
      if (
        canonicalJson({ ...previous, place: undefined }) !==
        canonicalJson({ ...requirement, place: undefined })
      )
        return yield* Effect.fail(
          new SkillRuntimePackError({
            message:
              "Selected Skill runtime-pack requirements conflict with another committed source.",
          }),
        )
      const environment = yield* mergeRuntimePackChildEnvironments({
        packId: requirement.packId,
        existing: previous.environment,
        requested: requirement.environment,
      })
      selected.set(
        key,
        environment === previous.environment
          ? previous
          : { ...previous, environment },
      )
    }
    return [...selected.values()]
  })
}
