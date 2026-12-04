import type {
  ProcessorToolAccessHint,
  ProcessorToolDefinition,
} from "@outer/processor"
import { synthesizePreflightFromAccessHints } from "@outer/processor"
import { preflightCoreBashTool } from "./bash/tool.js"

export function resolveCoreToolPreflight(
  toolName: string,
  accessHints?: ProcessorToolAccessHint[],
): ProcessorToolDefinition["preflight"] | undefined {
  if (toolName === "bash") {
    return preflightCoreBashTool
  }

  if (!accessHints || accessHints.length === 0) {
    return undefined
  }

  return async (args, context) =>
    synthesizePreflightFromAccessHints({
      toolName,
      args,
      accessHints,
      context,
    })
}
