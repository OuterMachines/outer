export type {
  ProcessorToolAccessHint,
  ProcessorToolDefinition,
  ProcessorToolDescriptor,
  ProcessorToolEffects,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
} from "@outer/processor"
export * from "./protocol.js"

export const TOOL_RESULT_MAX_BYTES = 512 * 1024
export const TOOL_DISPATCH_PREFIX = "tool-dispatch"
const PROGRAM_CALL_PREFIX = "program"
const DISPATCH_CONTROLLER_SEGMENT = 2
const DISPATCH_EXECUTION_SEGMENT = 3
const DISPATCH_RUNTIME_SEGMENT = 4
const DISPATCH_CHILD_SEGMENT = 5
const RUNTIME_DISPATCH_SEGMENT = /^runtime_\d+$/

export function toolCallRerunKey(toolCallId: string): string {
  const segments = toolCallId.split(":")
  if (segments.length !== 6 || segments[0] !== TOOL_DISPATCH_PREFIX)
    return toolCallId
  const placedByRuntime = RUNTIME_DISPATCH_SEGMENT.test(
    segments[DISPATCH_RUNTIME_SEGMENT] ?? "",
  )
  return segments
    .filter(
      (_, index) =>
        index !== DISPATCH_EXECUTION_SEGMENT &&
        !(placedByRuntime && index === DISPATCH_CHILD_SEGMENT),
    )
    .join(":")
}

export function toolCallIdSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_") || "id"
}

export function programToolCallId(attemptId: string): string {
  return `${PROGRAM_CALL_PREFIX}:${attemptId}`
}

export function toolCallPlaceInAttempt(input: {
  readonly toolCallId: string
  readonly attemptId: string
}): string {
  const program = programToolCallId(input.attemptId)
  const segments = toolCallRerunKey(input.toolCallId).split(":")
  if (segments[0] === TOOL_DISPATCH_PREFIX)
    return segments
      .map((segment, index) =>
        index === DISPATCH_CONTROLLER_SEGMENT &&
        segment === toolCallIdSegment(program)
          ? PROGRAM_CALL_PREFIX
          : segment,
      )
      .join(":")
  if (input.toolCallId === program) return PROGRAM_CALL_PREFIX
  return input.toolCallId.startsWith(`${program}:`)
    ? `${PROGRAM_CALL_PREFIX}${input.toolCallId.slice(program.length)}`
    : input.toolCallId
}
