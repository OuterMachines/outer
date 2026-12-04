import type { ToolDispatchSource } from "@outer/services/execution-surface/runtime"
import { TOOL_DISPATCH_PREFIX, toolCallIdSegment } from "@outer/services/tool"
export { toolCallRerunKey } from "@outer/services/tool"

export function executionSurfaceToolDispatchCallId(input: {
  source?: ToolDispatchSource
  childIndex: number
}): string {
  const surfaceId = input.source?.surfaceId || "surface"
  const controllerToolCallId = input.source?.controllerToolCallId || "root"
  const programExecutionId = input.source?.programExecutionId || "program"
  const runtimeDispatchId = input.source?.runtimeDispatchId || "dispatch"

  return [
    TOOL_DISPATCH_PREFIX,
    toolCallIdSegment(surfaceId),
    toolCallIdSegment(controllerToolCallId),
    toolCallIdSegment(programExecutionId),
    toolCallIdSegment(runtimeDispatchId),
    String(input.childIndex),
  ].join(":")
}
