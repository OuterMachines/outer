import { Effect, Schema, Semaphore } from "effect"

import {
  type ActionExecutionId,
  type ActionExecutionState,
  ActionExecutionIdSchema,
  ActionExecutionStateSchema,
} from "#contracts/action"
import type { Projection } from "#contracts/projection"
import { makeProjection, type ProjectionPublisher } from "#internal/projection"
import type { ProjectionDiagnosticPublication } from "#internal/projection-diagnostics"

type ContextFreeCodec = Schema.Codec<unknown, unknown>

export const ActionExecutionEventSchema = <
  Success,
  SuccessEncoded,
  ExpectedFailure,
  ExpectedFailureEncoded,
  FailurePresentation,
  FailurePresentationEncoded,
>(
  success: Schema.Codec<Success, SuccessEncoded>,
  expectedFailure: Schema.Codec<ExpectedFailure, ExpectedFailureEncoded>,
  failurePresentation: Schema.Codec<
    FailurePresentation,
    FailurePresentationEncoded
  >,
) =>
  Schema.Union([
    Schema.Struct({
      _tag: Schema.Literal("enqueued"),
      executionId: ActionExecutionIdSchema,
    }),
    Schema.Struct({
      _tag: Schema.Literal("started"),
      executionId: ActionExecutionIdSchema,
    }),
    Schema.Struct({
      _tag: Schema.Literal("succeeded"),
      executionId: ActionExecutionIdSchema,
      value: success,
    }),
    Schema.Struct({
      _tag: Schema.Literal("expected-failure"),
      executionId: ActionExecutionIdSchema,
      failure: expectedFailure,
      presentation: failurePresentation,
    }),
    Schema.Struct({
      _tag: Schema.Literal("retired"),
      executionId: ActionExecutionIdSchema,
    }),
  ])

export type ActionExecutionEvent<
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
> = Schema.Schema.Type<
  ReturnType<
    typeof ActionExecutionEventSchema<
      Success["Type"],
      Schema.Codec.Encoded<Success>,
      ExpectedFailure["Type"],
      Schema.Codec.Encoded<ExpectedFailure>,
      FailurePresentation["Type"],
      Schema.Codec.Encoded<FailurePresentation>
    >
  >
>

const contains = (
  values: ReadonlyArray<ActionExecutionId>,
  executionId: ActionExecutionId,
): boolean => values.includes(executionId)

const without = (
  values: ReadonlyArray<ActionExecutionId>,
  executionId: ActionExecutionId,
): ReadonlyArray<ActionExecutionId> =>
  values.filter((candidate) => candidate !== executionId)

const defect = (message: string): never => {
  throw new Error(message)
}

const reduceActionExecutionState = <
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
>(
  state: ActionExecutionState<Success, ExpectedFailure, FailurePresentation>,
  event: ActionExecutionEvent<Success, ExpectedFailure, FailurePresentation>,
): ActionExecutionState<Success, ExpectedFailure, FailurePresentation> => {
  const known =
    contains(state.active, event.executionId) ||
    contains(state.queued, event.executionId)

  switch (event._tag) {
    case "enqueued":
      if (known)
        defect("Action execution identifiers cannot be admitted twice.")
      return { ...state, queued: [...state.queued, event.executionId] }
    case "started":
      if (!contains(state.queued, event.executionId)) {
        return defect("Only a queued Action execution can start.")
      }
      return {
        ...state,
        queued: without(state.queued, event.executionId),
        active: [...state.active, event.executionId],
      }
    case "succeeded":
      if (!contains(state.active, event.executionId)) {
        return defect("Only an active Action execution can succeed.")
      }
      return {
        active: without(state.active, event.executionId),
        queued: state.queued,
        latest: event,
      }
    case "expected-failure":
      if (!contains(state.active, event.executionId)) {
        return defect("Only an active Action execution can fail as typed data.")
      }
      return {
        active: without(state.active, event.executionId),
        queued: state.queued,
        latest: event,
      }
    case "retired":
      if (!known) defect("Only an admitted Action execution can retire.")
      return {
        ...state,
        active: without(state.active, event.executionId),
        queued: without(state.queued, event.executionId),
      }
  }
  return defect("Unknown Action execution transition.")
}

export interface ActionExecutionProjection<
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
> {
  readonly projection: Projection<
    ReturnType<
      typeof ActionExecutionStateSchema<
        Success,
        ExpectedFailure,
        FailurePresentation
      >
    >
  >
  readonly transition: (
    event: ActionExecutionEvent<Success, ExpectedFailure, FailurePresentation>,
  ) => Effect.Effect<void>
  readonly retire: Effect.Effect<void>
}

export const makeActionExecutionProjection = <
  Success extends ContextFreeCodec,
  ExpectedFailure extends ContextFreeCodec,
  FailurePresentation extends ContextFreeCodec,
>(options: {
  readonly id: string
  readonly success: Success
  readonly failure: ExpectedFailure
  readonly presentation: FailurePresentation
  readonly diagnostics?: ProjectionDiagnosticPublication
}): Effect.Effect<
  ActionExecutionProjection<Success, ExpectedFailure, FailurePresentation>
> =>
  Effect.gen(function* () {
    const stateSchema = ActionExecutionStateSchema(
      options.success,
      options.failure,
      options.presentation,
    )
    const eventSchema = ActionExecutionEventSchema(
      options.success,
      options.failure,
      options.presentation,
    )
    const binding = yield* makeProjection({
      id: options.id,
      schema: stateSchema,
      initial: { active: [], queued: [], latest: { _tag: "none" } },
      diagnostics: options.diagnostics,
    })
    const permit = yield* Semaphore.make(1)
    const publisher: ProjectionPublisher<typeof stateSchema> = binding.publisher

    const transition = (
      event: ActionExecutionEvent<
        Success,
        ExpectedFailure,
        FailurePresentation
      >,
    ) =>
      permit.withPermit(
        Effect.gen(function* () {
          const decodedEvent = Schema.decodeUnknownSync(eventSchema)(event, {
            onExcessProperty: "error",
          })
          const current = binding.projection.getSnapshot().value
          const next = reduceActionExecutionState<
            Success,
            ExpectedFailure,
            FailurePresentation
          >(current, decodedEvent)
          const encoded = Schema.encodeSync(stateSchema)(next, {
            onExcessProperty: "error",
          })
          yield* publisher.publish(encoded)
        }),
      )

    return {
      projection: binding.projection,
      transition,
      retire: binding.retire,
    }
  })
