import {
  Clock,
  Context,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Ref,
  Schema,
  Scope,
} from "effect"
import { TestClock } from "effect/testing"

import { makeConstellationHost } from "#application"
import { ProductReadFamilyCatalog } from "#definitions/product-read-family"
import type { PartitionIdentity } from "#contracts/partition"
import {
  type SemanticObservation,
  SemanticObservationSchema,
} from "#contracts/semantic-observation"
import { SurfaceOccurrenceKeySchema } from "#contracts/surface"
import { SurfaceCatalog } from "#definitions/surface-catalog"
import {
  inspectApplicationDiagnosticObservationPort,
  inspectCurrentApplicationResourceAccess,
  inspectCurrentApplicationResourceCensusReceipt,
  inspectCurrentApplicationSurface,
} from "#internal/application-runtime"
import {
  type DiagnosticConsumer,
  DiagnosticTransportHealthSchema,
} from "#internal/diagnostic-runtime"
import { makeSurfaceActionRuntime } from "#internal/action-runtime"
import {
  DeterministicRuntimeCensusSchema,
  DeterministicTestingOptionsSchema,
  DeterministicTestingRuntime,
  makeDeterministicTestingLayer,
} from "#testing/deterministic-runtime"
import {
  ProbeAppendMessageAction,
  ProbeFixtureAuthority,
  ProbeFixtureLayer,
  ProbeMessageResource,
} from "#testing/probe-fixture-layer"
import {
  inspectProbeApplicationPhysicalBinding,
  type ProbeApplicationPhysicalBinding,
  type ProbeApplicationPhysicalBindingPayload,
  type ProbeApplicationProjection,
} from "#testing/probe-physical-binding"
import {
  ProbeFixtureDataSchema,
  ProbeSurface,
  ProbeSurfaceInputSchema,
} from "#testing/probe-surface"

import * as Base64Url from "effect/encoding/Base64Url"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const ProbeActionIdSchema = Schema.Literal("constellation.probe.append-message")

export const ProbeApplicationJourneyInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  renderer: Schema.Literals(["react-dom", "opentui"]),
  runtime: DeterministicTestingOptionsSchema,
  surfaceInput: ProbeSurfaceInputSchema,
  fixture: ProbeFixtureDataSchema,
  action: Schema.Struct({
    id: ProbeActionIdSchema,
    input: ProbeAppendMessageAction.input,
  }),
})
export type ProbeApplicationJourneyInput = Schema.Schema.Type<
  typeof ProbeApplicationJourneyInputSchema
>

