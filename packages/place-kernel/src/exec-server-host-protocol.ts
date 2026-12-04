import { Effect, Schema } from "effect"
import {
  PlacePositiveIntegerSchema,
  PlaceRefSchema,
  PlaceSha256Schema,
} from "./primitives.js"

export const EXEC_PROCESS_PROTOCOL_VERSION = "outer.exec-process.v1" as const
export const EXEC_COMMAND_PROTOCOL_VERSION = "outer.exec-command.v1" as const
export const EXEC_FENCE_PROTOCOL_VERSION = "outer.exec-fence.v1" as const
export const EXEC_WORKSPACE_PROTOCOL_VERSION =
  "outer.exec-workspace.v1" as const
export const EXEC_PROCESS_RESPONSE_PROTOCOL_VERSION =
  "outer.exec-process-response.v1" as const
export const EXEC_RUN_PROTOCOL_VERSION = "outer.exec-run.v1" as const
export const EXEC_RESPONSE_PROTOCOL_VERSION = "outer.exec-response.v1" as const
export const EXEC_RUN_RESPONSE_PROTOCOL_VERSION =
  "outer.exec-run-response.v1" as const

const strictDecodeOptions = { onExcessProperty: "error" as const }

export type ExecServerHostProtocolBoundaryValue = Schema.Schema.Type<
  typeof Schema.Unknown
>

export const ExecFenceMetadataSchema = Schema.Struct({
  protocol: Schema.Literal(EXEC_FENCE_PROTOCOL_VERSION),
  leaseId: PlaceRefSchema,
  epoch: PlacePositiveIntegerSchema,
  tokenHash: PlaceSha256Schema,
})

export type ExecFenceMetadata = Schema.Schema.Type<
  typeof ExecFenceMetadataSchema
>

export const ExecServerCommandSchema = Schema.Struct({
  protocol: Schema.Literal(EXEC_COMMAND_PROTOCOL_VERSION),
  commandId: PlaceRefSchema,
  action: Schema.Literals([
    "admit",
    "wake",
    "launch_attempt",
    "quiesce",
    "sample",
    "release",
    "verify_runtime",
  ]),
  leaseId: PlaceRefSchema,
  epoch: PlacePositiveIntegerSchema,
  hostTimeUnixMs: Schema.optional(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  ),
})

export type ExecServerCommand = Schema.Schema.Type<
  typeof ExecServerCommandSchema
>

export const ExecServerResponseSchema = Schema.Struct({
  protocol: Schema.Literal(EXEC_RESPONSE_PROTOCOL_VERSION),
  commandId: PlaceRefSchema,
  leaseId: PlaceRefSchema,
  epoch: PlacePositiveIntegerSchema,
  disposition: Schema.Literal("accepted"),
  execServerDigest: Schema.optional(PlaceSha256Schema),
})

export type ExecServerResponse = Schema.Schema.Type<
  typeof ExecServerResponseSchema
>

export class ExecServerHostProtocolError extends Schema.TaggedError<ExecServerHostProtocolError>()(
  "ExecServerHostProtocolError",
  {
    code: Schema.Literals(["schema_refused", "lease_epoch_mismatch"]),
    message: Schema.String,
  },
) {}

export const decodeExecFenceMetadata = (
  boundaryValue: ExecServerHostProtocolBoundaryValue,
) =>
  Schema.decodeUnknownEffect(
    ExecFenceMetadataSchema,
    strictDecodeOptions,
  )(boundaryValue)

export const decodeExecServerCommand = (
  boundaryValue: ExecServerHostProtocolBoundaryValue,
) =>
  Schema.decodeUnknownEffect(
    ExecServerCommandSchema,
    strictDecodeOptions,
  )(boundaryValue)

export const decodeExecServerResponse = (
  boundaryValue: ExecServerHostProtocolBoundaryValue,
) =>
  Schema.decodeUnknownEffect(
    ExecServerResponseSchema,
    strictDecodeOptions,
  )(boundaryValue)

export const requireExecServerResponseCurrentness = (input: {
  readonly expectedFence: ExecFenceMetadata
  readonly response: ExecServerHostProtocolBoundaryValue
}): Effect.Effect<ExecServerResponse, ExecServerHostProtocolError> =>
  decodeExecServerResponse(input.response).pipe(
    Effect.mapError(
      () =>
        new ExecServerHostProtocolError({
          code: "schema_refused",
          message: "Exec server response was refused.",
        }),
    ),
    Effect.flatMap((response) =>
      response.leaseId === input.expectedFence.leaseId &&
      response.epoch === input.expectedFence.epoch
        ? Effect.succeed(response)
        : Effect.fail(
            new ExecServerHostProtocolError({
              code: "lease_epoch_mismatch",
              message:
                "Exec server response did not echo the committed lease epoch.",
            }),
          ),
    ),
  )
