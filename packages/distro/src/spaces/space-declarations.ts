import {
  PLUGIN_DECLARE_EVENT,
  PREWARM_PLUGIN_ID,
  type PluginDeclareContext,
  type SpaceDeclaration,
  type SpaceDeclarationRef,
  SpaceDeclarationsSchema,
  sameDeclarationRef,
} from "@outer/gate/contracts/space-declaration"
import type { SpaceRules } from "@outer/gate/contracts/space-rules"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Context,
  Data,
  Duration,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import {
  listActiveGatewayPluginRuntimeSourcesForUser,
  pluginScopeForSpace,
} from "#outer/plugins/plugin-sources"
import { LoadedPlugins } from "#outer/plugins/loaded-plugins-service"
import { otherMainSpaceNameOf } from "#outer/spaces/designations"
import { setupProcessorCapabilities } from "#outer/processor-setup/processor-setup-status"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  PluginArtifactHost,
  PluginLoadRefused,
  pluginArtifactScopeKey,
} from "#outer/runtime/services/plugin-runtime/artifact-host"

const PLUGIN_DECLARE_DEADLINE = Duration.seconds(10)

export class PluginDeclareError extends Data.TaggedError("PluginDeclareError")<{
  readonly pluginId: string
  readonly message: string
  readonly cause?: unknown
}> {}

export type PluginDeclareHostApi = {
  readonly activePlugins: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<string>, PluginDeclareError>
  readonly harnesses: (input: {
    readonly personId: string
    readonly spaceId: string
  }) => Effect.Effect<ReadonlyArray<SpaceHarness>, PluginDeclareError>
  readonly declare: (input: {
    readonly personId: string
    readonly pluginId: string
    readonly context: Omit<PluginDeclareContext, "options">
  }) => Effect.Effect<
    Option.Option<ReadonlyArray<SpaceDeclaration>>,
    PluginDeclareError
  >
}

export type SpaceHarness = {
  readonly pluginId: string
  readonly artifactFingerprint: string | null
  readonly processorIds: ReadonlyArray<string>
}

export class PluginDeclareHost extends Context.Service<
  PluginDeclareHost,
  PluginDeclareHostApi
>()("@outer/distro/PluginDeclareHost") {}

export const pluginDeclareHostLayer = Layer.effect(
  PluginDeclareHost,
  Effect.gen(function* () {
    const host = yield* PluginArtifactHost
    const loaded = yield* LoadedPlugins
    const database = yield* SqliteGatewayDatabase
    const runtime =
      yield* Effect.context<
        Effect.Services<
          ReturnType<typeof listActiveGatewayPluginRuntimeSourcesForUser>
        >
      >()
    const sources = (personId: string, spaceId: string) =>
      pluginScopeForSpace({ spaceId, personId }).pipe(
        Effect.flatMap((scope) =>
          listActiveGatewayPluginRuntimeSourcesForUser(personId, { scope }),
        ),
        Effect.provide(runtime),
        Effect.mapError(
          (cause) =>
            new PluginDeclareError({
              pluginId: "",
              message:
                "The plugins turned on for the Space's owner are unreadable.",
              cause,
            }),
        ),
      )
    const mainSpaceName = (personId: string, spaceId: string) =>
      otherMainSpaceNameOf(personId, spaceId).pipe(
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.mapError(
          (cause) =>
            new PluginDeclareError({
              pluginId: "",
              message: "The person's main Space is unreadable.",
              cause,
            }),
        ),
      )
    return PluginDeclareHost.of({
      activePlugins: (input) =>
        loaded.retryUnavailable.pipe(
          Effect.flatMap(() => sources(input.personId, input.spaceId)),
          Effect.map((found) =>
            found
              .filter((source) => source.spaceDeclarations !== false)
              .map((source) => source.pluginId),
          ),
        ),
      harnesses: (input) =>
        sources(input.personId, input.spaceId).pipe(
          Effect.map((found) =>
            found.flatMap((source): ReadonlyArray<SpaceHarness> => {
              const processorIds = setupProcessorCapabilities(
                source.providers,
              ).map((processor) => processor.processorId)
              return processorIds.length === 0
                ? []
                : [
                    {
                      pluginId: source.pluginId,
                      artifactFingerprint: source.artifactFingerprint ?? null,
                      processorIds: processorIds.toSorted(),
                    },
                  ]
            }),
          ),
        ),
      declare: (input) =>
        Effect.gen(function* () {
          const source = (yield* sources(
            input.personId,
            input.context.spaceId,
          )).find((candidate) => candidate.pluginId === input.pluginId)
          if (source === undefined || source.spaceDeclarations === false)
            return Option.none()
          const mainName = yield* mainSpaceName(
            input.personId,
            input.context.spaceId,
          )
          const response = yield* host
            .handleEvent({
              source,
              scopeKey: pluginArtifactScopeKey({
                scope: "user",
                personId: input.personId,
              }),
              event: {
                kind: PLUGIN_DECLARE_EVENT,
                space: {
                  ...input.context,
                  ...(Option.isSome(mainName)
                    ? { mainSpaceName: mainName.value }
                    : {}),
                  options: source.userSettings ?? {},
                },
              },
            })
            .pipe(
              Effect.catchIf(
                (cause) => cause instanceof PluginLoadRefused,
                (refusal) =>
                  Effect.fail(
                    new PluginDeclareError({
                      pluginId: input.pluginId,
                      message: `Plugin ${input.pluginId} did not load, so its declarations are unknown: ${refusal.message}`,
                      cause: refusal,
                    }),
                  ),
              ),
              Effect.timeoutOrElse({
                duration: PLUGIN_DECLARE_DEADLINE,
                orElse: () =>
                  Effect.fail(
                    new PluginDeclareError({
                      pluginId: input.pluginId,
                      message: `Plugin ${input.pluginId} did not return its declarations within ${Duration.format(PLUGIN_DECLARE_DEADLINE)}.`,
                    }),
                  ),
              }),
              Effect.mapError((cause) =>
                cause instanceof PluginDeclareError
                  ? cause
                  : new PluginDeclareError({
                      pluginId: input.pluginId,
                      message: `Plugin ${input.pluginId} could not be asked for its declarations: ${cause.message}`,
                      cause,
                    }),
              ),
            )
          if (!response.ok)
            return yield* new PluginDeclareError({
              pluginId: input.pluginId,
              message: `Plugin ${input.pluginId}'s init hook failed: ${response.error.message}`,
            })
          const result = response.result
          if (!Predicate.hasProperty(result, "declarations"))
            return Option.none()
          const decoded = Schema.decodeUnknownOption(SpaceDeclarationsSchema)(
            result.declarations,
            { onExcessProperty: "error" },
          )
          if (Option.isNone(decoded))
            return yield* new PluginDeclareError({
              pluginId: input.pluginId,
              message: `Plugin ${input.pluginId} returned declarations that are not valid, so none of them run.`,
            })
          return Option.some(decoded.value)
        }),
    })
  }),
)

