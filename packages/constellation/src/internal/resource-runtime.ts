import { Cause, Context, Effect, Exit, Option, Schema, Semaphore } from "effect"

import {
  type ResourceDefinition,
  type ResourceRequiredServices,
  ResourceStateSchema,
} from "#contracts/resource"
import type { AdmittedSurfaceInstance } from "#contracts/surface-admission"
import type { Projection } from "#contracts/projection"
import {
  inspectResourceDefinition,
  type ResourceDefinitionInspection,
} from "#internal/resource-definition"
import {
  ResourceOwnerRegistry,
  type PreparedResourceAdmission,
  type ResourceInterestRecord,
  type ResourceRuntimeCensus,
} from "#internal/resource-owner-registry"
import type {
  PartitionSurfaceRegistry,
  SurfaceDefectRecipient,
  SurfaceScopeOwner,
} from "#internal/partition-surface-registry"
import type {
  ApplicationResourceAcquire,
  ApplicationResourceInterest,
} from "#internal/application-resource-access"
import { isSynchronousRenderActive } from "#internal/render-phase"
import { inspectAdmittedSurfaceInstance } from "#internal/surface-admission"
import type { ProductReadGraphResourcePort } from "#internal/partition-read-graph"

type ContextFreeCodec = Schema.Codec<unknown, unknown>
type CanonicalResourceKeyCodec = Schema.Codec<unknown, string>
type ServiceTags = ReadonlyArray<Context.Service.Any>
type ResourceMode = "request" | "observer"

const routeDefectCause = <A, R>(
  recipient: SurfaceDefectRecipient,
  effect: Effect.Effect<A, never, R>,
): Effect.Effect<A, never, R> =>
  effect.pipe(
    Effect.catchCause((cause) =>
      Cause.hasDies(cause)
        ? recipient.offer(cause).pipe(Effect.andThen(Effect.failCause(cause)))
        : Effect.failCause(cause),
    ),
  )

const selectRequiredContext = <Requires extends ServiceTags, Services>(
  requires: Requires,
  source: Context.Context<Services>,
): Context.Context<ResourceRequiredServices<Requires>> => {
  const selected = new Map<string, unknown>()
  for (const service of requires) {
    if (!source.mapUnsafe.has(service.key)) {
      throw new Error(`Missing declared Resource service ${service.key}.`)
    }
    selected.set(service.key, source.mapUnsafe.get(service.key))
  }
  return Context.makeUnsafe<ResourceRequiredServices<Requires>>(selected)
}

const rejectRenderStartedRequest: Effect.Effect<void> = Effect.suspend(() =>
  isSynchronousRenderActive()
    ? Effect.die(
        new Error(
          "Resource requests cannot start during render; read tagged Resource state instead.",
        ),
      )
    : Effect.void,
)

interface ResourceRuntimeInterest<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
> {
  readonly projection: Projection<
    ReturnType<typeof ResourceStateSchema<Value, Failure>>
  >
  readonly update: (
    encodedInput: Schema.Codec.Encoded<Input>,
  ) => Effect.Effect<
    Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>,
    never,
    ResourceRequiredServices<Requires>
  >
  readonly release: Effect.Effect<void>
}

interface PartitionResourceRuntime {
  readonly acquire: <
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    instance: AdmittedSurfaceInstance,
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
  ) => Effect.Effect<
    ResourceRuntimeInterest<Input, Value, Failure, Requires>,
    never,
    ResourceRequiredServices<Requires>
  >
  readonly defectRecipient: (
    instance: AdmittedSurfaceInstance,
  ) => Effect.Effect<SurfaceDefectRecipient>
  readonly inspect: Effect.Effect<ResourceRuntimeCensus>
  readonly close: Effect.Effect<void>
}

class ResourceRuntimeInterestImplementation<
  Input extends ContextFreeCodec,
  Value extends ContextFreeCodec,
  Failure extends ContextFreeCodec,
  Requires extends ServiceTags,
  Key extends CanonicalResourceKeyCodec,
  Mode extends ResourceMode,
  Facts extends ContextFreeCodec = never,
