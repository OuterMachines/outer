import {
  type ToolProgramHostResolutionCommand,
  type ToolProgramHostResolutionConsumption,
  ToolProgramPublicDiagnostic as ToolProgramPublicDiagnosticSchema,
  type ToolProgramPublicDiagnostic,
} from "@outer/services/execution-surface"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import type { RunnerToolProgramHostControl } from "#outer/task/invocation/runtime/place-runner-service"

interface ToolProgramLiveHostControlServiceApi {
  readonly resolvePause: (
    command: ToolProgramHostResolutionCommand,
  ) => Effect.Effect<
    ToolProgramHostResolutionConsumption,
    ToolProgramPublicDiagnostic
  >
  readonly register?: (input: {
    readonly owner: import("@outer/invocation-runtime-protocol").RunnerToolProgramLifecycleFrame["owner"]
    readonly control: RunnerToolProgramHostControl
  }) => Effect.Effect<void>
  readonly unregister?: (input: {
    readonly taskId: string
    readonly attemptId: string
  }) => Effect.Effect<void>
}

export class ToolProgramLiveHostControlService extends EffectContext.Service<
  ToolProgramLiveHostControlService,
  ToolProgramLiveHostControlServiceApi
>()("@outer/distro/ToolProgramLiveHostControlService") {}

function liveControlKey(input: {
  readonly taskId: string
  readonly attemptId: string
}) {
  return `${input.taskId}\u0000${input.attemptId}\u0000${input.attemptId}`
}

export const toolProgramLiveHostControlServiceLayer = Layer.sync(
  ToolProgramLiveHostControlService,
  () => {
    const controls = new Map<
      string,
      {
        readonly owner: import("@outer/invocation-runtime-protocol").RunnerToolProgramLifecycleFrame["owner"]
        readonly control: RunnerToolProgramHostControl
      }
    >()
    return ToolProgramLiveHostControlService.of({
      register: ({ owner, control }) =>
        Effect.sync(() => {
          controls.set(liveControlKey(owner), { owner, control })
        }),
      unregister: (owner) =>
        Effect.sync(() => {
          controls.delete(liveControlKey(owner))
        }),
      resolvePause: (command) =>
        Effect.gen(function* () {
          const target = controls.get(liveControlKey(command))
          if (!target) {
            return yield* Effect.fail(
              diagnostic({
                kind: "execution_lost",
                code: "TOOL_PROGRAM_LIVE_CONTROL_NOT_FOUND",
                message:
                  "The owning runner no longer has a live Tool Program control channel.",
              }),
            )
          }
          const acknowledgement = yield* target.control
            .resolvePause({ owner: target.owner, command })
            .pipe(
              Effect.mapError(() =>
                diagnostic({
                  kind: "internal_error",
                  code: "TOOL_PROGRAM_LIVE_CONTROL_FAILED",
                  message:
                    "The Tool Program host-resolution channel failed closed.",
                }),
              ),
            )
          if (
            acknowledgement.status === "consumed" &&
            acknowledgement.consumedAt
          ) {
            return {
              status: "consumed" as const,
              resolutionId: acknowledgement.resolutionId,
              consumedAt: acknowledgement.consumedAt,
            }
          }
          const publicDiagnostic = Schema.decodeUnknownOption(
            ToolProgramPublicDiagnosticSchema,
          )(acknowledgement.diagnostic)
          return {
            status:
              acknowledgement.status === "replayed" ? "replayed" : "refused",
            resolutionId: acknowledgement.resolutionId,
            diagnostic: Option.isSome(publicDiagnostic)
              ? publicDiagnostic.value
              : diagnostic({
                  code: "TOOL_PROGRAM_HOST_RESOLUTION_REFUSED",
                  message: "The runner refused the host resolution.",
                }),
          }
        }),
    })
  },
)

function diagnostic(input: {
  readonly code: string
  readonly message: string
  readonly kind?: ToolProgramPublicDiagnostic["kind"]
}): ToolProgramPublicDiagnostic {
  return {
    kind: input.kind ?? "permission_denied",
    code: input.code,
    message: input.message,
    retryable: false,
  }
}
