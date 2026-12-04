import type { ProgramStatusPort } from "@outer/processor/program-settle-rule"
import {
  ToolProgramExecutionStatus,
  ToolProgramHostControlService,
  type ToolProgramHostControlServiceApi,
  ToolProgramHostResolutionCommand,
  ToolProgramHostResolutionConsumption,
  type ToolProgramPublicDiagnostic,
} from "@outer/services/execution-surface"
import type { ExecutionSurfaceBootstrapResult } from "@outer/services/execution-surface/runtime"
import { Effect, Option, Predicate, Schema } from "effect"

type RuntimeHostControl = {
  readonly resolvePause: (
    command: ToolProgramHostResolutionCommand,
  ) => Promise<ToolProgramHostResolutionConsumption>
}
type ExecutionSurfaceRuntimeState = NonNullable<
  ExecutionSurfaceBootstrapResult["runtimeState"]
>

function diagnostic(input: {
  readonly code: string
  readonly message: string
  readonly kind?: ToolProgramPublicDiagnostic["kind"]
}): ToolProgramPublicDiagnostic {
  return {
    kind: input.kind ?? "internal_error",
    code: input.code,
    message: input.message,
    retryable: false,
  }
}

function runtimeHostControl(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
): RuntimeHostControl | undefined {
  if (!runtimeState || !("hostControl" in runtimeState)) return undefined
  const candidate = runtimeState.hostControl
  if (!Predicate.isObject(candidate)) return undefined
  const resolvePause = candidate.resolvePause
  if (!Predicate.isFunction(resolvePause)) {
    return undefined
  }
  return {
    resolvePause: (command) => resolvePause(command),
  }
}

export function makeExecutionSurfaceHostControl(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
): ToolProgramHostControlServiceApi {
  const control = runtimeHostControl(runtimeState)
  return ToolProgramHostControlService.of({
    resolvePause: (rawCommand) =>
      Effect.gen(function* () {
        const command = yield* Schema.decodeUnknownEffect(
          ToolProgramHostResolutionCommand,
          { onExcessProperty: "error" },
        )(rawCommand).pipe(
          Effect.mapError(() =>
            diagnostic({
              kind: "invalid_data_value",
              code: "INVALID_TOOL_PROGRAM_HOST_RESOLUTION_COMMAND",
              message: "The Tool Program host-resolution command is invalid.",
            }),
          ),
        )
        if (!control) {
          return yield* Effect.fail(
            diagnostic({
              code: "TOOL_PROGRAM_HOST_CONTROL_UNAVAILABLE",
              message:
                "The selected execution surface has no live host-control continuation.",
            }),
          )
        }
        const result = yield* Effect.tryPromise({
          try: () => control.resolvePause(command),
          catch: () =>
            diagnostic({
              code: "TOOL_PROGRAM_HOST_CONTROL_FAILED",
              message: "The live Tool Program host-control operation failed.",
            }),
        })
        return yield* Schema.decodeUnknownEffect(
          ToolProgramHostResolutionConsumption,
          { onExcessProperty: "error" },
        )(result).pipe(
          Effect.mapError(() =>
            diagnostic({
              code: "INVALID_TOOL_PROGRAM_HOST_CONTROL_RESULT",
              message: "The live Tool Program host-control result is invalid.",
            }),
          ),
        )
      }),
  })
}

const decodeProgramStatus = Schema.decodeUnknownOption(
  ToolProgramExecutionStatus,
)

export function executionSurfaceProgramStop(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
) {
  const port = runtimeState?.programStop
  return Predicate.isFunction(port)
    ? async (reason: string) => {
        await port(reason)
      }
    : undefined
}

const decodeProgramCatalog = Schema.decodeUnknownOption(
  Schema.Struct({ namespaces: Schema.String, signatures: Schema.String }),
)

export function executionSurfaceProgramCatalog(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
) {
  return Option.getOrUndefined(
    decodeProgramCatalog(runtimeState?.programCatalog),
  )
}

export function executionSurfaceProgramStatus(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
): ProgramStatusPort | undefined {
  const port = runtimeState?.programStatus
  if (!Predicate.isFunction(port)) return undefined
  return (executionId) =>
    Option.getOrNull(decodeProgramStatus(port(executionId)))
}
