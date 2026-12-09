import { Context, Effect, Layer, Ref, Schema } from "effect"

import {
  ModelAuthMethodSchema,
  type ModelCapabilities,
  ModelCapabilitiesSchema,
  ModelGraphIdSchema,
  ModelProtocolSchema,
  type ModelRouteRef,
  ModelRouteRefSchema,
  ProcessorRouteCompatibilitySchema,
  type RouteAvailability,
  RouteAvailabilitySchema,
} from "./types.js"

const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)
const OptionalGeneration = Schema.optional(NonNegativeInteger)
const OptionalUnknownRecord = Schema.optional(
  Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
)
type RouteAvailabilityMetadata = NonNullable<
  Schema.Schema.Type<typeof OptionalUnknownRecord>
>

export const RouteAvailabilityCacheKeySchema = Schema.Struct({
  modelRouteRef: ModelRouteRefSchema,
  processorId: ModelGraphIdSchema,
  modelGraphGeneration: OptionalGeneration,
  authGeneration: OptionalGeneration,
  spaceGeneration: OptionalGeneration,
  pluginStateGeneration: OptionalGeneration,
  routeFingerprint: Schema.optional(Schema.String),
  processorFingerprint: Schema.optional(Schema.String),
})
export type RouteAvailabilityCacheKey = Schema.Schema.Type<
  typeof RouteAvailabilityCacheKeySchema
>

export const RouteAvailabilityRouteInputSchema = Schema.Struct({
  modelRouteRef: ModelRouteRefSchema,
  protocols: Schema.optional(Schema.Array(ModelProtocolSchema)),
  authMethods: Schema.optional(Schema.Array(ModelAuthMethodSchema)),
  capabilities: Schema.optional(ModelCapabilitiesSchema),
  metadata: OptionalUnknownRecord,
})
export type RouteAvailabilityRouteInput = Schema.Schema.Type<
  typeof RouteAvailabilityRouteInputSchema
>

export const RouteAvailabilityInputSchema = Schema.Struct({
  route: RouteAvailabilityRouteInputSchema,
  processorCompatibility: ProcessorRouteCompatibilitySchema,
  authAvailable: Schema.optional(Schema.Boolean),
  spaceAllowed: Schema.optional(Schema.Boolean),
  pluginAvailable: Schema.optional(Schema.Boolean),
  cacheKey: Schema.optional(RouteAvailabilityCacheKeySchema),
  metadata: OptionalUnknownRecord,
})
export type RouteAvailabilityInput = Schema.Schema.Type<
  typeof RouteAvailabilityInputSchema
>

export const decodeRouteAvailabilityInput = Schema.decodeUnknownSync(
  RouteAvailabilityInputSchema,
)

function routeRefKey(ref: ModelRouteRef): string {
  return `${ref.accessProviderId}/${ref.routeId}`
}

function uniqueSorted(values: Iterable<string>) {
  return [
    ...new Set([...values].map((value) => value.trim()).filter(Boolean)),
  ].sort((left, right) => left.localeCompare(right))
}

function hasIntersection(
  required: ReadonlyArray<string> | undefined,
  offered: ReadonlyArray<string>,
) {
  if (!required || required.length === 0) return true
  const offeredSet = new Set(offered)
  return required.some((value) => offeredSet.has(value))
}

function routeProtocols(route: Pick<RouteAvailabilityRouteInput, "protocols">) {
  return uniqueSorted(
    (route.protocols ?? []).map((protocol) => protocol.protocolId),
  )
}

function routeEndpointSemantics(
  route: Pick<RouteAvailabilityRouteInput, "protocols">,
) {
  return uniqueSorted(
    (route.protocols ?? []).flatMap(
      (protocol) => protocol.endpointSemantics ?? [],
    ),
  )
}

function routeAuthMethods(
  route: Pick<RouteAvailabilityRouteInput, "authMethods">,
) {
  return uniqueSorted(
    (route.authMethods ?? []).flatMap((method) => [
      method.methodId,
      method.kind,
    ]),
  )
}

function routeInputModalities(capabilities: ModelCapabilities | undefined) {
  return uniqueSorted(capabilities?.inputModalities ?? [])
}

function routeOutputModalities(capabilities: ModelCapabilities | undefined) {
  return uniqueSorted(capabilities?.outputModalities ?? [])
}

function routeToolModes(capabilities: ModelCapabilities | undefined) {
  return uniqueSorted(capabilities?.toolModes ?? [])
}

function routeReasoningFormats(capabilities: ModelCapabilities | undefined) {
  return uniqueSorted(capabilities?.reasoningFormats ?? [])
}

