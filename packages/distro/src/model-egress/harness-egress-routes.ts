import { type RunnerHarnessEgressRoute } from "@outer/invocation-runtime-protocol"
import {
  type FrozenProcessorHarnessEgressRoutes,
  freezeProcessorHarnessEgressRoutes,
  harnessEgressRoutesInPreferenceOrder,
  type ModelEgressTaskCaller,
  type ProcessorHarnessEgressRoute,
} from "@outer/services/model"
import type { ExecutorClass } from "@outer/settlement"
import { Data, Effect, Option, Result, Schema } from "effect"
import type { ExecutionProviderAuthProfile } from "@outer/gate/contracts/execution-credentials"
import type {
  ChosenProviderConnection,
  ProviderConnectionResolver,
  ProviderCredentialCatalogApi,
  ProviderCredentialCatalogError,
} from "#outer/credentials/provider-credential-catalog"
import {
  type GatewayPluginRuntimeSource,
  sourceProviderCapabilities,
  sourceProviderCapabilityDeclarations,
} from "#outer/plugins/runtime-source-schema"

export class HarnessEgressRoutesError extends Data.TaggedError(
  "HarnessEgressRoutesError",
)<{
  readonly processorId: string
  readonly message: string
}> {}

export class HarnessEgressRouteUndeclaredError extends Data.TaggedError(
  "HarnessEgressRouteUndeclaredError",
)<{
  readonly code: "harness_egress_route_undeclared"
  readonly processorId: string
  readonly message: string
}> {}

export class HarnessEgressCredentialMissingError extends Data.TaggedError(
  "HarnessEgressCredentialMissingError",
)<{
  readonly code: "harness_egress_credential_missing"
  readonly processorId: string
  readonly credentialProviderIds: ReadonlyArray<string>
  readonly chosenLoginRefused: boolean
  readonly message: string
}> {}

export function harnessEgressCredentialBrieflyUnreadable(
  cause:
    | HarnessEgressCredentialMissingError
    | HarnessEgressCredentialUnavailableError
    | HarnessEgressRouteUndeclaredError,
) {
  return (
    cause.code === "harness_egress_credential_unavailable" ||
    (cause.code === "harness_egress_credential_missing" &&
      !cause.chosenLoginRefused)
  )
}

export class HarnessEgressCredentialUnavailableError extends Data.TaggedError(
  "HarnessEgressCredentialUnavailableError",
)<{
  readonly code: "harness_egress_credential_unavailable"
  readonly processorId: string
  readonly credentialProviderId: string
  readonly message: string
}> {}

export class UnconfinedHarnessEgressEnvironmentMissingError extends Data.TaggedError(
  "UnconfinedHarnessEgressEnvironmentMissingError",
)<{
  readonly code: "unconfined_harness_egress_environment_missing"
  readonly message: string
}> {}

export type SelectedHarnessEgressRoute = {
  readonly routeRef: RunnerHarnessEgressRoute
  readonly route: ProcessorHarnessEgressRoute
  readonly connectionId: string
  readonly credentialVersionId: string | undefined
  readonly chosenFor: ChosenProviderConnection["chosenFor"]
}

const ProcessorHarnessCapabilitySchema = Schema.Struct({
  type: Schema.Literal("processor"),
  processorId: Schema.String,
  harnessId: Schema.optional(Schema.String),
  harnessEgressRoutes: Schema.optional(Schema.Unknown),
  unconfinedEgress: Schema.optional(Schema.Unknown),
})
const decodeProcessorHarnessCapability = Schema.decodeUnknownOption(
  ProcessorHarnessCapabilitySchema,
)

const ProcessorModelRouteCapabilitySchema = Schema.Struct({
  type: Schema.Literal("processor"),
  processorId: Schema.String,
  harnessId: Schema.optional(Schema.String),
  modelRouteSources: Schema.optional(Schema.Array(Schema.String)),
  harnessEgressRoutes: Schema.optional(Schema.Unknown),
})
const decodeProcessorModelRouteCapability = Schema.decodeUnknownOption(
  ProcessorModelRouteCapabilitySchema,
)