> implements ResourceRuntimeInterest<Input, Value, Failure, Requires> {
  readonly #runtime: ResourceRuntimeImplementation
  readonly #instance: AdmittedSurfaceInstance
  readonly #definition: ResourceDefinition<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >
  readonly #record: ResourceInterestRecord<
    Input,
    Value,
    Failure,
    Requires,
    Key,
    Mode,
    Facts
  >

  constructor(options: {
    readonly runtime: ResourceRuntimeImplementation
    readonly instance: AdmittedSurfaceInstance
    readonly definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >
    readonly record: ResourceInterestRecord<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >
  }) {
    this.#runtime = options.runtime
    this.#instance = options.instance
    this.#definition = options.definition
    this.#record = options.record
  }

  get projection(): Projection<
    ReturnType<typeof ResourceStateSchema<Value, Failure>>
  > {
    return this.#record.projection
  }

  update(
    encodedInput: Schema.Codec.Encoded<Input>,
  ): Effect.Effect<
    Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>,
    never,
    ResourceRequiredServices<Requires>
  > {
    return this.#runtime.update(
      this.#instance,
      this.#definition,
      this.#record,
      encodedInput,
    )
  }

  get release(): Effect.Effect<void> {
    return this.#runtime.release(this.#record)
  }
}

class ResourceRuntimeImplementation implements PartitionResourceRuntime {
  readonly #surfaceRegistry: PartitionSurfaceRegistry
  readonly #registry: ResourceOwnerRegistry

  constructor(
    surfaceRegistry: PartitionSurfaceRegistry,
    registry: ResourceOwnerRegistry,
  ) {
    this.#surfaceRegistry = surfaceRegistry
    this.#registry = registry
  }

  acquire<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    instance: AdmittedSurfaceInstance,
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
  ): Effect.Effect<
    ResourceRuntimeInterest<Input, Value, Failure, Requires>,
    never,
    ResourceRequiredServices<Requires>
  > {
    const registry = this.#registry
    return Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const surface = yield* this.#currentSurface(instance)
        const recipient =
          yield* this.#surfaceRegistry.defectRecipientFor(surface)
        yield* routeDefectCause(recipient, rejectRenderStartedRequest)
        return yield* surface.runResource(
          Effect.gen({ self: this }, function* () {
            const prepared = yield* routeDefectCause(
              recipient,
              this.#prepare(definition, encodedInput, recipient, surface),
            )
            const record = yield* Effect.acquireRelease(
              registry.acquire(prepared),
              (admitted) => registry.release(admitted),
            )
            return new ResourceRuntimeInterestImplementation({
              runtime: this,
              instance,
              definition,
              record,
            })
          }),
        )
      }),
    )
  }

  update<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    instance: AdmittedSurfaceInstance,
    definition: ResourceDefinition<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    record: ResourceInterestRecord<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    encodedInput: Schema.Codec.Encoded<Input>,
  ): Effect.Effect<
    Projection<ReturnType<typeof ResourceStateSchema<Value, Failure>>>,
    never,
    ResourceRequiredServices<Requires>
  > {
    const registry = this.#registry
    return Effect.gen({ self: this }, function* () {
      const surface = yield* this.#currentSurface(instance)
      const recipient = record.recipient
      yield* routeDefectCause(recipient, rejectRenderStartedRequest)
      return yield* surface.runResource(
        Effect.gen({ self: this }, function* () {
          const prepared = yield* routeDefectCause(
            recipient,
            this.#prepare(definition, encodedInput, recipient, surface),
          )
          yield* registry.replace(record, prepared)
          return record.projection
        }),
      )
    })
  }

  release<
    Input extends ContextFreeCodec,
    Value extends ContextFreeCodec,
    Failure extends ContextFreeCodec,
    Requires extends ServiceTags,
    Key extends CanonicalResourceKeyCodec,
    Mode extends ResourceMode,
    Facts extends ContextFreeCodec = never,
  >(
    record: ResourceInterestRecord<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
  ): Effect.Effect<void> {
    return this.#registry.release(record)
  }

  defectRecipient(
    instance: AdmittedSurfaceInstance,
  ): Effect.Effect<SurfaceDefectRecipient> {
    return Effect.gen({ self: this }, function* () {
      return yield* this.#surfaceRegistry.defectRecipientFor(
        yield* this.#currentSurface(instance),
      )
    })
  }

  get inspect(): Effect.Effect<ResourceRuntimeCensus> {
    return this.#registry.inspect
  }

  get close(): Effect.Effect<void> {
    return this.#registry.close
  }

  #prepare<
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
    recipient: SurfaceDefectRecipient,
    surface: SurfaceScopeOwner,
  ): Effect.Effect<
    PreparedResourceAdmission<
      Input,
      Value,
      Failure,
      Requires,
      Key,
      Mode,
      Facts
    >,
    never,
    ResourceRequiredServices<Requires>
  > {
    return Effect.gen(function* () {
      const inspection: ResourceDefinitionInspection<
        Input,
        Value,
        Failure,
        Requires,
        Key,
        Mode
      > = Option.getOrThrow(inspectResourceDefinition(definition))
      const input = Schema.decodeUnknownSync(definition.input)(encodedInput, {
        onExcessProperty: "error",
      })
      const key = inspection.key.select(input)
      const encodedKey = Schema.encodeSync(inspection.key.codec)(key, {
        onExcessProperty: "error",
      })
      if (typeof encodedKey !== "string") {
        return yield* Effect.die(
          new Error("Resource keys must encode as strings."),
        )
      }
      const canonicalKey = Schema.decodeUnknownSync(inspection.key.codec)(
        encodedKey,
        { onExcessProperty: "error" },
      )
      const canonicalEncodedKey = Schema.encodeSync(inspection.key.codec)(
        canonicalKey,
        { onExcessProperty: "error" },
      )
      if (canonicalEncodedKey !== encodedKey) {
        return yield* Effect.die(
          new Error("Resource keys must use their canonical encoding."),
        )
      }
      const sourceContext =
        yield* Effect.context<ResourceRequiredServices<Requires>>()
      const context = selectRequiredContext(definition.requires, sourceContext)
      return {
        definition,
        inspection,
        input,
        key: canonicalKey,
        encodedKey,
        context,
        recipient,
        surface: surface.resourceDiagnosticAttribution,
      }
    })
  }

  #currentSurface(
    instance: AdmittedSurfaceInstance,
  ): Effect.Effect<SurfaceScopeOwner> {
    const surfaceRegistry = this.#surfaceRegistry
    return Effect.gen(function* () {
      const inspected = inspectAdmittedSurfaceInstance(instance)
      if (
        Option.isNone(inspected) ||
        inspected.value.registry !== surfaceRegistry
      ) {
        return yield* Effect.die(
          new Error(
            "Resource runtime requires this partition's genuine admitted Surface instance.",
          ),
        )
      }
      const current = yield* surfaceRegistry.admissionFor(
        inspected.value.occurrenceKey,
      )
      if (
        Option.isNone(current) ||
        current.value.instance !== instance ||
        current.value.owner !== inspected.value.owner ||
        !(yield* surfaceRegistry.isCurrentOwner(inspected.value.owner))
      ) {
        return yield* Effect.die(
          new Error(
            "Resource runtime requires a current admitted Surface instance.",
          ),
        )
      }
      return inspected.value.owner
    })
  }
}

