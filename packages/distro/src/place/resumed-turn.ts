import {
  EXECUTOR_HOST_LOST,
  EXECUTOR_MCP_TOOLS_LEARNED,
  EXECUTOR_SESSION_GONE,
  EXECUTOR_SESSION_UNUSABLE,
  EXECUTOR_SESSION_UNUSABLE_AFTER_TOOLS,
} from "@outer/processor/executor"

export const RESUME_REFUSED = "resume_refused"
export const RUNNER_START_DEADLINE = "runner_start_deadline"
export const RUNNER_START_RETRIED = "runner_start_retried"

function diagnosed(
  result: { readonly diagnostics?: ReadonlyArray<{ readonly code: string }> },
  code: string,
) {
  return (
    result.diagnostics?.some((diagnostic) => diagnostic.code === code) === true
  )
}

export function refusedToResume(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return diagnosed(result, RESUME_REFUSED)
}

export function lostItsHost(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return diagnosed(result, EXECUTOR_HOST_LOST)
}

export function missedItsStartDeadline(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return diagnosed(result, RUNNER_START_DEADLINE)
}

export function gaveUpItsSession(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  if (diagnosed(result, EXECUTOR_SESSION_UNUSABLE)) return "takes_again"
  if (diagnosed(result, EXECUTOR_SESSION_UNUSABLE_AFTER_TOOLS)) return "acted"
  return undefined
}

export function foundItsSessionGone(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return diagnosed(result, EXECUTOR_SESSION_GONE)
}

export function learnedItsMcpTools(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return diagnosed(result, EXECUTOR_MCP_TOOLS_LEARNED)
}