export function harnessPluginIds(
  sources: ReadonlyArray<
    Pick<GatewayPluginRuntimeSource, "providers" | "pluginId">
  >,
  processorIds: ReadonlySet<string>,
): ReadonlyArray<string> {
  return sources.flatMap((source) =>
    sourceProviderCapabilityDeclarations(source, "processor").some(
      (capability) => {
        const decoded = decodeProcessorHarnessCapability(capability)
        return (
          Option.isSome(decoded) && processorIds.has(decoded.value.processorId)
        )
      },
    )
      ? [source.pluginId]
      : [],
  )
}

export function processorUsesModelGraphEgress(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
}): boolean {
  const capabilities = input.sources.flatMap((source) =>
    sourceProviderCapabilities(source, "processor").flatMap((capability) => {
      const decoded = decodeProcessorModelRouteCapability(capability)
      return Option.isSome(decoded) &&
        decoded.value.processorId === input.processorId
        ? [decoded.value]
        : []
    }),
  )
  const capability = capabilities[0]
  return (
    capabilities.length === 1 &&
    capability !== undefined &&
    Boolean(capability.harnessId?.trim()) &&
    capability.harnessEgressRoutes === undefined &&
    (capability.modelRouteSources ?? []).includes("model_graph_provider") &&
    !(capability.modelRouteSources ?? []).includes("processor_native")
  )
}

const UnconfinedHarnessEgressSchema = Schema.Literals(["ambient", "brokered"])
type UnconfinedHarnessEgress = Schema.Schema.Type<
  typeof UnconfinedHarnessEgressSchema
>
const decodeUnconfinedHarnessEgress = Schema.decodeUnknownOption(
  UnconfinedHarnessEgressSchema,
)

type ProcessorHarnessDeclaration = {
  readonly harnessId: string | undefined
  readonly harnessEgressRoutes: unknown
  readonly unconfinedEgress: UnconfinedHarnessEgress
}

export function decodeDeclaredUnconfinedHarnessEgress(input: {
  readonly processorId: string
  readonly declared: unknown
}): Result.Result<UnconfinedHarnessEgress, string> {
  if (input.declared === undefined) return Result.succeed("brokered")
  const decoded = decodeUnconfinedHarnessEgress(input.declared)
  return Option.isSome(decoded)
    ? Result.succeed(decoded.value)
    : Result.fail(
        `Processor ${input.processorId} declares an unknown unconfined egress posture.`,
      )
}

function declaredUnconfinedEgress(input: {
  readonly processorId: string
  readonly declared: unknown
}): Effect.Effect<UnconfinedHarnessEgress, HarnessEgressRoutesError> {
  const decoded = decodeDeclaredUnconfinedHarnessEgress(input)
  return Result.isSuccess(decoded)
    ? Effect.succeed(decoded.success)
    : Effect.fail(
        new HarnessEgressRoutesError({
          processorId: input.processorId,
          message: decoded.failure,
        }),
      )
}

function processorHarnessDeclaration(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
}): Effect.Effect<
  ProcessorHarnessDeclaration | undefined,
  HarnessEgressRoutesError
> {
  const declarations = input.sources.flatMap((source) =>
    sourceProviderCapabilities(source, "processor").flatMap((capability) => {
      const decoded = decodeProcessorHarnessCapability(capability)
      return Option.isSome(decoded) &&
        decoded.value.processorId === input.processorId &&
        decoded.value.harnessEgressRoutes !== undefined
        ? [
            {
              harnessId: decoded.value.harnessId?.trim() || undefined,
              harnessEgressRoutes: decoded.value.harnessEgressRoutes,
              unconfinedEgress: decoded.value.unconfinedEgress,
            },
          ]
        : []
    }),
  )
  if (declarations.length > 1)
    return Effect.fail(
      new HarnessEgressRoutesError({
        processorId: input.processorId,
        message: `Processor ${input.processorId} has more than one harness egress route declaration.`,
      }),
    )
  const declaration = declarations[0]
  if (declaration === undefined) return Effect.succeed(undefined)
  return declaredUnconfinedEgress({
    processorId: input.processorId,
    declared: declaration.unconfinedEgress,
  }).pipe(
    Effect.map((unconfinedEgress) => ({
      harnessId: declaration.harnessId,
      harnessEgressRoutes: declaration.harnessEgressRoutes,
      unconfinedEgress,
    })),
  )
}