export const makeHostPartitionResourceRuntime = (options: {
  readonly registry: PartitionSurfaceRegistry
  readonly readGraph?: ProductReadGraphResourcePort
}): Effect.Effect<PartitionResourceRuntime> =>
  Effect.gen(function* () {
    const registry = new ResourceOwnerRegistry(
      yield* Semaphore.make(1),
      (owner, id, mode) =>
        options.registry.resourcePublicationFor(owner, id, mode),
      options.readGraph,
    )
    const runtime = new ResourceRuntimeImplementation(
      options.registry,
      registry,
    )
    const bindExit = yield* Effect.exit(
      options.registry.bindResourceRuntimeOwner(
        registry.refreshPort,
        runtime.close,
      ),
    )
    if (Exit.isFailure(bindExit)) {
      const closeExit = yield* Effect.exit(runtime.close)
      return yield* Effect.failCause(
        Exit.isFailure(closeExit)
          ? Cause.combine(bindExit.cause, closeExit.cause)
          : bindExit.cause,
      )
    }
    return runtime
  })

export const makeEnvironmentClosedResourceAcquire =
  <Services>(options: {
    readonly context: Context.Context<Services>
    readonly instance: AdmittedSurfaceInstance
    readonly runtime: PartitionResourceRuntime
  }): ApplicationResourceAcquire =>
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
  ): Effect.Effect<ApplicationResourceInterest<Input, Value, Failure>> =>
    Effect.suspend(() => {
      const context = selectRequiredContext(
        definition.requires,
        options.context,
      )
      return options.runtime
        .acquire(options.instance, definition, encodedInput)
        .pipe(
          Effect.provide(context),
          Effect.map((interest) => ({
            projection: interest.projection,
            update: (nextInput) =>
              interest.update(nextInput).pipe(Effect.provide(context)),
            release: interest.release,
          })),
        )
    })
