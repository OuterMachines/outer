import { normalizeToolProgramFailure } from "@outer/services/execution-surface"
import {
  type CodeModeRuntimeKernelInput,
  createCodeModeRuntimeKernel,
} from "@outer/tool-program-runtime/code-mode-runtime"
import { Cause, Effect, Context as EffectContext, Scope } from "effect"

export type ToolProgramRuntimeKernel = Effect.Success<
  ReturnType<typeof createCodeModeRuntimeKernel>
>

export interface ToolProgramRuntimeFactoryServiceApi {
  readonly create: (
    input: CodeModeRuntimeKernelInput,
  ) => Effect.Effect<
    ToolProgramRuntimeKernel,
    ReturnType<typeof normalizeToolProgramFailure>,
    Scope.Scope
  >
}

export class ToolProgramRuntimeFactoryService extends EffectContext.Service<
  ToolProgramRuntimeFactoryService,
  ToolProgramRuntimeFactoryServiceApi
>()("@outer/ToolProgramRuntimeFactoryService") {}

export function makeToolProgramRuntimeFactoryService(): ToolProgramRuntimeFactoryServiceApi {
  return {
    create: (input) =>
      createCodeModeRuntimeKernel(input).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.fail(normalizeToolProgramFailure({ source: "internal" })),
        ),
      ),
  }
}
