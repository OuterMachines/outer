import type { ProcessorHarnessToolDefinition } from "@outer/processor"
import {
  type LlmHost,
  type ProgramPlaceHost,
  ProgramRunRequest,
} from "@outer/services/execution-surface/runtime"
import {
  decodeLlmProgramRequest,
  LlmProgramRequestSchema,
} from "@outer/services/model"
import { Effect, Schema } from "effect"

export const HARNESS_LLM_TOOL_NAME = "llm"
export const HARNESS_RUN_TOOL_NAME = "run"

const llmParameters = {
  ...Schema.toJsonSchemaDocument(LlmProgramRequestSchema).schema,
}

function harnessLlmTool(llmHost: LlmHost): ProcessorHarnessToolDefinition {
  return {
    name: HARNESS_LLM_TOOL_NAME,
    label: "llm",
    description:
      "For scripts only: asks a model one question about input your script built and returns its answer. It has no tools and no effects. Pass prompt, optionally input and a JSON Schema for a parsed answer, and optionally harness, model, thinking, speed and maxTokens.",
    parameters: llmParameters,
    exposure: "code_mode",
    execute: (_callId: string, args: Schema.Json, signal?: AbortSignal) =>
      llmHost.invoke(decodeLlmProgramRequest(args), {
        signal: signal ?? new AbortController().signal,
      }),
  }
}

const runParameters = {
  ...Schema.toJsonSchemaDocument(ProgramRunRequest).schema,
}

const decodeRunRequest = Schema.decodeUnknownEffect(ProgramRunRequest)

function harnessRunTool(
  place: ProgramPlaceHost,
): ProcessorHarnessToolDefinition {
  return {
    name: HARNESS_RUN_TOOL_NAME,
    label: "run",
    description:
      "Runs one shell command in this Task's folder under its command rules and returns its stdout, stderr and exitCode. For scripts only; give command, and optionally stdin and tty.",
    parameters: runParameters,
    exposure: "code_mode",
    execute: (callId: string, args: Schema.Json, signal?: AbortSignal) => {
      const executionId = `harness-run:${callId}`
      return Effect.runPromise(
        decodeRunRequest(args).pipe(
          Effect.flatMap((request) =>
            Effect.tryPromise({
              try: () =>
                place.run(request, {
                  signal: signal ?? new AbortController().signal,
                  callId,
                  executionId,
                }),
              catch: (cause) => cause,
            }),
          ),
          Effect.ensuring(
            Effect.promise(async () => place.settle?.({ executionId })),
          ),
        ),
      )
    },
  }
}

export type HarnessCodeModePort = {
  readonly tools: ReadonlyArray<ProcessorHarnessToolDefinition>
  readonly ownCodeMode: boolean
}

export function harnessCodeModePort(input: {
  readonly tools: ReadonlyArray<ProcessorHarnessToolDefinition>
  readonly commit: { readonly harnessCodeMode?: true } | undefined
  readonly operations: ReadonlyArray<string>
  readonly llmHost: LlmHost
  readonly place?: ProgramPlaceHost
}): HarnessCodeModePort {
  if (input.commit?.harnessCodeMode !== true)
    return { tools: input.tools, ownCodeMode: false }
  const place = input.place
  return {
    tools: [
      ...input.tools,
      ...(input.operations.includes(HARNESS_LLM_TOOL_NAME)
        ? [harnessLlmTool(input.llmHost)]
        : []),
      ...(place !== undefined &&
      input.operations.includes(HARNESS_RUN_TOOL_NAME)
        ? [harnessRunTool(place)]
        : []),
    ],
    ownCodeMode: true,
  }
}
