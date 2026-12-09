import {
  type ComposerProviderContext,
  type ComposerProviderQueryInput,
  type ComposerProviderQueryResult,
  ComposerProviderQueryResultSchema,
  type ComposerQueryInput,
  type ComposerQueryResult,
  type ComposerSectionId,
  ComposerService,
  type ComposerSourceDescriptor,
  ComposerSourceDescriptorSchema,
  type SpaceOperationContext,
} from "@outer/gate"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"

export class ComposerRegistryError extends Schema.TaggedError<ComposerRegistryError>()(
  "ComposerRegistryError",
  {
    code: Schema.Literals(["duplicate_source", "registry_unavailable"]),
    message: Schema.String,
  },
) {}

export type ComposerRuntimeSource = {
  readonly descriptor: ComposerSourceDescriptor
  readonly context: ComposerProviderContext
  readonly query: (
    input: ComposerProviderQueryInput,
  ) => Effect.Effect<ComposerProviderQueryResult, Error | Schema.SchemaError>
}

type ComposerRegistryServiceApi = {
  readonly list: (
    context: SpaceOperationContext,
    input: ComposerQueryInput,
  ) => Effect.Effect<
    ReadonlyArray<ComposerRuntimeSource>,
    ComposerRegistryError
  >
}

export class ComposerRegistryService extends EffectContext.Service<
  ComposerRegistryService,
  ComposerRegistryServiceApi
>()("@outer/distro/ComposerRegistryService") {}

type ComposerPlacementPolicyServiceApi = {
  readonly section: (sectionId: ComposerSectionId) => {
    readonly sectionId: ComposerSectionId
    readonly label: string
    readonly order: number
  }
}

export class ComposerPlacementPolicyService extends EffectContext.Service<
  ComposerPlacementPolicyService,
  ComposerPlacementPolicyServiceApi
>()("@outer/distro/ComposerPlacementPolicyService") {}

type ComposerSelectionServiceApi = {
  readonly decodeResult: (
    result: unknown,
  ) => Effect.Effect<ComposerProviderQueryResult, Schema.SchemaError>
}

export class ComposerSelectionService extends EffectContext.Service<
  ComposerSelectionService,
  ComposerSelectionServiceApi
>()("@outer/distro/ComposerSelectionService") {}

type ComposerQueryServiceApi = {
  readonly query: (
    context: SpaceOperationContext,
    input: ComposerQueryInput,
  ) => Effect.Effect<ComposerQueryResult, ComposerRegistryError>
}

export class ComposerQueryService extends EffectContext.Service<
  ComposerQueryService,
  ComposerQueryServiceApi
>()("@outer/distro/ComposerQueryService") {}

function sourceFailure(input: {
  readonly source: ComposerRuntimeSource
  readonly cause: unknown
}) {
  return {
    sourceId: input.source.descriptor.sourceId,
    label: input.source.descriptor.label,
    code: "source_query_failed",
    message:
      input.cause instanceof Error ? input.cause.message : String(input.cause),
    retryable: true,
  } as const
}

function uniqueRegistrySources(
  sources: ReadonlyArray<ComposerRuntimeSource>,
): Effect.Effect<ReadonlyArray<ComposerRuntimeSource>, ComposerRegistryError> {
  const seen = new Set<string>()
  for (const source of sources) {
    if (seen.has(source.descriptor.sourceId)) {
      return Effect.fail(
        new ComposerRegistryError({
          code: "duplicate_source",
          message: `Duplicate composer source "${source.descriptor.sourceId}".`,
        }),
      )
    }
    seen.add(source.descriptor.sourceId)
  }
  return Effect.succeed(
    [...sources].sort(
      (left, right) =>
        left.descriptor.order - right.descriptor.order ||
        left.descriptor.sourceId.localeCompare(right.descriptor.sourceId),
    ),
  )
}

function makeComposerRegistryLayer<R>(input: {
  readonly load: (
    context: SpaceOperationContext,
    query: ComposerQueryInput,
  ) => Effect.Effect<
    ReadonlyArray<ComposerRuntimeSource>,
    ComposerRegistryError,
    R
  >
}) {
  return Layer.effect(
    ComposerRegistryService,
    Effect.gen(function* () {
      const services = yield* Effect.context<R>()
      return ComposerRegistryService.of({
        list: (context, query) =>
          input
            .load(context, query)
            .pipe(
              Effect.provide(services),
              Effect.flatMap(uniqueRegistrySources),
            ),
      })
    }),
  )
}

