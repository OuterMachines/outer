import {
  Context,
  Effect,
  Layer,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"

import { SemanticTextSchema } from "#contracts/semantic-observation"
import type { ResourceObserverPublisher } from "#contracts/resource"
import { Action } from "#definitions/action"
import { Resource } from "#definitions/resource"
import { decodeSyntheticFixtureData } from "#testing/deterministic-runtime"
import {
  ProbeFixtureDataSchema,
  ProbeMessageResourceFailureSchema,
  ProbeMessageResourceValueSchema,
} from "#testing/probe-surface"

const ProbeMessageSequenceSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(2_048),
)

const ProbeMessageSchema = Schema.Struct({
  sequence: ProbeMessageSequenceSchema,
  text: SemanticTextSchema,
})
type ProbeMessage = Schema.Schema.Type<typeof ProbeMessageSchema>

const ProbeMessageResourceInputSchema = Schema.Struct({
  channel: Schema.Literal("messages"),
})
const ProbeMessageResourceKeySchema = Schema.Literal("messages")
const ProbeMessageSuccessSchema = Schema.Struct({
  sequence: ProbeMessageSequenceSchema,
})
const ProbeMessageDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})

const ProbeFixtureCensusSchema = Schema.Struct({
  offered: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  delivered: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  queued: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  activeStreams: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  finalizers: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  closed: Schema.Boolean,
})
type ProbeFixtureCensus = Schema.Schema.Type<typeof ProbeFixtureCensusSchema>

const initialCensus: ProbeFixtureCensus = {
  offered: 0,
  delivered: 0,
  queued: 0,
  activeStreams: 0,
  finalizers: 0,
  closed: false,
}

export class ProbeFixtureAuthority extends Context.Service<
  ProbeFixtureAuthority,
  {
    readonly events: ReadonlyArray<ProbeMessage>
    readonly offer: (message: ProbeMessage) => Effect.Effect<void>
    readonly stream: Stream.Stream<ProbeMessage>
    readonly census: Effect.Effect<ProbeFixtureCensus>
  }
>()("@outer/constellation/testing/ProbeFixtureAuthority") {}

const updateCensus = (
  census: Ref.Ref<ProbeFixtureCensus>,
  update: (current: ProbeFixtureCensus) => ProbeFixtureCensus,
): Effect.Effect<void> =>
  Ref.update(census, (current) =>
    Schema.decodeUnknownSync(ProbeFixtureCensusSchema)(update(current), {
      onExcessProperty: "error",
    }),
  )

const makeFixtureAuthority = (
  encoded: unknown,
): Effect.Effect<
  Context.Service.Shape<typeof ProbeFixtureAuthority>,
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    const fixture = yield* decodeSyntheticFixtureData(
      ProbeFixtureDataSchema,
      encoded,
    )
    const events = Object.freeze(
      fixture.messages.map((text, index) =>
        Object.freeze(
          Schema.decodeUnknownSync(ProbeMessageSchema)(
            { sequence: index + 1, text },
            { onExcessProperty: "error" },
          ),
        ),
      ),
    )
    const queue = yield* Queue.bounded<ProbeMessage>(64)
    const census = yield* Ref.make(initialCensus)

    yield* Effect.addFinalizer(() =>
      updateCensus(census, (current) => ({
        ...current,
        finalizers: current.finalizers + 1,
        closed: true,
      })).pipe(Effect.andThen(Queue.shutdown(queue))),
    )

    const stream = Stream.unwrap(
      Effect.acquireRelease(
        updateCensus(census, (current) => ({
          ...current,
          activeStreams: current.activeStreams + 1,
        })),
        () =>
          updateCensus(census, (current) => ({
            ...current,
            activeStreams: current.activeStreams - 1,
          })),
      ).pipe(
        Effect.as(
          Stream.fromQueue(queue).pipe(
            Stream.tap(() =>
              updateCensus(census, (current) => ({
                ...current,
                delivered: current.delivered + 1,
              })),
            ),
          ),
        ),
      ),
    )

    return {
      events,
      offer: (message) =>
        Effect.sync(() =>
          Schema.decodeUnknownSync(ProbeMessageSchema)(message, {
            onExcessProperty: "error",
          }),
        ).pipe(
          Effect.flatMap((decoded) => Queue.offer(queue, decoded)),
          Effect.andThen(
            updateCensus(census, (current) => ({
              ...current,
              offered: current.offered + 1,
            })),
          ),
        ),
      stream,
      census: Effect.all({
        current: Ref.get(census),
        queued: Queue.size(queue),
      }).pipe(
        Effect.map(({ current, queued }) => ({
          ...current,
          queued,
        })),
      ),
    }
  })

export const ProbeFixtureLayer = (
  encoded: Schema.Json,
): Layer.Layer<ProbeFixtureAuthority> =>
  Layer.effect(ProbeFixtureAuthority, makeFixtureAuthority(encoded))

const acquireProbeMessages = ({
  publish,
}: {
  readonly input: typeof ProbeMessageResourceInputSchema.Type
  readonly key: typeof ProbeMessageResourceKeySchema.Type
  readonly publish: ResourceObserverPublisher<
    Schema.Codec.Encoded<typeof ProbeMessageResourceValueSchema>
  >
}): Effect.Effect<void, never, ProbeFixtureAuthority | Scope.Scope> =>
  Effect.gen(function* () {
    const fixture = yield* ProbeFixtureAuthority
    yield* Scope.Scope
    yield* publish.initial({ count: 0, latest: null })
    yield* publish.drain
    yield* Stream.runForEach(fixture.stream, (message) =>
      publish.live({ count: message.sequence, latest: message.text }),
    )
  })

export const ProbeMessageResource = Resource.define({
  id: "constellation.probe.messages",
  input: ProbeMessageResourceInputSchema,
  value: ProbeMessageResourceValueSchema,
  failure: ProbeMessageResourceFailureSchema,
  requires: [ProbeFixtureAuthority] as const,
  key: {
    codec: ProbeMessageResourceKeySchema,
    select: ({ channel }) => channel,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: acquireProbeMessages,
})

export const ProbeAppendMessageAction = Action.define({
  id: "constellation.probe.append-message",
  input: ProbeMessageSchema,
  success: ProbeMessageSuccessSchema,
  failure: Schema.Never,
  requires: [ProbeFixtureAuthority] as const,
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: ProbeMessageDiagnosticsSchema,
    map: () => ({ redacted: true as const }),
  },
  failurePresentation: {
    codec: Schema.Never,
    map: (failure) => failure,
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const fixture = yield* ProbeFixtureAuthority
      yield* fixture.offer(input)
      return { sequence: input.sequence }
    }),
})
