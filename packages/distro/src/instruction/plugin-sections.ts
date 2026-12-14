import {
  type PlacePromptScope,
  type PromptContribution,
  PromptContributionSchema,
} from "@outer/gate/contracts"
import type { ExecutionConfinementClass } from "@outer/gate/contracts/execution-host"
import type {
  PlaceDeclaration,
  TaskPlaceEntry,
} from "@outer/gate/contracts/place"
import {
  type OfferedPlace,
  type OfferedPlaces,
  offeredFor,
} from "@outer/gate/contracts/space-places"
import { Effect, Option, Result, Schema } from "effect"
import { capturePluginData } from "#outer/plugins/plugin-data"
import { sourceFromLoadedPlugin } from "#outer/plugins/plugin-sources"
import {
  type LoadedPlugin,
  LoadedPlugins,
  loadedPluginCopiesForTask,
} from "#outer/plugins/loaded-plugins-service"
import {
  PluginArtifactHost,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"

const PromptSectionsAnswerSchema = Schema.Struct({
  contributions: Schema.Array(PromptContributionSchema),
})

const allowedPluginSections = (
  pluginId: string,
  sections: ReadonlyArray<PromptContribution>,
) =>
  sections.filter((section) =>
    section.contributionId.startsWith(`${pluginId}.`),
  )

const staticSectionsOf = (plugin: LoadedPlugin) => {
  const sections =
    plugin.artifact.contributions.contributes.staticPromptSections
  return sections === undefined
    ? undefined
    : allowedPluginSections(plugin.pluginId, sections)
}

const askedPromptSections = (input: {
  readonly spaceId: string
  readonly personId: string
  readonly tools: ReadonlyArray<string>
  readonly plugins: ReadonlyArray<LoadedPlugin>
}) =>
  Effect.gen(function* () {
    const answers = new Map<string, ReadonlyArray<PromptContribution>>()
    if (input.plugins.length === 0) return answers
    const host = yield* Effect.serviceOption(PluginArtifactHost)
    if (Option.isNone(host))
      return yield* Effect.die(
        new Error("Plugin prompt sections require the plugin host."),
      )
    const loaded = yield* Effect.serviceOption(LoadedPlugins)
    if (Option.isNone(loaded))
      return yield* Effect.die(new Error("Plugins are not bound."))
    const dataFor = yield* capturePluginData
    const scope = yield* loaded.value.scopeOf({
      spaceId: input.spaceId,
      person: input.personId,
    })
    for (const plugin of input.plugins) {
      const answer = yield* host.value
        .handleEvent({
          source: sourceFromLoadedPlugin(plugin, {
            person: input.personId,
            scope,
          }),
          scopeKey: pluginArtifactScopeKey({
            scope: "user",
            personId: input.personId,
          }),
          event: { kind: "outer.promptSections", tools: [...input.tools] },
          data: dataFor({
            pluginId: plugin.pluginId,
            spaceId: input.spaceId,
            personId: input.personId,
          }),
        })
        .pipe(
          Effect.flatMap((response) =>
            response.ok
              ? Schema.decodeUnknownEffect(PromptSectionsAnswerSchema)(
                  response.result,
                )
              : Effect.fail(new Error(response.error.message)),
          ),
          Effect.result,
        )
      if (Result.isFailure(answer)) {
        yield* Effect.logWarning(
          "A plugin's prompt section was left out of a turn, because the plugin could not answer on this computer.",
          {
            pluginId: plugin.pluginId,
            spaceId: input.spaceId,
            cause: answer.failure.message,
          },
        )
        continue
      }
      answers.set(
        plugin.fingerprint,
        allowedPluginSections(plugin.pluginId, answer.success.contributions),
      )
    }
    return answers
  })

export function pluginPromptSections(input: {
  readonly spaceId: string
  readonly personId: string
  readonly tools: ReadonlyArray<string>
}): Effect.Effect<ReadonlyArray<PromptContribution>> {
  return Effect.gen(function* () {
    const plugins = (yield* loadedPluginCopiesForTask(input))
      .filter(
        (plugin) =>
          plugin.artifact.contributions.contributes.promptSections === true &&
          plugin.places.some(
            (place) => !place.account && place.spaceId === input.spaceId,
          ),
      )
      .filter(
        (plugin, index, kept) =>
          kept.findIndex(
            (other) => other.fingerprint === plugin.fingerprint,
          ) === index,
      )
    const answers = yield* askedPromptSections({
      ...input,
      plugins: plugins.filter(
        (plugin) => staticSectionsOf(plugin) === undefined,
      ),
    })
    return plugins.flatMap(
      (plugin) =>
        staticSectionsOf(plugin) ?? answers.get(plugin.fingerprint) ?? [],
    )
  })
}

export type AttemptPromptPlaceContext = Pick<
  PlaceDeclaration,
  "target" | "cannot" | "unbound"
> & {
  readonly confinement: ExecutionConfinementClass
  readonly joined: boolean
}

export function offeredPromptPlace(
  place: OfferedPlace | null,
): AttemptPromptPlaceContext | undefined {
  if (place === null) return undefined
  return {
    target: place.target,
    confinement: place.confinement,
    cannot: place.cannot,
    unbound: place.unbound,
    joined: place.joined !== undefined,
  }
}

export type PlacePromptCandidate = {
  readonly contribution: PromptContribution
  readonly scope: PlacePromptScope
  readonly elsewhere?: string
  readonly hasMatchingPlaceInSpace: boolean
}

function matchesPlaceScope(
  place: AttemptPromptPlaceContext | undefined,
  scope: PlacePromptScope,
): boolean {
  if (place === undefined || place.unbound || place.joined) return false
  if (scope.targets !== undefined && !scope.targets.includes(place.target))
    return false
  if (
    scope.confinement !== undefined &&
    !scope.confinement.includes(place.confinement)
  )
    return false
  return !scope.needs?.some((feature) =>
    place.cannot.some((limit) => limit.feature === feature),
  )
}

export function pluginPlacePromptSections(input: {
  readonly spaceId: string
  readonly personId: string
  readonly placed: ReadonlyArray<TaskPlaceEntry>
  readonly offered: OfferedPlaces
}): Effect.Effect<ReadonlyArray<PlacePromptCandidate>> {
  return Effect.gen(function* () {
    const plugins = (yield* loadedPluginCopiesForTask({
      spaceId: input.spaceId,
      personId: input.personId,
    }))
      .filter(
        (plugin) =>
          (plugin.artifact.contributions.contributes.placePromptSections
            ?.length ?? 0) > 0 &&
          plugin.places.some(
            (place) => !place.account && place.spaceId === input.spaceId,
          ),
      )
      .filter(
        (plugin, index, kept) =>
          kept.findIndex(
            (other) => other.fingerprint === plugin.fingerprint,
          ) === index,
      )
    const offeredPlaced = input.placed.flatMap((entry) => {
      const resolved = offeredFor(input.offered, entry)
      return resolved === null ? [] : [resolved]
    })
    return plugins.flatMap((plugin) =>
      (plugin.artifact.contributions.contributes.placePromptSections ?? [])
        .filter((section) =>
          section.contributionId.startsWith(`${plugin.pluginId}.`),
        )
        .map((section) => ({
          contribution: {
            contributionId: section.contributionId,
            version: section.version,
            content: section.content,
          },
          scope: section.scope,
          ...(section.elsewhere === undefined
            ? {}
            : { elsewhere: section.elsewhere }),
          hasMatchingPlaceInSpace: offeredPlaced.some((place) =>
            matchesPlaceScope(offeredPromptPlace(place), section.scope),
          ),
        })),
    )
  })
}

export function resolvePlacePromptContributions(
  candidates: ReadonlyArray<PlacePromptCandidate>,
  attemptPlace: AttemptPromptPlaceContext | undefined,
): ReadonlyArray<PromptContribution> {
  return candidates.flatMap((candidate) => {
    if (matchesPlaceScope(attemptPlace, candidate.scope))
      return [candidate.contribution]
    if (candidate.elsewhere !== undefined && candidate.hasMatchingPlaceInSpace)
      return [
        {
          contributionId: `${candidate.contribution.contributionId}.elsewhere`,
          version: candidate.contribution.version,
          content: candidate.elsewhere,
        },
      ]
    return []
  })
}
