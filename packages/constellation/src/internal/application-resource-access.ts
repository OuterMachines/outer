import { Context, Effect, Option, Ref, Schema } from "effect"

import {
  type ConstellationApplication,
  ConstellationApplicationTypeId,
} from "#contracts/application"

import type {
  ResourceDefinition,
  ResourceStateSchema,
} from "#contracts/resource"
import type { Projection } from "#contracts/projection"
import type { PartitionIdentity } from "#contracts/partition"
import {
  AdmittedSurfaceInstanceTypeId,
  type AdmittedSurfaceInstance,
} from "#contracts/surface-admission"
import type {
  DiagnosticConsumer,
  DiagnosticConsumerUnavailableError,
  DiagnosticTransportHealth,
} from "#internal/diagnostic-runtime"
import type { ApplicationActionAccess } from "#internal/application-action-access"
import type { PartitionSurfaceRegistry } from "#internal/partition-surface-registry"
import type { ResourceRuntimeCensus } from "#internal/resource-owner-registry"
import {
  inspectAdmittedSurfaceInstance,
  type AdmittedSurfaceInstanceInspection,
  type SurfaceAdmission,
} from "#internal/surface-admission"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ResourceMode = "request" | "observer"

interface ApplicationRuntimeCandidate {
  readonly [ConstellationApplicationTypeId]?: symbol
}

interface SurfaceRuntimeCandidate {
  readonly [AdmittedSurfaceInstanceTypeId]?: symbol
}

export interface ApplicationResourceInterest<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
> {
  readonly projection: Projection<
    ReturnType<typeof ResourceStateSchema<Value, Failure>>
  >
  readonly update: (
    encodedInput: Schema.Codec.Encoded<Input>,
  ) => Effect.Effect<
    Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>
  >
  readonly release: Effect.Effect<void>
}

export interface ApplicationResourceAcquire {
  <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    encodedInput: Schema.Codec.Encoded<Input>,
  ): Effect.Effect<ApplicationResourceInterest<Input, Value, Failure>>
}

export interface ApplicationResourceAccess {
  readonly acquire: ApplicationResourceAcquire
}

interface ApplicationResourceCensusReceipt {
  readonly census: Effect.Effect<ResourceRuntimeCensus>
}

export interface ApplicationVerificationGeneration {
  readonly identity: PartitionIdentity
  readonly registry: PartitionSurfaceRegistry
  readonly admission: SurfaceAdmission
  readonly resourceAcquireFor: (
    instance: AdmittedSurfaceInstance,
  ) => ApplicationResourceAcquire
  readonly actionAccessFor: (
    instance: AdmittedSurfaceInstance,
    assertCurrent: Effect.Effect<void>,
  ) => Effect.Effect<ApplicationActionAccess>
  readonly resourceCensus: Effect.Effect<ResourceRuntimeCensus>
}

export interface ApplicationDiagnosticObservationPort {
  readonly acquireConsumer: Effect.Effect<
    DiagnosticConsumer,
    DiagnosticConsumerUnavailableError
  >
  readonly health: Effect.Effect<DiagnosticTransportHealth>
}

export interface ApplicationRuntimeInspection {
  readonly open: Ref.Ref<boolean>
  readonly diagnosticObservation: ApplicationDiagnosticObservationPort
  readonly currentGeneration: Effect.Effect<
    Option.Option<ApplicationVerificationGeneration>
  >
  readonly issuedSurfaces: WeakMap<object, AdmittedSurfaceInstanceInspection>
  readonly withCurrentPartition: <A>(
    identity: PartitionIdentity,
    use: (partition: {
      readonly identity: PartitionIdentity
      readonly surfaces: PartitionSurfaceRegistry
    }) => Effect.Effect<A>,
  ) => Effect.Effect<
    | { readonly _tag: "application-closed" }
    | { readonly _tag: "partition-not-current" }
    | { readonly _tag: "current"; readonly value: A }
  >
}

const ConstellationApplicationMint = Object.freeze({})
const applicationRuntimeInspections = new WeakMap<
  object,
  ApplicationRuntimeInspection
>()

class ConstellationApplicationImplementation implements ConstellationApplication {
  readonly [ConstellationApplicationTypeId]: typeof ConstellationApplicationTypeId =
    ConstellationApplicationTypeId

  constructor(
    mint: typeof ConstellationApplicationMint,
    inspection: ApplicationRuntimeInspection,
  ) {
    if (mint !== ConstellationApplicationMint) {
      throw new TypeError(
        "Constellation applications can only be minted by the Host factory.",
      )
    }
    applicationRuntimeInspections.set(this, inspection)
  }
}

const inspectApplicationRuntime = (
  candidate: ApplicationRuntimeCandidate,
): Option.Option<ApplicationRuntimeInspection> => {
  return Option.fromNullishOr(applicationRuntimeInspections.get(candidate))
}

export const makeConstellationApplication = (
  inspection: ApplicationRuntimeInspection,
): ConstellationApplication =>
  new ConstellationApplicationImplementation(
    ConstellationApplicationMint,
    inspection,
  )