function routeRefAllowed(input: {
  readonly allowed: ReadonlyArray<ModelRouteRef> | undefined
  readonly routeRef: ModelRouteRef
}) {
  if (!input.allowed || input.allowed.length === 0) return true
  const key = routeRefKey(input.routeRef)
  return input.allowed.some((ref) => routeRefKey(ref) === key)
}

function unavailable(input: {
  readonly route: RouteAvailabilityRouteInput
  readonly reason: string
  readonly metadata?: RouteAvailabilityMetadata
}): RouteAvailability {
  return RouteAvailabilitySchema.make({
    modelRouteRef: input.route.modelRouteRef,
    status: "unavailable",
    unavailableReason: input.reason,
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  })
}

export function evaluateRouteAvailability(
  input: RouteAvailabilityInput,
): RouteAvailability {
  const route = input.route
  const processor = input.processorCompatibility
  if (input.pluginAvailable === false) {
    return unavailable({ route, reason: "plugin_unavailable" })
  }
  if (input.spaceAllowed === false) {
    return unavailable({ route, reason: "route_disallowed_by_space_policy" })
  }
  if (input.authAvailable === false) {
    return unavailable({ route, reason: "route_auth_unavailable" })
  }
  if (
    !routeRefAllowed({
      allowed: processor.modelRouteRefs,
      routeRef: route.modelRouteRef,
    })
  ) {
    return unavailable({ route, reason: "route_not_supported_by_processor" })
  }
  if (!hasIntersection(processor.supportedProtocols, routeProtocols(route))) {
    return unavailable({ route, reason: "route_protocol_not_supported" })
  }
  if (
    !hasIntersection(
      processor.supportedEndpointSemantics,
      routeEndpointSemantics(route),
    )
  ) {
    return unavailable({
      route,
      reason: "route_endpoint_semantics_not_supported",
    })
  }
  if (
    !hasIntersection(processor.supportedAuthMethods, routeAuthMethods(route))
  ) {
    return unavailable({ route, reason: "route_auth_method_not_supported" })
  }
  if (
    !hasIntersection(
      processor.supportedInputModalities,
      routeInputModalities(route.capabilities),
    )
  ) {
    return unavailable({ route, reason: "route_input_not_supported" })
  }
  if (
    !hasIntersection(
      processor.supportedOutputModalities,
      routeOutputModalities(route.capabilities),
    )
  ) {
    return unavailable({ route, reason: "route_output_not_supported" })
  }
  if (
    !hasIntersection(
      processor.supportedToolModes,
      routeToolModes(route.capabilities),
    )
  ) {
    return unavailable({ route, reason: "route_tool_mode_not_supported" })
  }
  if (
    !hasIntersection(
      processor.supportedReasoningFormats,
      routeReasoningFormats(route.capabilities),
    )
  ) {
    return unavailable({ route, reason: "route_reasoning_not_supported" })
  }
  return RouteAvailabilitySchema.make({
    modelRouteRef: route.modelRouteRef,
    status: "available",
    ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
  })
}

function cacheKey(input: RouteAvailabilityInput): string {
  const key = input.cacheKey ?? {
    modelRouteRef: input.route.modelRouteRef,
    processorId: input.processorCompatibility.processorId,
  }
  return JSON.stringify(key)
}

export type RouteAvailabilityServiceApi = {
  readonly resolve: (
    input: RouteAvailabilityInput,
  ) => Effect.Effect<RouteAvailability>
  readonly resolveCached: (
    input: RouteAvailabilityInput,
  ) => Effect.Effect<RouteAvailability>
  readonly clear: Effect.Effect<void>
}

export class RouteAvailabilityService extends Context.Service<
  RouteAvailabilityService,
  RouteAvailabilityServiceApi
>()("@outer/services/RouteAvailabilityService") {}

export const routeAvailabilityServiceLayer = Layer.effect(
  RouteAvailabilityService,
  Effect.gen(function* () {
    const cache = yield* Ref.make(new Map<string, RouteAvailability>())
    return RouteAvailabilityService.of({
      resolve: (input) => Effect.sync(() => evaluateRouteAvailability(input)),
      resolveCached: (input) =>
        Effect.gen(function* () {
          const key = cacheKey(input)
          const current = yield* Ref.get(cache)
          const cached = current.get(key)
          if (cached) return cached
          const resolved = evaluateRouteAvailability(input)
          yield* Ref.update(cache, (previous) => {
            const next = new Map(previous)
            next.set(key, resolved)
            return next
          })
          return resolved
        }),
      clear: Ref.set(cache, new Map()),
    })
  }),
)

export const emptyRouteAvailabilityServiceLayer = Layer.succeed(
  RouteAvailabilityService,
  RouteAvailabilityService.of({
    resolve: (input) => Effect.succeed(evaluateRouteAvailability(input)),
    resolveCached: (input) => Effect.succeed(evaluateRouteAvailability(input)),
    clear: Effect.void,
  }),
)
