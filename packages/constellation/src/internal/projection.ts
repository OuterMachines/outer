import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Schema,
  Scope,
  Semaphore,
  SubscriptionRef,
} from "effect"

import {
  type Projection,
  type ProjectionSnapshot,
  ProjectionSnapshotSchema,
} from "#contracts/projection"
import type {
  ProjectionDiagnosticCounters,
  ProjectionDiagnosticPublication,
} from "#internal/projection-diagnostics"

type ContextFreeCodec = Schema.Codec<unknown, unknown> & {
  readonly "~type.optionality": "required"
  readonly "~encoded.optionality": "required"
}

export interface ProjectionPublisher<Value extends ContextFreeCodec> {
  readonly publish: (
    encoded: Schema.Codec.Encoded<Value>,
  ) => Effect.Effect<void>
  readonly publishDecoded: (value: Value["Type"]) => Effect.Effect<void>
}

export interface ProjectionBinding<Value extends ContextFreeCodec> {
  readonly projection: Projection<Value>
  readonly publisher: ProjectionPublisher<Value>
  readonly retire: Effect.Effect<void>
}

type ProjectionEvaluationKind =
  | "initializations"
  | "invalidations"
  | "suppressions"
  | "defects"

type ProjectionDiagnosticCounter = keyof ProjectionDiagnosticCounters
type ProjectionSelectionDefect = Cause.Die["defect"]

interface ProjectionListenerCauseRestoration {
  readonly cause: Cause.Cause<never>
  readonly measurementCause: Cause.Cause<never> | undefined
}

type MutableProjectionDiagnosticCounters = {
  -readonly [Counter in keyof ProjectionDiagnosticCounters]: ProjectionDiagnosticCounters[Counter]
}

interface ProjectionInstrumentation {
  readonly recordEvaluation: (
    kind: ProjectionEvaluationKind,
  ) => Cause.Cause<never> | undefined
}

const projectionInstrumentation = new WeakMap<
  object,
  ProjectionInstrumentation
>()

export const instrumentationForProjection = <Value extends ContextFreeCodec>(
  projection: Projection<Value>,
): ProjectionInstrumentation | undefined =>
  projectionInstrumentation.get(projection)

class ProjectionDiagnosticCounterExhausted extends Error {
  readonly _tag = "ProjectionDiagnosticCounterExhausted"

  constructor(readonly counter: ProjectionDiagnosticCounter) {
    super(`Projection diagnostic counter ${counter} is exhausted.`)
  }
}

class ProjectionSelectionDiagnosticDefect extends AggregateError {
  readonly _tag = "ProjectionSelectionDiagnosticDefect"

  constructor(
    readonly selectionDefect: ProjectionSelectionDefect,
    readonly measurementCause: Cause.Cause<never>,
  ) {
    const measurementDefect = measurementCause.reasons.find(
      Cause.isDieReason,
    )?.defect
    super(
      [selectionDefect, measurementDefect ?? measurementCause],
      "Projection selection and diagnostic measurement both defected.",
      { cause: selectionDefect },
    )
  }
}

export const makeProjectionSelectionDiagnosticDefect = (
  selectionDefect: ProjectionSelectionDefect,
  measurementCause: Cause.Cause<never>,
): Error =>
  new ProjectionSelectionDiagnosticDefect(selectionDefect, measurementCause)

const restoreProjectionListenerCause = (
  cause: Cause.Cause<never>,
): ProjectionListenerCauseRestoration => {
  const reason = cause.reasons.length === 1 ? cause.reasons[0] : undefined
  if (
    reason !== undefined &&
    Cause.isDieReason(reason) &&
    reason.defect instanceof ProjectionSelectionDiagnosticDefect
  ) {
    return {
      cause: Cause.combine(
        Cause.die(reason.defect.selectionDefect),
        reason.defect.measurementCause,
      ),
      measurementCause: reason.defect.measurementCause,
    }
  }
  return { cause, measurementCause: undefined }
}