export const inspectApplicationDiagnosticObservationPort = (
  application: ApplicationRuntimeCandidate,
): Effect.Effect<Option.Option<ApplicationDiagnosticObservationPort>> => {
  const inspection = inspectApplicationRuntime(application)
  if (Option.isNone(inspection)) return Effect.succeed(Option.none())
  return Ref.get(inspection.value.open).pipe(
    Effect.map((open) =>
      open
        ? Option.some(inspection.value.diagnosticObservation)
        : Option.none(),
    ),
  )
}

export const withCurrentApplicationSurface = <A>(
  application: ApplicationRuntimeCandidate,
  candidate: SurfaceRuntimeCandidate,
  use: (
    inspection: AdmittedSurfaceInstanceInspection,
    generation: ApplicationVerificationGeneration,
  ) => Effect.Effect<A>,
): Effect.Effect<Option.Option<A>> => {
  const surfaceOwner = candidate
  const inspectedApplication = inspectApplicationRuntime(application)
  const inspectedSurface = !hasAdmittedSurfaceType(surfaceOwner)
    ? Option.none()
    : inspectAdmittedSurfaceInstance(surfaceOwner)
  if (Option.isNone(inspectedApplication) || Option.isNone(inspectedSurface)) {
    return Effect.succeed(Option.none())
  }
  return Effect.gen(function* () {
    if (
      inspectedApplication.value.issuedSurfaces.get(surfaceOwner) !==
      inspectedSurface.value
    ) {
      return Option.none<A>()
    }
    const generation = yield* inspectedApplication.value.currentGeneration
    if (Option.isNone(generation)) return Option.none<A>()
    const current = yield* inspectedApplication.value.withCurrentPartition(
      generation.value.identity,
      ({ surfaces }) =>
        Effect.gen(function* () {
          if (
            !(yield* Ref.get(inspectedApplication.value.open)) ||
            inspectedSurface.value.registry !== surfaces ||
            generation.value.registry !== surfaces ||
            !(yield* generation.value.admission.isCurrent(surfaceOwner))
          ) {
            return Option.none<A>()
          }
          return Option.some(
            yield* use(inspectedSurface.value, generation.value),
          )
        }),
    )
    return current._tag === "current" ? current.value : Option.none<A>()
  })
}

export const inspectCurrentApplicationSurface = (
  application: ApplicationRuntimeCandidate,
  candidate: SurfaceRuntimeCandidate,
): Effect.Effect<Option.Option<AdmittedSurfaceInstanceInspection>> => {
  return withCurrentApplicationSurface(application, candidate, (inspection) =>
    Effect.succeed(inspection),
  )
}

const hasAdmittedSurfaceType = (
  candidate: SurfaceRuntimeCandidate,
): candidate is AdmittedSurfaceInstance =>
  AdmittedSurfaceInstanceTypeId in candidate &&
  candidate[AdmittedSurfaceInstanceTypeId] === AdmittedSurfaceInstanceTypeId

export const inspectCurrentApplicationResourceAccess = (
  application: ApplicationRuntimeCandidate,
  candidate: SurfaceRuntimeCandidate,
): Effect.Effect<Option.Option<ApplicationResourceAccess>> => {
  if (!hasAdmittedSurfaceType(candidate)) {
    return Effect.succeed(Option.none())
  }
  return withCurrentApplicationSurface(
    application,
    candidate,
    (_inspection, generation) =>
      Effect.succeed(
        issueApplicationResourceAccess({
          assertCurrent: withCurrentApplicationSurface(
            application,
            candidate,
            () => Effect.void,
          ).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.die(
                    new TypeError(
                      "Resource access requires this application's current admitted Surface instance.",
                    ),
                  ),
                onSome: Effect.succeed,
              }),
            ),
          ),
          acquire: generation.resourceAcquireFor(candidate),
        }),
      ),
  )
}

export const inspectCurrentApplicationResourceCensusReceipt = (
  application: ApplicationRuntimeCandidate,
  candidate: SurfaceRuntimeCandidate,
): Effect.Effect<Option.Option<ApplicationResourceCensusReceipt>> => {
  if (!hasAdmittedSurfaceType(candidate)) {
    return Effect.succeed(Option.none())
  }
  return withCurrentApplicationSurface(
    application,
    candidate,
    (_inspection, generation) =>
      Effect.succeed(Object.freeze({ census: generation.resourceCensus })),
  )
}

const issuedApplicationResourceAccesses = new WeakSet<object>()

export const issueApplicationResourceAccess = (options: {
  readonly assertCurrent: Effect.Effect<void>
  readonly acquire: ApplicationResourceAcquire
}): ApplicationResourceAccess => {
  const acquire: ApplicationResourceAcquire = <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    encodedInput: Schema.Codec.Encoded<Input>,
  ): Effect.Effect<ApplicationResourceInterest<Input, Value, Failure>> =>
    options.assertCurrent.pipe(
      Effect.andThen(
        Effect.suspend(() => options.acquire(definition, encodedInput)),
      ),
      Effect.map((interest) => ({
        projection: interest.projection,
        update: (nextInput) =>
          options.assertCurrent.pipe(
            Effect.andThen(Effect.suspend(() => interest.update(nextInput))),
          ),
        release: interest.release,
      })),
    )
  const access: ApplicationResourceAccess = Object.freeze({ acquire })
  issuedApplicationResourceAccesses.add(access)
  return access
}