export type GatheredDeclaration = {
  readonly plugin?: string
  readonly declaration: SpaceDeclaration
}

export type DeclarationRefusal = {
  readonly plugin: string
  readonly message: string
}

type GatheredDeclarations = {
  readonly declarations: ReadonlyArray<GatheredDeclaration>
  readonly refusals: ReadonlyArray<DeclarationRefusal>
  readonly answered: ReadonlyArray<string>
}

function declarationRef(gathered: GatheredDeclaration): SpaceDeclarationRef {
  return gathered.plugin === undefined
    ? { key: gathered.declaration.key }
    : { plugin: gathered.plugin, key: gathered.declaration.key }
}

export function gatherSpaceDeclarations(input: {
  readonly spaceId: string
  readonly rules: SpaceRules
  readonly shared: boolean
  readonly ownerPersonId: string | null
  readonly prewarm: ReadonlyArray<SpaceDeclaration>
}) {
  return Effect.gen(function* () {
    const host = yield* PluginDeclareHost
    const ownerActive =
      input.ownerPersonId === null
        ? []
        : yield* host.activePlugins({
            personId: input.ownerPersonId,
            spaceId: input.spaceId,
          })
    const own = input.rules.declarations.map(
      (declaration): GatheredDeclaration => ({ declaration }),
    )
    const personId = input.ownerPersonId
    const returnedByPlugin = yield* Effect.forEach(
      personId === null
        ? []
        : [...new Set(ownerActive)]
            .filter((pluginId) => pluginId !== PREWARM_PLUGIN_ID)
            .toSorted(),
      (pluginId) =>
        host
          .declare({
            personId: personId!,
            pluginId,
            context: {
              spaceId: input.spaceId,
              spaceName: input.rules.name,
              shared: input.shared,
              settings: input.rules.settings,
            },
          })
          .pipe(
            Effect.result,
            Effect.map((returned) => ({ pluginId, returned })),
          ),
      { concurrency: 4 },
    )
    const refusals: Array<DeclarationRefusal> = []
    const fromPlugins: Array<GatheredDeclaration> = []
    for (const { pluginId, returned } of returnedByPlugin) {
      if (returned._tag === "Failure") {
        refusals.push({
          plugin: pluginId,
          message: returned.failure.message,
        })
        continue
      }
      if (Option.isNone(returned.success)) continue
      for (const declaration of returned.success.value)
        fromPlugins.push({ plugin: pluginId, declaration })
    }
    const switchedOff = (gathered: GatheredDeclaration) =>
      input.rules.off.some((ref) =>
        sameDeclarationRef(ref, declarationRef(gathered)),
      )
    const prewarmed = input.prewarm.map(
      (declaration): GatheredDeclaration => ({
        plugin: PREWARM_PLUGIN_ID,
        declaration,
      }),
    )
    return {
      declarations: [...own, ...fromPlugins, ...prewarmed].filter(
        (gathered) => !switchedOff(gathered),
      ),
      refusals,
      answered: returnedByPlugin.flatMap(({ pluginId, returned }) =>
        returned._tag === "Success" && Option.isSome(returned.success)
          ? [pluginId]
          : [],
      ),
    } satisfies GatheredDeclarations
  })
}

export function declarationDigestInput(gathered: GatheredDeclaration) {
  return canonicalJson({
    plugin: gathered.plugin ?? null,
    declaration: gathered.declaration,
  })
}

export function claimedDefaultRef(input: {
  readonly rules: Pick<SpaceRules, "defaultRoot">
  readonly claims: ReadonlyArray<SpaceDeclarationRef>
}): Option.Option<SpaceDeclarationRef> {
  if (
    input.rules.defaultRoot !== undefined &&
    input.rules.defaultRoot.plugin !== PREWARM_PLUGIN_ID
  )
    return Option.some(input.rules.defaultRoot)
  const distinct = input.claims.filter(
    (claim, index) =>
      input.claims.findIndex((other) => sameDeclarationRef(other, claim)) ===
      index,
  )
  return distinct.length === 1 && Predicate.isNotUndefined(distinct[0])
    ? Option.some(distinct[0])
    : Option.none()
}
