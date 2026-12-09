import type { ServiceExecutionContext } from "./context.js"
import type {
  RunnerMessageWriteBeforeHookEvent,
  RunnerMessageWriteBeforeHookResult,
  RunnerPermissionRequestBeforeHookEvent,
  RunnerPermissionRequestBeforeHookResult,
  RunnerPromptSubmitBeforeHookEvent,
  RunnerPromptSubmitBeforeHookResult,
  RunnerRunFinalizeBeforeHookEvent,
  RunnerRunFinalizeBeforeHookResult,
  RunnerRunStopBeforeHookEvent,
  RunnerRunStopBeforeHookResult,
  RunnerServiceExecuteAfterHookEvent,
  RunnerServiceExecuteBeforeHookEvent,
  RunnerServiceExecuteBeforeHookResult,
  RunnerSessionStartBeforeHookEvent,
  RunnerSessionStartBeforeHookResult,
  RunnerToolExecuteAfterHookEvent,
  RunnerToolExecuteBeforeHookEvent,
  RunnerToolExecuteBeforeHookResult,
} from "./hook-schemas.js"

export const RUNNER_HOOK_DEFINITIONS = {
  "tool.execute.before": { mode: "modifying" },
  "tool.execute.after": { mode: "observer" },
  "permission.request.before": { mode: "modifying" },
  "service.execute.before": { mode: "modifying" },
  "service.execute.after": { mode: "observer" },
  "message.write.before": { mode: "sync-only" },
  "run.finalize.before": { mode: "modifying" },
  "run.stop.before": { mode: "modifying" },
  "session.start.before": { mode: "modifying" },
  "prompt.submit.before": { mode: "modifying" },
} as const

export type RunnerHookName = keyof typeof RUNNER_HOOK_DEFINITIONS
export type RunnerHookMode =
  (typeof RUNNER_HOOK_DEFINITIONS)[RunnerHookName]["mode"]

type HookNamesByMode<Mode extends RunnerHookMode> = {
  [Name in RunnerHookName]: (typeof RUNNER_HOOK_DEFINITIONS)[Name]["mode"] extends Mode
    ? Name
    : never
}[RunnerHookName]

export type RunnerModifyingHookName = HookNamesByMode<"modifying">
export type RunnerObserverHookName = HookNamesByMode<"observer">
export type RunnerSyncHookName = HookNamesByMode<"sync-only">

// oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: RUNNER_HOOK_DEFINITIONS is the closed hook-name source, so Object.keys returns exactly RunnerHookName members.
const closedRunnerHookNames = Object.keys(
  RUNNER_HOOK_DEFINITIONS,
) as RunnerHookName[]
export const RUNNER_HOOK_NAMES = closedRunnerHookNames

const runnerHookNames = new Set<string>(RUNNER_HOOK_NAMES)

export function isRunnerHookName(value: string): value is RunnerHookName {
  return runnerHookNames.has(value)
}

export function getRunnerHookMode(name: RunnerHookName): RunnerHookMode {
  return RUNNER_HOOK_DEFINITIONS[name].mode
}

export interface RunnerHookEventMap {
  "tool.execute.before": RunnerToolExecuteBeforeHookEvent
  "tool.execute.after": RunnerToolExecuteAfterHookEvent
  "permission.request.before": RunnerPermissionRequestBeforeHookEvent
  "service.execute.before": RunnerServiceExecuteBeforeHookEvent
  "service.execute.after": RunnerServiceExecuteAfterHookEvent
  "message.write.before": RunnerMessageWriteBeforeHookEvent
  "run.finalize.before": RunnerRunFinalizeBeforeHookEvent
  "run.stop.before": RunnerRunStopBeforeHookEvent
  "session.start.before": RunnerSessionStartBeforeHookEvent
  "prompt.submit.before": RunnerPromptSubmitBeforeHookEvent
}

export interface RunnerHookResultMap {
  "tool.execute.before": RunnerToolExecuteBeforeHookResult
  "tool.execute.after": void
  "permission.request.before": RunnerPermissionRequestBeforeHookResult
  "service.execute.before": RunnerServiceExecuteBeforeHookResult
  "service.execute.after": void
  "message.write.before": RunnerMessageWriteBeforeHookResult
  "run.finalize.before": RunnerRunFinalizeBeforeHookResult
  "run.stop.before": RunnerRunStopBeforeHookResult
  "session.start.before": RunnerSessionStartBeforeHookResult
  "prompt.submit.before": RunnerPromptSubmitBeforeHookResult
}

export interface RunnerHookHandlerContext extends ServiceExecutionContext {
  serviceId: string
  hookName: RunnerHookName
}

export type RunnerHookHandler<Name extends RunnerHookName> = (
  event: RunnerHookEventMap[Name],
  context: RunnerHookHandlerContext,
) => Name extends RunnerSyncHookName
  ? RunnerHookResultMap[Name] | void
  : Promise<RunnerHookResultMap[Name] | void> | RunnerHookResultMap[Name] | void

export interface RunnerHookRegistration<
  Name extends RunnerHookName = RunnerHookName,
> {
  name: Name
  handler: RunnerHookHandler<Name>
  priority?: number
}

export type RunnerHookRegistrationMap = {
  [Name in RunnerHookName]: RunnerHookRegistration<Name>
}[RunnerHookName]
