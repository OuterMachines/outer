import {
  type RuntimeInventoryRevision,
  RuntimeInventoryRevisionSchema,
} from "@outer/services/processor"
import {
  Cause,
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  PubSub,
  Ref,
  Schema,
  Stream,
} from "effect"

const RevisionChangeReasonSchema = Schema.Trim.check(Schema.isMinLength(1))

export const ActiveGatewayPluginRuntimeSourcesRevisionEventSchema =
  Schema.Struct({
    previous: RuntimeInventoryRevisionSchema,
    current: RuntimeInventoryRevisionSchema,
    reason: Schema.optional(RevisionChangeReasonSchema),
  })
export type ActiveGatewayPluginRuntimeSourcesRevisionEvent = Schema.Schema.Type<
  typeof ActiveGatewayPluginRuntimeSourcesRevisionEventSchema
>

export class RuntimeSourceInvalidationHandlerError extends Data.TaggedError(
  "RuntimeSourceInvalidationHandlerError",
)<{
  readonly handlerKey: string
  readonly event: ActiveGatewayPluginRuntimeSourcesRevisionEvent
  readonly failure: unknown
  readonly cause: Cause.Cause<unknown>
}> {}

type InvalidationHandler<E> = (
  event: ActiveGatewayPluginRuntimeSourcesRevisionEvent,
) => Effect.Effect<void, E>

type InvalidationHandlerRegistration<E> = {
  readonly key: string
  readonly handler: InvalidationHandler<E>
}

export type ActiveGatewayPluginRuntimeSourcesRevisionServiceApi = {
  readonly current: Effect.Effect<RuntimeInventoryRevision>
  readonly invalidate: (input?: {
    readonly reason?: string
  }) => Effect.Effect<
    RuntimeInventoryRevision,
    Schema.SchemaError | RuntimeSourceInvalidationHandlerError
  >
  readonly changes: Stream.Stream<ActiveGatewayPluginRuntimeSourcesRevisionEvent>
  readonly registerInvalidationHandler: <E>(
    registration: InvalidationHandlerRegistration<E>,
  ) => Effect.Effect<void>
  readonly unregisterInvalidationHandler: (key: string) => Effect.Effect<void>
}

export class ActiveGatewayPluginRuntimeSourcesRevisionService extends EffectContext.Service<
  ActiveGatewayPluginRuntimeSourcesRevisionService,
  ActiveGatewayPluginRuntimeSourcesRevisionServiceApi
>()("@outer/distro/ActiveGatewayPluginRuntimeSourcesRevisionService") {}

function nextRevision(value: number): number {
  return value >= Number.MAX_SAFE_INTEGER ? 1 : value + 1
}

export function runtimeInventoryRevisionFromPluginRuntimeSourceRevision(
  pluginRuntimeSourceRevision: number,
) {
  return Schema.decodeUnknownSync(RuntimeInventoryRevisionSchema)({
    pluginRuntimeSourceRevision,
  })
}

export function pluginRuntimeSourceRevisionFromRuntimeInventoryRevision(
  revision: RuntimeInventoryRevision,
) {
  return revision.pluginRuntimeSourceRevision
}

export function currentActiveGatewayPluginRuntimeSourcesRevision() {
  return ActiveGatewayPluginRuntimeSourcesRevisionService.pipe(
    Effect.flatMap((service) => service.current),
    Effect.map(pluginRuntimeSourceRevisionFromRuntimeInventoryRevision),
  )
}

export function invalidateActiveGatewayPluginRuntimeSourcesCache(input?: {
  readonly reason?: string
}) {
  return ActiveGatewayPluginRuntimeSourcesRevisionService.pipe(
    Effect.flatMap((service) => service.invalidate(input)),
  )
}

function makeRevisionService(persistence: {
  readonly currentNumber: Effect.Effect<number>
  readonly advance: Effect.Effect<{
    readonly previous: number
    readonly current: number
  }>
}) {
  return Effect.gen(function* () {
    const events =
      yield* PubSub.unbounded<ActiveGatewayPluginRuntimeSourcesRevisionEvent>()
    const handlers = yield* Ref.make(
      new Map<
        string,
        InvalidationHandler<RuntimeSourceInvalidationHandlerError>
      >(),
    )
    yield* Effect.addFinalizer(() => PubSub.shutdown(events))

    const current = persistence.currentNumber.pipe(
      Effect.map(runtimeInventoryRevisionFromPluginRuntimeSourceRevision),
    )

    return ActiveGatewayPluginRuntimeSourcesRevisionService.of({
      current,
      invalidate: (input) =>
        Effect.gen(function* () {
          const advanced = yield* persistence.advance
          const event = yield* Schema.decodeUnknownEffect(
            ActiveGatewayPluginRuntimeSourcesRevisionEventSchema,
          )({
            previous: runtimeInventoryRevisionFromPluginRuntimeSourceRevision(
              advanced.previous,
            ),
            current: runtimeInventoryRevisionFromPluginRuntimeSourceRevision(
              advanced.current,
            ),
            ...(input?.reason ? { reason: input.reason } : {}),
          })
          yield* PubSub.publish(events, event)
          const registered = Array.from((yield* Ref.get(handlers)).values())
          yield* Effect.forEach(registered, (handler) => handler(event), {
            discard: true,
          })
          return event.current
        }),
      changes: Stream.fromPubSub(events),
      registerInvalidationHandler: (registration) =>
        Ref.update(handlers, (currentHandlers) => {
          const nextHandlers = new Map(currentHandlers)
          nextHandlers.set(registration.key, (event) =>
            registration.handler(event).pipe(
              Effect.catchCause((cause) =>
                Effect.failCause(
                  Cause.map(
                    cause,
                    (failure) =>
                      new RuntimeSourceInvalidationHandlerError({
                        handlerKey: registration.key,
                        event,
                        failure,
                        cause,
                      }),
                  ),
                ),
              ),
            ),
          )
          return nextHandlers
        }),
      unregisterInvalidationHandler: (key) =>
        Ref.update(handlers, (currentHandlers) => {
          if (!currentHandlers.has(key)) return currentHandlers
          const nextHandlers = new Map(currentHandlers)
          nextHandlers.delete(key)
          return nextHandlers
        }),
    })
  })
}

export const activeGatewayPluginRuntimeSourcesRevisionServiceLayer =
  Layer.effect(
    ActiveGatewayPluginRuntimeSourcesRevisionService,
    Effect.gen(function* () {
      const revision = yield* Ref.make(
        Math.max(1, yield* Clock.currentTimeMillis),
      )
      return yield* makeRevisionService({
        currentNumber: Ref.get(revision),
        advance: Effect.gen(function* () {
          const previous = yield* Ref.get(revision)
          const current = nextRevision(previous)
          yield* Ref.set(revision, current)
          return { previous, current }
        }),
      })
    }),
  )