class ProjectionVersionExhausted extends Error {
  readonly _tag = "ProjectionVersionExhausted"
}

const ProjectionVersionSchema = ProjectionSnapshotSchema(Schema.Unknown).fields
  .version
type ProjectionVersion = Schema.Schema.Type<typeof ProjectionVersionSchema>

const decodeProjectionVersion = Schema.decodeUnknownSync(
  ProjectionVersionSchema,
)

const initialProjectionVersion = decodeProjectionVersion(0)

const frozenSnapshot = <Value extends ContextFreeCodec>(
  version: ProjectionVersion,
  value: Value["Type"],
): ProjectionSnapshot<Value> => Object.freeze({ version, value })

const incrementProjectionVersion = (
  current: ProjectionVersion,
): Effect.Effect<ProjectionVersion> =>
  current === Number.MAX_SAFE_INTEGER
    ? Effect.die(new ProjectionVersionExhausted())
    : Effect.sync(() => decodeProjectionVersion(current + 1))

export const makeProjection = <Value extends ContextFreeCodec>(input: {
  readonly id: string
  readonly schema: Value
  readonly initial: Schema.Codec.Encoded<Value>
  readonly diagnostics?: ProjectionDiagnosticPublication
  readonly diagnosticLimits?: Partial<
    Readonly<Record<ProjectionDiagnosticCounter, number>>
  >
}): Effect.Effect<ProjectionBinding<Value>> =>
  Effect.gen(function* () {
    const id = Schema.decodeUnknownSync(Schema.String)(input.id, {
      onExcessProperty: "error",
    })
    const initial = Schema.decodeUnknownSync(input.schema)(input.initial, {
      onExcessProperty: "error",
    })
    const snapshots = yield* SubscriptionRef.make(
      frozenSnapshot<Value>(initialProjectionVersion, initial),
    )
    const publicationPermit = yield* Semaphore.make(1)
    const retirement = yield* Deferred.make<Exit.Exit<void>>()
    const registrations = new Map<symbol, () => void>()
    let listenerStackDepth = 0
    let currentVersion = initialProjectionVersion
    let retired = false
    let retiring = false
    let retainedMeasurementCause: Cause.Cause<never> | undefined
    const counters: MutableProjectionDiagnosticCounters = {
      publicationCount: 0,
      listenerRosterCount: 0,
      listenerNotifiedCount: 0,
      listenerSkippedCount: 0,
      evaluations: 0,
      initializations: 0,
      invalidations: 0,
      suppressions: 0,
      defects: 0,
    }
    const limits = {
      publicationCount:
        input.diagnosticLimits?.publicationCount ?? Number.MAX_SAFE_INTEGER,
      listenerRosterCount:
        input.diagnosticLimits?.listenerRosterCount ?? Number.MAX_SAFE_INTEGER,
      listenerNotifiedCount:
        input.diagnosticLimits?.listenerNotifiedCount ??
        Number.MAX_SAFE_INTEGER,
      listenerSkippedCount:
        input.diagnosticLimits?.listenerSkippedCount ?? Number.MAX_SAFE_INTEGER,
      evaluations:
        input.diagnosticLimits?.evaluations ?? Number.MAX_SAFE_INTEGER,
      initializations:
        input.diagnosticLimits?.initializations ?? Number.MAX_SAFE_INTEGER,
      invalidations:
        input.diagnosticLimits?.invalidations ?? Number.MAX_SAFE_INTEGER,
      suppressions:
        input.diagnosticLimits?.suppressions ?? Number.MAX_SAFE_INTEGER,
      defects: input.diagnosticLimits?.defects ?? Number.MAX_SAFE_INTEGER,
    } satisfies Record<ProjectionDiagnosticCounter, number>
    for (const [counter, limit] of Object.entries(limits)) {
      if (!Number.isSafeInteger(limit) || limit < 0) {
        return yield* Effect.die(
          new Error(
            `Projection diagnostic counter limit ${counter} must be a non-negative safe integer.`,
          ),
        )
      }
    }

    const counterOverflow = (
      counter: ProjectionDiagnosticCounter,
    ): Cause.Cause<never> => {
      retainedMeasurementCause ??= Cause.die(
        new ProjectionDiagnosticCounterExhausted(counter),
      )
      return retainedMeasurementCause
    }

    const canIncrement = (
      counter: ProjectionDiagnosticCounter,
      increment: number,
    ): boolean => counters[counter] <= limits[counter] - increment

    const recordPublication = (
      rosterCount: number,
      notifiedCount: number,
      skippedCount: number,
    ): Cause.Cause<never> | undefined => {
      const deltas = [
        ["publicationCount", 1],
        ["listenerRosterCount", rosterCount],
        ["listenerNotifiedCount", notifiedCount],
        ["listenerSkippedCount", skippedCount],
      ] as const
      const exhausted = deltas.find(
        ([counter, amount]) => !canIncrement(counter, amount),
      )
      if (exhausted !== undefined) return counterOverflow(exhausted[0])
      for (const [counter, amount] of deltas) {
        counters[counter] += amount
      }
      return undefined
    }

    const instrumentation: ProjectionInstrumentation = {
      recordEvaluation: (kind) => {
        if (!canIncrement("evaluations", 1)) {
          return counterOverflow("evaluations")
        }
        if (!canIncrement(kind, 1)) return counterOverflow(kind)
        counters.evaluations += 1
        counters[kind] += 1
        return undefined
      },
    }

    const diagnosticScope =
      input.diagnostics === undefined
        ? undefined
        : yield* Scope.make("sequential")
    const diagnosticCapability =
      input.diagnostics === undefined || diagnosticScope === undefined
        ? undefined
        : yield* Scope.provide(diagnosticScope)(
            input.diagnostics.issueInstance,
          ).pipe(
            Effect.onExit((exit) =>
              Exit.isFailure(exit)
                ? Scope.close(diagnosticScope, exit)
                : Effect.void,
            ),
          )

    const projection: Projection<Value> = Object.freeze({
      id,
      schema: input.schema,
      getSnapshot: () => SubscriptionRef.getUnsafe(snapshots),
      subscribe: (listener: () => void) => {
        if (retired) return () => {}
        const registration = Symbol("ProjectionSubscription")
        let active = true
        registrations.set(registration, listener)

        return () => {
          if (!active) {
            return
          }
          active = false
          registrations.delete(registration)
        }
      },
    })
    projectionInstrumentation.set(projection, instrumentation)

    if (input.diagnostics !== undefined && diagnosticCapability !== undefined) {
      yield* input.diagnostics.emitAdmitted(diagnosticCapability).pipe(
        Effect.onExit((exit) =>
          Exit.isFailure(exit) && diagnosticScope !== undefined
            ? Scope.close(diagnosticScope, exit).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    projectionInstrumentation.delete(projection)
                  }),
                ),
              )
            : Effect.void,
        ),
      )
    }

    const commitValue = (
      resolveValue: () => Value["Type"],
    ): Effect.Effect<void> => {
      const calledFromListener = listenerStackDepth > 0

      return Effect.suspend(() => {
        if (calledFromListener || listenerStackDepth > 0) {
          return Effect.die(
            new Error(
              `Projection ${id} cannot publish reentrantly from a listener`,
            ),
          )
        }

        return publicationPermit.withPermit(
          Effect.gen(function* () {
            if (retired) {
              return yield* Effect.die(new Error(`Projection ${id} is retired`))
            }
            const value = resolveValue()
            const version = yield* incrementProjectionVersion(currentVersion)
            const next = frozenSnapshot<Value>(version, value)

            return yield* Effect.uninterruptible(
              Effect.gen(function* () {
                yield* SubscriptionRef.set(snapshots, next)
                currentVersion = version
                const roster = Array.from(registrations.entries())
                let firstCause: Cause.Cause<never> | undefined
                let firstCauseIncludesMeasurement = false
                let listenerMeasurementCause: Cause.Cause<never> | undefined
                let notifiedCount = 0
                let skippedCount = 0
                for (const [registration, listener] of roster) {
                  if (!registrations.has(registration)) {
                    skippedCount += 1
                    continue
                  }

                  const exit = yield* Effect.exit(
                    Effect.sync(() => {
                      listenerStackDepth += 1
                      try {
                        listener()
                      } finally {
                        listenerStackDepth -= 1
                      }
                    }),
                  )
                  notifiedCount += 1
                  if (exit._tag === "Failure" && firstCause === undefined) {
                    const restored = restoreProjectionListenerCause(exit.cause)
                    firstCause = restored.cause
                    firstCauseIncludesMeasurement =
                      restored.measurementCause !== undefined
                    listenerMeasurementCause = restored.measurementCause
                  } else if (exit._tag === "Failure") {
                    listenerMeasurementCause ??= restoreProjectionListenerCause(
                      exit.cause,
                    ).measurementCause
                  }
                }

                const publicationMeasurementCause = recordPublication(
                  roster.length,
                  notifiedCount,
                  skippedCount,
                )
                if (firstCause !== undefined) {
                  const measurementCause =
                    listenerMeasurementCause ?? publicationMeasurementCause
                  yield* Effect.failCause(
                    measurementCause === undefined ||
                      firstCauseIncludesMeasurement
                      ? firstCause
                      : Cause.combine(firstCause, measurementCause),
                  )
                }
              }),
            )
          }),
        )
      })
    }

    const publish = (
      encoded: Schema.Codec.Encoded<Value>,
    ): Effect.Effect<void> =>
      commitValue(() =>
        Schema.decodeUnknownSync(input.schema)(encoded, {
          onExcessProperty: "error",
        }),
      )

    const publishDecoded = (value: Value["Type"]): Effect.Effect<void> =>
      commitValue(() => value)

    const retire = Effect.uninterruptible(
      publicationPermit.withPermit(
        Effect.gen(function* () {
          if (retired || retiring) {
            const completion = yield* Deferred.await(retirement)
            return yield* Exit.isSuccess(completion)
              ? Effect.void
              : Effect.failCause(completion.cause)
          }
          retiring = true
          registrations.clear()
          const releasedExit =
            input.diagnostics === undefined ||
            diagnosticCapability === undefined
              ? Exit.void
              : yield* Effect.exit(
                  input.diagnostics
                    .emitReleased(diagnosticCapability, counters)
                    .pipe(Effect.asVoid),
                )
          const scopeExit =
            diagnosticScope === undefined
              ? Exit.void
              : yield* Effect.exit(Scope.close(diagnosticScope, Exit.void))
          projectionInstrumentation.delete(projection)
          retired = true
          retiring = false
          const causes = [
            retainedMeasurementCause,
            Exit.isFailure(releasedExit) ? releasedExit.cause : undefined,
            Exit.isFailure(scopeExit) ? scopeExit.cause : undefined,
          ].filter((cause): cause is Cause.Cause<never> => cause !== undefined)
          const [first, ...rest] = causes
          const completion =
            first === undefined
              ? Exit.void
              : Exit.failCause(
                  rest.reduce(
                    (combined, cause) => Cause.combine(combined, cause),
                    first,
                  ),
                )
          yield* Deferred.succeed(retirement, completion)
          return yield* Exit.isSuccess(completion)
            ? Effect.void
            : Effect.failCause(completion.cause)
        }),
      ),
    )

    return Object.freeze({
      projection,
      publisher: Object.freeze({ publish, publishDecoded }),
      retire,
    })
  })