export function attemptHarnessEgressRoutes(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
}): Effect.Effect<
  FrozenProcessorHarnessEgressRoutes | undefined,
  HarnessEgressRoutesError
> {
  return Effect.gen(function* () {
    const declaration = yield* processorHarnessDeclaration(input)
    if (declaration === undefined) return undefined
    return yield* freezeProcessorHarnessEgressRoutes({
      processorId: input.processorId,
      declarations: declaration.harnessEgressRoutes,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new HarnessEgressRoutesError({
            processorId: input.processorId,
            message: `Processor ${input.processorId} declares invalid harness egress routes: ${cause.message}`,
          }),
      ),
    )
  })
}

/**
 * How an unconfined run of the processor reaches its model: "brokered" (the
 * default) egresses through a selected harness route, while "ambient" runs the
 * owner's own installation with their own sign-in and opens no Outer egress.
 */
function processorUnconfinedHarnessEgress(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
}): Effect.Effect<UnconfinedHarnessEgress, HarnessEgressRoutesError> {
  return Effect.gen(function* () {
    return (
      (yield* processorHarnessDeclaration(input))?.unconfinedEgress ??
      "brokered"
    )
  })
}

/**
 * The frozen harness egress routes an Attempt selects its model route from, or
 * undefined when the Attempt selects none: the processor is not a harness, its
 * executor class opens no harness egress, or it runs unconfined on the owner's
 * own sign-in.
 */
export function attemptHarnessEgressRoutesForExecution(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
  readonly harnessId: string | undefined
  readonly executorClass: ExecutorClass | undefined
}): Effect.Effect<
  FrozenProcessorHarnessEgressRoutes | undefined,
  HarnessEgressRoutesError
> {
  return Effect.gen(function* () {
    if (!input.harnessId) return undefined
    if (input.executorClass === "boundary_verified")
      return yield* attemptHarnessEgressRoutes(input)
    if (input.executorClass !== "unconfined") return undefined
    if ((yield* processorUnconfinedHarnessEgress(input)) === "ambient")
      return undefined
    return yield* attemptHarnessEgressRoutes(input)
  })
}

function admittedHarnessEgressRoutes(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
  readonly executorClass: ExecutorClass
}): Effect.Effect<
  FrozenProcessorHarnessEgressRoutes | undefined,
  HarnessEgressRoutesError
> {
  return Effect.gen(function* () {
    const declaration = yield* processorHarnessDeclaration(input)
    return yield* attemptHarnessEgressRoutesForExecution({
      ...input,
      harnessId: declaration?.harnessId,
    })
  })
}

function admittedKind(
  route: ProcessorHarnessEgressRoute,
  profile: ExecutionProviderAuthProfile,
) {
  return (
    profile.connected &&
    profile.credentialType !== null &&
    route.credentialKinds.includes(profile.credentialType)
  )
}

function credentialReadFailed(input: {
  readonly route: ProcessorHarnessEgressRoute
  readonly processorId: string
}) {
  return Effect.mapError((cause: ProviderCredentialCatalogError) =>
    cause.reason === "chosen_unavailable"
      ? new HarnessEgressCredentialMissingError({
          code: "harness_egress_credential_missing",
          processorId: input.processorId,
          credentialProviderIds: [input.route.credentialProviderId],
          chosenLoginRefused: true,
          message: cause.message,
        })
      : new HarnessEgressCredentialUnavailableError({
          code: "harness_egress_credential_unavailable",
          processorId: input.processorId,
          credentialProviderId: input.route.credentialProviderId,
          message: `The ${input.route.credentialProviderId} credential for processor ${input.processorId} could not be read: ${cause.message}`,
        }),
  )
}

function unavailableAsNone<A>(
  effect: Effect.Effect<A, ProviderCredentialCatalogError>,
) {
  return effect.pipe(
    Effect.map(Option.some),
    Effect.catchIf(
      (error) => error.reason === "unavailable",
      () => Effect.succeed(Option.none<A>()),
    ),
  )
}

function usableConnection(input: {
  readonly route: ProcessorHarnessEgressRoute
  readonly processorId: string
  readonly resolveProvider: ProviderConnectionResolver
}) {
  return unavailableAsNone(
    input.resolveProvider(input.route.credentialProviderId),
  ).pipe(
    Effect.map(
      Option.filter((connection) =>
        admittedKind(input.route, connection.profile),
      ),
    ),
    credentialReadFailed(input),
  )
}

