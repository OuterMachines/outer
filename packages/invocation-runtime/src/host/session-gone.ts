import { EXECUTOR_SESSION_GONE } from "@outer/processor/executor"
import type { SandboxRunOutput } from "@outer/services/sandbox"

export const SESSION_LET_GO =
  "The worker had already let this Task's session go when the turn reached it, so the turn starts again at once in a new session."

export function sessionGoneOutput(reason: string): SandboxRunOutput {
  return {
    status: "error",
    result: null,
    error: reason,
    termination: {
      kind: "error",
      stopReason: {
        kind: "executor_refused",
        reason,
        providerReason: EXECUTOR_SESSION_GONE,
      },
    },
  }
}