const composerPlacementPolicyLayer = Layer.succeed(
  ComposerPlacementPolicyService,
  ComposerPlacementPolicyService.of({
    section: (sectionId) =>
      sectionId === "add"
        ? { sectionId, label: "Add", order: 10 }
        : sectionId === "folders"
          ? { sectionId, label: "Folders", order: 20 }
          : { sectionId, label: "Plugins", order: 30 },
  }),
)

const composerSelectionServiceLayer = Layer.succeed(
  ComposerSelectionService,
  ComposerSelectionService.of({
    decodeResult: (result) =>
      Schema.decodeUnknownEffect(ComposerProviderQueryResultSchema, {
        onExcessProperty: "error",
      })(result),
  }),
)

const composerQueryServiceLayer = Layer.effect(
  ComposerQueryService,
  Effect.gen(function* () {
    const registry = yield* ComposerRegistryService
    const placement = yield* ComposerPlacementPolicyService
    const selection = yield* ComposerSelectionService

    return ComposerQueryService.of({
      query: (context, input) =>
        Effect.gen(function* () {
          const sources = yield* registry.list(context, input)
          const selectedSourceIds = input.sourceIds
            ? new Set(input.sourceIds)
            : null
          const selectedSources = selectedSourceIds
            ? sources.filter((source) =>
                selectedSourceIds.has(source.descriptor.sourceId),
              )
            : sources
          const outcomes = yield* Effect.forEach(
            selectedSources,
            (source) => {
              let queryInput: ComposerProviderQueryInput = {
                spaceSlug: input.spaceSlug,
                query: input.query,
                context: source.context,
              }
              if (input.threadId)
                queryInput = { ...queryInput, threadId: input.threadId }
              if (input.limit)
                queryInput = { ...queryInput, limit: input.limit }
              const emptyEntries: ComposerProviderQueryResult["entries"] = []
              return source.query(queryInput).pipe(
                Effect.timeout("5 seconds"),
                Effect.flatMap((result) => selection.decodeResult(result)),
                Effect.map((result) => result.entries),
                Effect.match({
                  onFailure: (cause) => ({
                    source,
                    failure: sourceFailure({ source, cause }),
                    entries: emptyEntries,
                  }),
                  onSuccess: (entries) => ({
                    source,
                    failure: null,
                    entries,
                  }),
                }),
              )
            },
            { concurrency: "unbounded" },
          )

          const sectionIds: ReadonlyArray<ComposerSectionId> = [
            "add",
            "folders",
            "plugins",
          ]
          const sections = sectionIds
            .map((sectionId) => {
              const section = placement.section(sectionId)
              const members = outcomes.filter(
                (outcome) => outcome.source.descriptor.sectionId === sectionId,
              )
              return {
                ...section,
                entries: members.flatMap((member) =>
                  member.entries.map((entry) => ({
                    ...entry,
                    sourceId: member.source.descriptor.sourceId,
                  })),
                ),
                failures: members.flatMap((member) =>
                  member.failure ? [member.failure] : [],
                ),
              }
            })
            .filter(
              (section) =>
                section.entries.length > 0 || section.failures.length > 0,
            )
            .sort((left, right) => left.order - right.order)

          return {
            spaceSlug: input.spaceSlug,
            query: input.query,
            sections,
          }
        }),
    })
  }),
).pipe(
  Layer.provide(composerPlacementPolicyLayer),
  Layer.provide(composerSelectionServiceLayer),
)

const composerGatewayServiceLayer = Layer.effect(
  ComposerService,
  Effect.gen(function* () {
    const query = yield* ComposerQueryService
    return ComposerService.of({
      query: (context, input) => query.query(context, input),
    })
  }),
)

export function makeComposerServicesLayer<R>(input: {
  readonly load: (
    context: SpaceOperationContext,
    query: ComposerQueryInput,
  ) => Effect.Effect<
    ReadonlyArray<ComposerRuntimeSource>,
    ComposerRegistryError,
    R
  >
}) {
  const registryLayer = makeComposerRegistryLayer(input)
  const queryLayer = composerQueryServiceLayer.pipe(
    Layer.provide(registryLayer),
  )
  return Layer.mergeAll(
    registryLayer,
    composerPlacementPolicyLayer,
    composerSelectionServiceLayer,
    queryLayer,
    composerGatewayServiceLayer.pipe(Layer.provide(queryLayer)),
  )
}

export function decodeComposerSourceDescriptor(input: unknown) {
  return Schema.decodeUnknownEffect(ComposerSourceDescriptorSchema, {
    onExcessProperty: "error",
  })(input)
}