const TracePositionSchema = Schema.Struct({
  sequence: PositiveSafeIntegerSchema,
  atMillis: NonNegativeSafeIntegerSchema,
})
const ProbeApplicationTraceEventSchema = Schema.Union([
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("surface-admitted"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("resource-ready"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("physical-mounted"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("semantic-observed-before"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("action-succeeded"),
    actionId: ProbeActionIdSchema,
    successSequence: PositiveSafeIntegerSchema,
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("semantic-observed-after"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("physical-released"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("surface-released"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("partition-drained"),
  }),
  Schema.Struct({
    ...TracePositionSchema.fields,
    _tag: Schema.Literal("application-disposed"),
  }),
])

const expectedTraceTags = [
  "surface-admitted",
  "resource-ready",
  "physical-mounted",
  "semantic-observed-before",
  "action-succeeded",
  "semantic-observed-after",
  "physical-released",
  "surface-released",
  "partition-drained",
  "application-disposed",
] as const

const ProbeApplicationTraceSchema = Schema.Array(
  ProbeApplicationTraceEventSchema,
).check(
  Schema.makeFilter((events) => {
    if (events.length !== expectedTraceTags.length) {
      return "Probe application trace must contain exactly ten events"
    }
    return events.every(
      (event, index) =>
        event._tag === expectedTraceTags[index] && event.sequence === index + 1,
    )
      ? undefined
      : "Probe application trace events must use the canonical order and sequence"
  }),
)

const ProbeApplicationDisposalCensusSchema = Schema.Struct({
  physical: Schema.Struct({
    phase: Schema.Literal("released"),
    mounts: Schema.Literal(1),
    unmounts: Schema.Literal(1),
    annotationCount: Schema.Literal(0),
    containedDefects: Schema.Literal(0),
    rootHeld: Schema.Literal(false),
  }),
  registry: Schema.Struct({
    memberships: Schema.Literal(0),
    admissions: Schema.Literal(0),
  }),
  resource: Schema.Struct({
    phase: Schema.Literal("closed"),
    owners: Schema.Literal(0),
    interests: Schema.Literal(0),
    generations: Schema.Literal(0),
  }),
  action: Schema.Struct({
    phase: Schema.Literal("closed"),
    owners: Schema.Literal(0),
    active: Schema.Literal(0),
    queued: Schema.Literal(0),
    executions: Schema.Literal(0),
    pendingDefects: Schema.Literal(0),
  }),
  fixture: Schema.Struct({
    queued: Schema.Literal(0),
    activeStreams: Schema.Literal(0),
    finalizers: Schema.Literal(1),
    closed: Schema.Literal(true),
  }),
  diagnostics: DiagnosticTransportHealthSchema.check(
    Schema.makeFilter((health) =>
      health.closed &&
      health.queued === 0 &&
      health.overflowDropped === 0 &&
      health.disposalDiscarded === 0 &&
      health.accepted === health.delivered
        ? undefined
        : "Probe diagnostic transport must be closed, drained, and loss-free",
    ),
  ),
  deterministic: DeterministicRuntimeCensusSchema.check(
    Schema.makeFilter((census) =>
      census.activeRuns === 0 && census.activeStreams === 0
        ? undefined
        : "Probe deterministic runtime must retain no active owners",
    ),
  ),
})

const ProbeApplicationDisposedOwnersSchema = Schema.Struct({
  physical: ProbeApplicationDisposalCensusSchema.fields.physical,
  registry: ProbeApplicationDisposalCensusSchema.fields.registry,
  resource: ProbeApplicationDisposalCensusSchema.fields.resource,
  action: ProbeApplicationDisposalCensusSchema.fields.action,
  fixture: ProbeApplicationDisposalCensusSchema.fields.fixture,
  diagnostics: ProbeApplicationDisposalCensusSchema.fields.diagnostics,
})

const ProbeApplicationActionResultSchema = Schema.Struct({
  id: ProbeActionIdSchema,
  result: Schema.Literal("succeeded"),
  sequence: PositiveSafeIntegerSchema,
})

type ProbeApplicationJourneyResultBoundary = {
  readonly version: 1
  readonly renderer: "react-dom" | "opentui"
  readonly surfaceId: "constellation.probe"
  readonly action: Schema.Schema.Type<typeof ProbeApplicationActionResultSchema>
  readonly semanticBefore: SemanticObservation
  readonly semanticAfter: SemanticObservation
  readonly trace: Schema.Schema.Type<typeof ProbeApplicationTraceSchema>
  readonly disposal: Schema.Schema.Type<
    typeof ProbeApplicationDisposalCensusSchema
  >
}

type ProbeApplicationJourneyResultEncodedBoundary = {
  readonly version: 1
  readonly renderer: "react-dom" | "opentui"
  readonly surfaceId: "constellation.probe"
  readonly action: Schema.Codec.Encoded<
    typeof ProbeApplicationActionResultSchema
  >
  readonly semanticBefore: Schema.Codec.Encoded<
    typeof SemanticObservationSchema
  >
  readonly semanticAfter: Schema.Codec.Encoded<typeof SemanticObservationSchema>
  readonly trace: Schema.Codec.Encoded<typeof ProbeApplicationTraceSchema>
  readonly disposal: Schema.Codec.Encoded<
    typeof ProbeApplicationDisposalCensusSchema
  >
}

export const ProbeApplicationJourneyResultSchema: Schema.Codec<
  ProbeApplicationJourneyResultBoundary,
  ProbeApplicationJourneyResultEncodedBoundary
> = Schema.Struct({
  version: Schema.Literal(1),
  renderer: Schema.Literals(["react-dom", "opentui"]),
  surfaceId: Schema.Literal("constellation.probe"),
  action: ProbeApplicationActionResultSchema,
  semanticBefore: SemanticObservationSchema,
  semanticAfter: SemanticObservationSchema,
  trace: ProbeApplicationTraceSchema,
  disposal: ProbeApplicationDisposalCensusSchema,
})
export type ProbeApplicationJourneyResult = Schema.Schema.Type<
  typeof ProbeApplicationJourneyResultSchema
>

const probeApplicationSurfaceActivity = {
  attachment: "attached",
  visibility: "visible",
  focus: "focused",
  application: "foreground",
} as const

const makeProbeApplicationOccurrenceKey = (identity: number) =>
  Schema.decodeUnknownSync(SurfaceOccurrenceKeySchema)(
    Base64Url.encode(new Uint8Array([identity % 256])),
  )

class ProbeApplicationPhysicalBindingDefect {
  readonly _tag = "ProbeApplicationPhysicalBindingDefect"

  constructor(readonly reason: string) {}
}

class ProbeApplicationInvariantDefect {
  readonly _tag = "ProbeApplicationInvariantDefect"

  constructor(readonly reason: string) {}
}

const awaitReady = (
  projection: ProbeApplicationProjection,
  count: number,
): Effect.Effect<void> => {
  const loop = (remaining: number): Effect.Effect<void> => {
    const state = projection.getSnapshot().value
    if (
      (state.status === "ready" || state.status === "refreshing") &&
      state.value.count === count
    ) {
      return Effect.void
    }
    return remaining === 0
      ? Effect.die(
          new ProbeApplicationInvariantDefect(
            `Resource Projection did not reach count ${count}`,
          ),
        )
      : Effect.yieldNow.pipe(
          Effect.andThen(Effect.suspend(() => loop(remaining - 1))),
        )
  }
  return loop(10_000)
}

const drainDiagnostics = (consumer: DiagnosticConsumer): Effect.Effect<void> =>
  consumer.take.pipe(
    Effect.flatMap((delivery) =>
      delivery._tag === "closed" ? Effect.void : drainDiagnostics(consumer),
    ),
  )

const probePartitionIdentity: PartitionIdentity = {
  version: 1,
  namespace: "probe",
  encodedKey: "AQ",
}

const runJourney = (
  input: ProbeApplicationJourneyInput,
  physicalBinding: ProbeApplicationPhysicalBindingPayload,
): Effect.Effect<
  Omit<ProbeApplicationJourneyResult, "disposal"> & {
    readonly disposal: Omit<
      ProbeApplicationJourneyResult["disposal"],
      "deterministic"
    >
  },
  never,
  Scope.Scope
> =>
  Effect.gen(function* () {
    yield* Effect.addFinalizer(() => physicalBinding.clearProjection)
    const trace: Array<
      Schema.Schema.Type<typeof ProbeApplicationTraceEventSchema>
    > = []
    const record = (
      event:
        | {
            readonly _tag: Exclude<
              (typeof expectedTraceTags)[number],
              "action-succeeded" | "application-disposed"
            >
          }
        | {
            readonly _tag: "action-succeeded"
            readonly actionId: "constellation.probe.append-message"
            readonly successSequence: number
          },
    ) =>
      Clock.currentTimeMillis.pipe(
        Effect.map((atMillis) => {
          trace.push({
            ...event,
            sequence: trace.length + 1,
            atMillis,
          })
        }),
      )

    const applicationScope = yield* Effect.acquireRelease(
      Scope.make("sequential"),
      (scope) => Scope.close(scope, Exit.void),
    )
    const fixtureScope = yield* Effect.acquireRelease(
      Scope.make("sequential"),
      (scope) => Scope.close(scope, Exit.void),
    )
    const fixtureContext = yield* Scope.provide(fixtureScope)(
      Layer.build(ProbeFixtureLayer(input.fixture)),
    )
    const fixture = Context.get(fixtureContext, ProbeFixtureAuthority)
    const catalog = SurfaceCatalog.make({
      definitions: [ProbeSurface],
      registrations: [physicalBinding.registration],
    })
    const partitionRetirements = yield* Ref.make(0)
    const host = yield* Scope.provide(applicationScope)(
      makeConstellationHost({
        readFamilies: ProductReadFamilyCatalog.make({ definitions: [] }),
        catalog,
        partitionProducer: () =>
          Effect.succeed({
            layer: Layer.succeed(ProbeFixtureAuthority, fixture),
            retire: Ref.update(partitionRetirements, (current) => current + 1),
          }),
      }),
    )
    const diagnosticObservation = Option.getOrUndefined(
      yield* inspectApplicationDiagnosticObservationPort(host.application),
    )
    if (diagnosticObservation === undefined) {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          "Probe Host did not expose its private diagnostic observation port.",
        ),
      )
    }
    const consumer = yield* diagnosticObservation.acquireConsumer.pipe(
      Effect.orDie,
    )
    const diagnosticDrain = yield* Effect.forkChild(drainDiagnostics(consumer))
    yield* host.replacePartition(probePartitionIdentity)

    const instance = yield* host
      .admitSurface({
        partitionIdentity: probePartitionIdentity,
        definitionId: ProbeSurface.id,
        definitionVersion: ProbeSurface.version,
        input: input.surfaceInput,
        occurrenceKey: makeProbeApplicationOccurrenceKey(1),
        rendererKey: physicalBinding.rendererKey,
        activity: probeApplicationSurfaceActivity,
      })
      .pipe(Effect.orDie)
    const admitted = Option.getOrUndefined(
      yield* inspectCurrentApplicationSurface(host.application, instance),
    )
    if (admitted === undefined) {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          "Probe Host did not retain its admitted Surface instance.",
        ),
      )
    }
    const registry = admitted.registry
    const resourceAccess = Option.getOrUndefined(
      yield* inspectCurrentApplicationResourceAccess(
        host.application,
        instance,
      ),
    )
    if (resourceAccess === undefined) {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          "Probe Host did not retain its Resource access capability.",
        ),
      )
    }
    const resourceCensusReceipt = Option.getOrUndefined(
      yield* inspectCurrentApplicationResourceCensusReceipt(
        host.application,
        instance,
      ),
    )
    if (resourceCensusReceipt === undefined) {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          "Probe Host did not issue its private Resource census receipt.",
        ),
      )
    }
    yield* record({ _tag: "surface-admitted" })

    const resource = yield* resourceAccess.acquire(ProbeMessageResource, {
      channel: "messages",
    })
    yield* awaitReady(resource.projection, 0)
    yield* physicalBinding.bindProjection(resource.projection)
    yield* record({ _tag: "resource-ready" })

    const actions = yield* makeSurfaceActionRuntime({ instance })
    const action = yield* actions.bind(ProbeAppendMessageAction)
    const physicalScope = yield* Effect.acquireRelease(
      Scope.make("sequential"),
      (scope) => Scope.close(scope, Exit.void),
    )
    const driver = physicalBinding.makeDriver(host.application)
    const physical = yield* Scope.provide(physicalScope)(driver.mount(instance))
    yield* record({ _tag: "physical-mounted" })

    const semanticBefore = yield* physical.semantics.observe
    yield* record({ _tag: "semantic-observed-before" })
    const completion = yield* action
      .dispatch(input.action.input)
      .pipe(Effect.provide(fixtureContext))
    if (completion._tag !== "succeeded") {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          `Probe Action completed as ${completion._tag}`,
        ),
      )
    }
    yield* record({
      _tag: "action-succeeded",
      actionId: input.action.id,
      successSequence: completion.value.sequence,
    })
    yield* awaitReady(resource.projection, completion.value.sequence)
    const semanticAfter = yield* physical.semantics.observe
    yield* record({ _tag: "semantic-observed-after" })

    yield* Scope.close(physicalScope, Exit.void)
    yield* physical.awaitReleased
    const physicalCensus = yield* physical.census
    yield* physicalBinding.clearProjection
    yield* record({ _tag: "physical-released" })

    yield* resource.release
    yield* actions.close
    const actionCensus = yield* actions.inspect
    yield* host.releaseSurface(instance)
    yield* record({ _tag: "surface-released" })

    yield* host.releasePartition
    const resourceCensus = yield* resourceCensusReceipt.census
    if ((yield* Ref.get(partitionRetirements)) !== 1) {
      return yield* Effect.die(
        new ProbeApplicationInvariantDefect(
          "Probe partition retirement did not run exactly once.",
        ),
      )
    }
    const registryCensus = {
      memberships: yield* registry.size,
      admissions: yield* registry.admissionSize,
    }
    yield* record({ _tag: "partition-drained" })

    yield* Scope.close(fixtureScope, Exit.void)
    const fixtureCensus = yield* fixture.census
    yield* Scope.close(applicationScope, Exit.void)
    yield* Fiber.join(diagnosticDrain)
    const diagnosticCensus = yield* diagnosticObservation.health

    const active = actionCensus.owners.reduce(
      (count, owner) => count + owner.active,
      0,
    )
    const queued = actionCensus.owners.reduce(
      (count, owner) => count + owner.queued,
      0,
    )
    const executions = actionCensus.owners.reduce(
      (count, owner) => count + owner.executions,
      0,
    )
    const disposal = Schema.decodeUnknownSync(
      ProbeApplicationDisposedOwnersSchema,
      { onExcessProperty: "error" },
    )({
      physical: physicalCensus,
      registry: registryCensus,
      resource: {
        phase: resourceCensus.phase,
        owners: resourceCensus.ownerCount,
        interests: resourceCensus.interestCount,
        generations: resourceCensus.liveGenerationCount,
      },
      action: {
        phase: actionCensus.phase,
        owners: actionCensus.ownerCount,
        active,
        queued,
        executions,
        pendingDefects: actionCensus.pendingDefects,
      },
      fixture: {
        queued: fixtureCensus.queued,
        activeStreams: fixtureCensus.activeStreams,
        finalizers: fixtureCensus.finalizers,
        closed: fixtureCensus.closed,
      },
      diagnostics: diagnosticCensus,
    })

    return {
      version: 1,
      renderer: input.renderer,
      surfaceId: "constellation.probe",
      action: {
        id: input.action.id,
        result: "succeeded",
        sequence: completion.value.sequence,
      },
      semanticBefore,
      semanticAfter,
      trace,
      disposal,
    }
  })

