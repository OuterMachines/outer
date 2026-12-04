import {
  PlaceRefSchema,
  type ExecServerHostProtocolBoundaryValue,
  type ExecServerResponse,
  ExecFenceMetadataSchema,
  type ExecFenceMetadata,
  requireExecServerResponseCurrentness,
} from "@outer/place-kernel"
import { Context, Effect, Layer, Schema } from "effect"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const ExecFenceRotationRequestSchema = Schema.Struct({
  cellId: PlaceRefSchema,
  reason: Schema.Literals(["admit", "wake"]),
  previous: Schema.NullOr(ExecFenceMetadataSchema),
  next: ExecFenceMetadataSchema,
})

export const ExecFenceInstallPlanSchema = Schema.Struct({
  cellId: PlaceRefSchema,
  reason: Schema.Literals(["admit", "wake"]),
  action: Schema.Literal("install_exec_fence_metadata"),
  execTransport: Schema.Literal("vsock"),
  metadata: ExecFenceMetadataSchema,
})

export type ExecFenceInstallPlan = Schema.Schema.Type<
  typeof ExecFenceInstallPlanSchema
>

export class ExecFencePlannerError extends Schema.TaggedError<ExecFencePlannerError>()(
  "ExecFencePlannerError",
  {
    code: Schema.Literals(["exec_fence_invalid", "exec_epoch_mismatch"]),
    message: Schema.String,
  },
) {}

export const planExecFenceInstall = (
  boundaryValue: ExecServerHostProtocolBoundaryValue,
): Effect.Effect<ExecFenceInstallPlan, ExecFencePlannerError> =>
  Schema.decodeUnknownEffect(
    ExecFenceRotationRequestSchema,
    strictDecodeOptions,
  )(boundaryValue).pipe(
    Effect.mapError(
      () =>
        new ExecFencePlannerError({
          code: "exec_fence_invalid",
          message: "Exec server fence rotation request was refused.",
        }),
    ),
    Effect.flatMap((request) => {
      if (request.reason === "wake" && request.previous === null) {
        return Effect.fail(
          new ExecFencePlannerError({
            code: "exec_fence_invalid",
            message:
              "Wake requires the previously installed exec server fence.",
          }),
        )
      }
      if (request.previous !== null) {
        if (request.next.leaseId !== request.previous.leaseId) {
          return Effect.fail(
            new ExecFencePlannerError({
              code: "exec_fence_invalid",
              message: "Exec server wake cannot substitute a foreign lease.",
            }),
          )
        }
        if (request.next.epoch <= request.previous.epoch) {
          return Effect.fail(
            new ExecFencePlannerError({
              code: "exec_fence_invalid",
              message:
                "Exec server fence epoch must advance at admission or wake.",
            }),
          )
        }
        if (request.next.tokenHash === request.previous.tokenHash) {
          return Effect.fail(
            new ExecFencePlannerError({
              code: "exec_fence_invalid",
              message:
                "Exec server token hash must rotate at admission or wake.",
            }),
          )
        }
      }
      return Schema.decodeUnknownEffect(
        ExecFenceInstallPlanSchema,
        strictDecodeOptions,
      )({
        cellId: request.cellId,
        reason: request.reason,
        action: "install_exec_fence_metadata",
        execTransport: "vsock",
        metadata: request.next,
      }).pipe(
        Effect.mapError(
          () =>
            new ExecFencePlannerError({
              code: "exec_fence_invalid",
              message: "Exec server fence install plan was refused.",
            }),
        ),
      )
    }),
  )

export const requireExecResponseEpoch = (
  expectedFence: ExecFenceMetadata,
  response: ExecServerHostProtocolBoundaryValue,
): Effect.Effect<ExecServerResponse, ExecFencePlannerError> =>
  requireExecServerResponseCurrentness({ expectedFence, response }).pipe(
    Effect.mapError(
      () =>
        new ExecFencePlannerError({
          code: "exec_epoch_mismatch",
          message:
            "Exec server response did not echo the committed lease epoch.",
        }),
    ),
  )

export interface ExecFencePlannerApi {
  readonly planInstall: (
    boundaryValue: ExecServerHostProtocolBoundaryValue,
  ) => Effect.Effect<ExecFenceInstallPlan, ExecFencePlannerError>
  readonly requireResponseEpoch: (
    expectedFence: ExecFenceMetadata,
    response: ExecServerHostProtocolBoundaryValue,
  ) => Effect.Effect<ExecServerResponse, ExecFencePlannerError>
}

export class ExecFencePlanner extends Context.Service<
  ExecFencePlanner,
  ExecFencePlannerApi
>()("@outer/exec-server/ExecFencePlanner") {}

export const ExecFencePlannerLive = Layer.succeed(ExecFencePlanner, {
  planInstall: planExecFenceInstall,
  requireResponseEpoch: requireExecResponseEpoch,
})