export function selectHarnessEgressRoute(input: {
  readonly processorId: string
  readonly frozen: FrozenProcessorHarnessEgressRoutes | undefined
  readonly personId: string
  readonly actingPersonId: string
  readonly credentials: ProviderCredentialCatalogApi
  readonly modelRouteId?: string | undefined
  readonly agentId?: string | undefined
  readonly spaceId?: string | undefined
}): Effect.Effect<
  SelectedHarnessEgressRoute,
  | HarnessEgressRouteUndeclaredError
  | HarnessEgressCredentialMissingError
  | HarnessEgressCredentialUnavailableError
> {
  return Effect.gen(function* () {
    const frozen = yield* declaredHarnessEgressRoutes(input)
    const declared = harnessEgressRoutesInPreferenceOrder(frozen)
    const forModel = declared
      .filter(
        (route) =>
          route.routeId === input.modelRouteId ||
          input.modelRouteId?.startsWith(`${route.routeId}/`),
      )
      .sort((left, right) => right.routeId.length - left.routeId.length)
      .slice(0, 1)
    const use = yield* input.credentials
      .agentHarness({
        personId: input.personId,
        processorId: input.processorId,
        agentId: input.agentId,
        spaceId: input.spaceId,
      })
      .pipe(
        Effect.map((harness) => harness?.use),
        Effect.orElseSucceed(() => undefined),
      )
    const candidates = forModel.length > 0 ? forModel : declared
    const preferred = candidates.filter(
      (route) => route.credentialProviderId === use,
    )
    const routes = (preferred.length > 0 ? preferred : candidates).filter(
      (route) =>
        input.actingPersonId === input.personId ||
        route.credentialPresentation.kind !== "harness_held",
    )
    const usable: Array<{
      readonly route: ProcessorHarnessEgressRoute
      readonly connectionId: string
      readonly credentialVersionId: string | undefined
      readonly selected: boolean
    }> = []
    const firstRoute = routes[0]
    const resolveProvider: ProviderConnectionResolver | undefined =
      firstRoute === undefined
        ? undefined
        : yield* input.credentials
            .resolverFor({
              personId: input.personId,
              processorId: input.processorId,
              agentId: input.agentId,
              spaceId: input.spaceId,
            })
            .pipe(
              credentialReadFailed({
                route: firstRoute,
                processorId: input.processorId,
              }),
            )
    if (resolveProvider !== undefined)
      for (const route of routes) {
        const connection = yield* usableConnection({
          route,
          processorId: input.processorId,
          resolveProvider,
        })
        if (Option.isSome(connection))
          usable.push({
            route,
            connectionId: connection.value.connectionId,
            credentialVersionId:
              connection.value.profile.credentialRef?.credentialVersionId,
            selected: connection.value.selected,
          })
      }
    const chosen = usable.find((candidate) => candidate.selected) ?? usable[0]
    if (chosen !== undefined)
      return {
        routeRef: {
          accessProviderId: frozen.processorId,
          routeId: chosen.route.routeId,
        },
        route: chosen.route,
        connectionId: chosen.connectionId,
        credentialVersionId: chosen.credentialVersionId,
        chosenFor: { processorId: input.processorId, agentId: input.agentId },
      }
    const credentialProviderIds = [
      ...new Set(routes.map((route) => route.credentialProviderId)),
    ]
    return yield* Effect.fail(
      new HarnessEgressCredentialMissingError({
        code: "harness_egress_credential_missing",
        processorId: input.processorId,
        credentialProviderIds,
        chosenLoginRefused: false,
        message: `This computer has no ${credentialProviderIds.join(" or ")} sign-in or key this Task may use.`,
      }),
    )
  })
}

export function harnessSignIn(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
  readonly executorClass: ExecutorClass
  readonly personId: string
  readonly actingPersonId: string
  readonly agentId: string | undefined
  readonly credentials: ProviderCredentialCatalogApi
  readonly spaceId?: string | undefined
}) {
  return Effect.gen(function* () {
    const frozen = yield* admittedHarnessEgressRoutes(input)
    if (frozen === undefined) return undefined
    const selected = yield* selectHarnessEgressRoute({
      processorId: frozen.processorId,
      frozen,
      personId: input.personId,
      actingPersonId: input.actingPersonId,
      credentials: input.credentials,
      agentId: input.agentId,
      spaceId: input.spaceId,
    })
    return selected.route.credentialProviderId
  }).pipe(Effect.orElseSucceed(() => undefined))
}