const run = (
  binding: ProbeApplicationPhysicalBinding,
  encoded: Schema.Json,
): Effect.Effect<ProbeApplicationJourneyResult> =>
  Effect.suspend(() => {
    const input = Schema.decodeUnknownSync(ProbeApplicationJourneyInputSchema, {
      onExcessProperty: "error",
    })(encoded)
    const physicalBinding = inspectProbeApplicationPhysicalBinding(binding)
    if (physicalBinding === undefined) {
      throw new ProbeApplicationPhysicalBindingDefect(
        "Probe application physical bindings must be issued by an admitted renderer subpath.",
      )
    }
    if (
      binding.renderer !== input.renderer ||
      physicalBinding.renderer !== input.renderer ||
      physicalBinding.rendererKey.renderer !== input.renderer
    ) {
      throw new ProbeApplicationPhysicalBindingDefect(
        "Probe application physical binding renderer does not match the decoded journey renderer.",
      )
    }
    const program = Effect.gen(function* () {
      const runtime = yield* DeterministicTestingRuntime
      const witness = yield* runtime.run((control) => Effect.succeed(control))
      const journey = yield* runtime.run(() =>
        Effect.gen(function* () {
          const scopedJourney = yield* Effect.scoped(
            runJourney(input, physicalBinding),
          )
          const atMillis = yield* Clock.currentTimeMillis
          return {
            ...scopedJourney,
            trace: [
              ...scopedJourney.trace,
              {
                _tag: "application-disposed" as const,
                sequence: 10,
                atMillis,
              },
            ],
          }
        }),
      )
      const deterministic = yield* witness.census
      return Schema.decodeUnknownSync(ProbeApplicationJourneyResultSchema, {
        onExcessProperty: "error",
      })({
        ...journey,
        disposal: { ...journey.disposal, deterministic },
      })
    })
    return Effect.provide(
      program,
      Layer.mergeAll(
        makeDeterministicTestingLayer(input.runtime),
        TestClock.layer(),
      ),
    )
  })

export const ProbeApplicationHarness = { run } satisfies {
  readonly run: (
    binding: ProbeApplicationPhysicalBinding,
    encoded: Schema.Json,
  ) => Effect.Effect<ProbeApplicationJourneyResult>
}
