import {
  EXEC_COMMAND_PROTOCOL_VERSION,
  EXEC_FENCE_PROTOCOL_VERSION,
  EXEC_PROCESS_PROTOCOL_VERSION,
  EXEC_PROCESS_RESPONSE_PROTOCOL_VERSION,
  EXEC_RESPONSE_PROTOCOL_VERSION,
  EXEC_RUN_PROTOCOL_VERSION,
  EXEC_RUN_RESPONSE_PROTOCOL_VERSION,
  EXEC_WORKSPACE_PROTOCOL_VERSION,
  decodeExecServerCommand,
  decodeExecServerResponse,
  decodeExecFenceMetadata,
  ExecServerCommandSchema,
  type ExecServerCommand,
  type ExecServerHostProtocolBoundaryValue,
  ExecServerResponseSchema,
  type ExecServerResponse,
  ExecFenceMetadataSchema,
  type ExecFenceMetadata,
} from "@outer/place-kernel/exec-server-host-protocol"
import { PlaceError, placeError } from "@outer/services/place"
import { Clock, Duration, Effect, Result, Schema } from "effect"

export {
  EXEC_COMMAND_PROTOCOL_VERSION,
  EXEC_FENCE_PROTOCOL_VERSION,
  EXEC_PROCESS_PROTOCOL_VERSION,
  EXEC_PROCESS_RESPONSE_PROTOCOL_VERSION,
  EXEC_RESPONSE_PROTOCOL_VERSION,
  EXEC_RUN_PROTOCOL_VERSION,
  EXEC_RUN_RESPONSE_PROTOCOL_VERSION,
  EXEC_WORKSPACE_PROTOCOL_VERSION,
  decodeExecServerCommand,
  decodeExecServerResponse,
  decodeExecFenceMetadata,
  ExecServerCommandSchema,
  type ExecServerCommand,
  type ExecServerHostProtocolBoundaryValue,
  ExecServerResponseSchema,
  type ExecServerResponse,
  ExecFenceMetadataSchema,
  type ExecFenceMetadata,
}

export const ExecRefusalSchema = Schema.Struct({
  protocol: Schema.Literal("outer.exec-refusal.v1"),
  commandId: Schema.optional(Schema.String),
  code: Schema.String,
  reason: Schema.String,
})

export type ExecRefusal = typeof ExecRefusalSchema.Type

export const execServerRefusal = Schema.decodeUnknownOption(ExecRefusalSchema)

export const execRefusalMessage = (action: string, refusal: ExecRefusal) =>
  refusal.reason === refusal.code
    ? `The exec server refused ${action} (${refusal.code}).`
    : `The exec server refused ${action}: ${refusal.reason} (${refusal.code}).`

export const EXEC_SERVER_REQUESTS_AT_ONCE = 32
export const EXEC_SERVER_STREAMS_AT_ONCE = 256
const EXEC_CAPACITY_HOLD_MS = 60_000
const EXEC_CAPACITY_PAUSE = Duration.millis(250)

export const execRefusalUnstarted = (refusal: ExecRefusal) =>
  refusal.code === "start_unanswered"

export const execRefusalAtCapacity = (refusal: ExecRefusal) =>
  refusal.code === "capacity_refused"

export const execAtCapacity = (action: string) =>
  placeError({
    code: "resource_exhausted",
    retryable: true,
    message: `The exec server refused ${action}: it already held its ${String(EXEC_SERVER_REQUESTS_AT_ONCE)} requests or ${String(EXEC_SERVER_STREAMS_AT_ONCE)} running commands at once (capacity_refused).`,
  })

export const execCapacityGaveUp = (cause: PlaceError) =>
  placeError({
    code: "resource_exhausted",
    message: `${cause.message.replace(/\.$/u, "")}, and still did after ${String(EXEC_CAPACITY_HOLD_MS / 1000)} seconds of trying again, so this call did not run. The commands already running there go on.`,
    cause,
  })

export const atExecCapacity = (cause: unknown): cause is PlaceError =>
  cause instanceof PlaceError &&
  cause.code === "resource_exhausted" &&
  cause.retryable

export const retryAtExecCapacity = <A, E, R>(
  attempt: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | PlaceError, R> =>
  Effect.gen(function* () {
    const until = (yield* Clock.currentTimeMillis) + EXEC_CAPACITY_HOLD_MS
    while (true) {
      const tried = yield* Effect.result(attempt)
      if (Result.isSuccess(tried)) return tried.success
      const cause = tried.failure
      if (!atExecCapacity(cause)) return yield* Effect.fail(cause)
      if ((yield* Clock.currentTimeMillis) >= until)
        return yield* execCapacityGaveUp(cause)
      yield* Effect.sleep(EXEC_CAPACITY_PAUSE)
    }
  })

export const decodeExecServerBoundaryCommand = (
  boundaryValue: ExecServerHostProtocolBoundaryValue,
) => decodeExecServerCommand(boundaryValue)
