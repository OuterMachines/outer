import type { PluginRequirements } from "@outer/gate/contracts/plugin-dependencies"
import { Data, Effect } from "effect"

type PluginDependencyEntry = {
  readonly pluginJson: PluginRequirements & {
    readonly id: string
    readonly displayName: string
  }
}

export class PluginDependencyError extends Data.TaggedError(
  "PluginDependencyError",
)<{
  readonly message: string
}> {}

export function pluginInstallOrder<A extends PluginDependencyEntry>(
  catalog: ReadonlyArray<A>,
  pluginIds: ReadonlyArray<string>,
): Effect.Effect<ReadonlyArray<A>, PluginDependencyError> {
  return Effect.gen(function* () {
    const entries = new Map(
      catalog.map((entry) => [entry.pluginJson.id, entry]),
    )
    const visited = new Set<string>()
    const visiting = new Set<string>()
    const ordered: Array<A> = []
    const visit = (
      id: string,
      chain: ReadonlyArray<string>,
    ): Effect.Effect<void, PluginDependencyError> =>
      Effect.gen(function* () {
        if (visiting.has(id))
          return yield* Effect.fail(
            new PluginDependencyError({
              message: `Plugin dependencies contain a cycle: ${[...chain, id].join(" → ")}.`,
            }),
          )
        if (visited.has(id)) return yield* Effect.void
        const entry = entries.get(id)
        if (entry === undefined)
          return yield* Effect.fail(
            new PluginDependencyError({
              message: `${chain.at(-1) ?? "The installation"} requires ${id}, which is not in the marketplace.`,
            }),
          )
        visiting.add(id)
        for (const required of entry.pluginJson.requiresPlugins ?? [])
          yield* visit(required, [...chain, id])
        visiting.delete(id)
        visited.add(id)
        ordered.push(entry)
        return yield* Effect.void
      })
    for (const id of pluginIds) yield* visit(id, [])
    return ordered
  })
}

export function requirePluginRemovable(input: {
  readonly pluginId: string
  readonly installed: ReadonlyArray<PluginDependencyEntry>
}) {
  const dependents = input.installed.filter(
    (entry) =>
      entry.pluginJson.id !== input.pluginId &&
      entry.pluginJson.requiresPlugins?.includes(input.pluginId),
  )
  return dependents.length === 0
    ? Effect.void
    : Effect.fail(
        new PluginDependencyError({
          message: `${input.pluginId} is required by ${dependents
            .map((entry) => entry.pluginJson.displayName)
            .sort()
            .join(", ")}. Remove those plugins first.`,
        }),
      )
}
