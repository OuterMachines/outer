import type { Path } from "effect/Path"

import type { SandboxRunInput } from "./protocol.js"

function uniquePaths(paths: ReadonlyArray<string | undefined>) {
  return [
    ...new Set(
      paths.filter((entry): entry is string => Boolean(entry?.trim())),
    ),
  ]
}

/**
 * Returns the host roots required to load every executable artifact frozen into
 * a sandbox run. Workspace providers must carry these roots into the execution
 * cell's read grant; otherwise a valid Processor or callable can be selected
 * but denied before its bundle is loaded.
 */
export function executableHostReadPaths(
  path: Path,
  input: Pick<
    SandboxRunInput,
    | "processorExecution"
    | "llmHarnesses"
    | "executionSurfaceExecution"
    | "providerExecutions"
    | "mcpServerExecutions"
  >,
): ReadonlyArray<string> {
  const executions = [
    input.processorExecution,
    ...(input.llmHarnesses ?? []),
    input.executionSurfaceExecution,
    ...(input.providerExecutions ?? []),
    ...(input.mcpServerExecutions ?? []),
  ]

  return uniquePaths(
    executions.flatMap((execution) => {
      if (!execution) return []
      const packageRootHostPath =
        "packageRootHostPath" in execution
          ? execution.packageRootHostPath?.trim()
          : undefined
      const hostEntryPath =
        "hostEntryPath" in execution
          ? execution.hostEntryPath?.trim()
          : undefined
      return [
        packageRootHostPath,
        hostEntryPath ? path.dirname(hostEntryPath) : undefined,
      ]
    }),
  )
}