export function harnessModelConnectionMissing(input: {
  readonly sources: ReadonlyArray<Pick<GatewayPluginRuntimeSource, "providers">>
  readonly processorId: string
  readonly executorClass: ExecutorClass
  readonly personId: string
  readonly actingPersonId: string
  readonly credentials: ProviderCredentialCatalogApi
  readonly spaceId?: string | undefined
}): Effect.Effect<
  boolean,
  | HarnessEgressRoutesError
  | HarnessEgressRouteUndeclaredError
  | HarnessEgressCredentialUnavailableError
> {
  return Effect.gen(function* () {
    const frozen = yield* admittedHarnessEgressRoutes(input)
    if (frozen === undefined) return false
    return yield* selectHarnessEgressRoute({
      processorId: frozen.processorId,
      frozen,
      personId: input.personId,
      actingPersonId: input.actingPersonId,
      credentials: input.credentials,
      spaceId: input.spaceId,
    }).pipe(
      Effect.as(false),
      Effect.catchTag("HarnessEgressCredentialMissingError", () =>
        Effect.succeed(true),
      ),
    )
  })
}

export function harnessModelTransportAdmission(input: {
  readonly frozen: FrozenProcessorHarnessEgressRoutes
  readonly selected: SelectedHarnessEgressRoute
}) {
  return {
    harnessEgressRoutes: input.frozen,
    credentialConnection: harnessEgressCredentialConnection(input.selected),
  }
}

export function harnessEgressCredentialConnection(
  selected: SelectedHarnessEgressRoute,
): ChosenProviderConnection {
  return {
    providerId: selected.route.credentialProviderId,
    connectionId: selected.connectionId,
    chosenFor: selected.chosenFor,
  }
}

function declaredHarnessEgressRoutes(input: {
  readonly processorId: string
  readonly frozen: FrozenProcessorHarnessEgressRoutes | undefined
}): Effect.Effect<
  FrozenProcessorHarnessEgressRoutes,
  HarnessEgressRouteUndeclaredError
> {
  const frozen = input.frozen
  return frozen && frozen.processorId === input.processorId
    ? Effect.succeed(frozen)
    : Effect.fail(
        new HarnessEgressRouteUndeclaredError({
          code: "harness_egress_route_undeclared",
          processorId: input.processorId,
          message: `Processor ${input.processorId} declares no harness egress route, so it has no model egress.`,
        }),
      )
}

/**
 * The model-egress caller an Attempt's processor may open. A boundary-verified
 * processor egresses as a confined caller; an unconfined harness egresses only
 * through a selected harness route and only under the owner run its Attempt was
 * admitted with; anything else has no model egress.
 */
export function processorModelEgressCaller(input: {
  readonly executorClass: ExecutorClass | undefined
  readonly harnessRouteSelected: boolean
  readonly modelGraphRouteSelected: boolean
  readonly place:
    | { readonly spaceId: string; readonly placeId: string }
    | undefined
  readonly identity: Omit<
    Extract<
      ModelEgressTaskCaller,
      { readonly executorClass: "witnessed" | "boundary_verified" }
    >,
    "kind" | "executorClass"
  >
}): Effect.Effect<
  ModelEgressTaskCaller | undefined,
  UnconfinedHarnessEgressEnvironmentMissingError
> {
  if (input.executorClass === "boundary_verified")
    return Effect.succeed({
      kind: "task",
      executorClass: "boundary_verified",
      ...input.identity,
    })
  if (
    input.executorClass !== "unconfined" ||
    (!input.harnessRouteSelected && !input.modelGraphRouteSelected)
  )
    return Effect.succeed(undefined)
  return input.place
    ? Effect.succeed({
        kind: "task",
        executorClass: "unconfined",
        ...input.identity,
        place: input.place,
      })
    : Effect.fail(
        new UnconfinedHarnessEgressEnvironmentMissingError({
          code: "unconfined_harness_egress_environment_missing",
          message:
            "Unconfined harness model egress requires the admitted Task place.",
        }),
      )
}
