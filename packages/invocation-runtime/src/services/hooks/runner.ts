import { Effect, Context as EffectContext, Layer, Predicate } from "effect"
import type {
  LoadedService,
  RunnerHookEventMap,
  RunnerHookHandler,
  RunnerHookHandlerContext,
  RunnerHookMode,
  RunnerHookName,
  RunnerHookRegistrationMap,
  RunnerHookResultMap,
  RunnerModifyingHookName,
  RunnerObserverHookName,
  RunnerPromptSubmitBeforeHookEvent,
  RunnerSessionStartBeforeHookEvent,
  RunnerSyncHookName,
  ServiceExecutionContext,
} from "../types/index.js"
import {
  getRunnerHookMode,
  isRunnerHookName,
  RUNNER_HOOK_NAMES,
} from "../types/index.js"
import {
  appendAdditionalContextsToPrompt,
  appendResultAdditionalContexts,
  cloneMessageRecord,
  decodeAdditionalContextResult,
  decodeMessageWriteBeforeHookResult,
  decodeOptional,
  decodePermissionRequestBeforeHookResult,
  decodePromptSubmitBeforeHookResult,
  decodeServiceExecuteBeforeHookResult,
  decodeToolExecuteBeforeHookResult,
  hasPromptSubmitPatch,
  isPromiseLike,
  normalizeBlockReason,
  normalizePriority,
  readRecord,
  toErrorMessage,
  toFinalizeHookResult,
} from "./decoders.js"

interface RegisteredRunnerHook<Name extends RunnerHookName = RunnerHookName> {
  serviceId: string
  hookName: Name
  handler: RunnerHookHandler<Name>
  priority: number
  order: number
}

export interface RunnerHookRunner {
  hasHooks(name: RunnerHookName): boolean
  getHookCount(name?: RunnerHookName): number
  getMetrics(): RunnerHookMetricsSnapshot
  runModifyingHook<Name extends RunnerModifyingHookName>(
    name: Name,
    event: RunnerHookEventMap[Name],
  ): Promise<RunnerHookResultMap[Name] | undefined>
  runObserverHook<Name extends RunnerObserverHookName>(
    name: Name,
    event: RunnerHookEventMap[Name],
  ): Promise<void>
  runSyncHook<Name extends RunnerSyncHookName>(
    name: Name,
    event: RunnerHookEventMap[Name],
  ): RunnerHookResultMap[Name] | undefined
}

export type RunnerHookLifecycleEventType =
  | "hook.registered"
  | "hook.started"
  | "hook.completed"
  | "hook.failed"
  | "hook.blocked"
  | "hook.sync_warning"

export interface RunnerHookLifecycleEvent {
  type: RunnerHookLifecycleEventType
  hookName: RunnerHookName
  mode: RunnerHookMode
  serviceId?: string
  priority?: number
  durationMs?: number
  message?: string
  tenantKey: string
  runId?: string
  processorSessionId?: string
  timestamp: string
}

interface RunnerHookMetricCounts {
  registered: number
  started: number
  completed: number
  failed: number
  blocked: number
  syncWarnings: number
  durationMs: number
}

export interface RunnerHookMetricsSnapshot {
  totals: RunnerHookMetricCounts
  byHook: Record<RunnerHookName, RunnerHookMetricCounts>
}

export interface CreateRunnerHookRunnerInput {
  services: LoadedService[]
  context: ServiceExecutionContext
  getContext?: (serviceId: string) => ServiceExecutionContext
  onLifecycleEvent?: (event: RunnerHookLifecycleEvent) => void
}

interface RunnerHookRunnerFactoryApi {
  readonly create: (input: CreateRunnerHookRunnerInput) => RunnerHookRunner
}

export class RunnerHookRunnerFactoryService extends EffectContext.Service<
  RunnerHookRunnerFactoryService,
  RunnerHookRunnerFactoryApi
>()("@outer/invocation-runtime/RunnerHookRunnerFactoryService") {
  static readonly layer = Layer.effect(
    this,
    Effect.sync(() =>
      RunnerHookRunnerFactoryService.of({
        create: (input) => createRunnerHookRunner(input),
      }),
    ),
  )
}

function createEmptyMetricCounts(): RunnerHookMetricCounts {
  return {
    registered: 0,
    started: 0,
    completed: 0,
    failed: 0,
    blocked: 0,
    syncWarnings: 0,
    durationMs: 0,
  }
}

export function createRunnerHookRunner(
  input: CreateRunnerHookRunnerInput,
): RunnerHookRunner {
  const hooksByName = new Map<RunnerHookName, RegisteredRunnerHook[]>()
  const metricsByHook = new Map<RunnerHookName, RunnerHookMetricCounts>()
  for (const hookName of RUNNER_HOOK_NAMES) {
    hooksByName.set(hookName, [])
    metricsByHook.set(hookName, createEmptyMetricCounts())
  }

  let registrationOrder = 0

  function getServiceContext(serviceId: string): ServiceExecutionContext {
    return input.getContext?.(serviceId) || input.context
  }

  function getMetricRef(hookName: RunnerHookName): RunnerHookMetricCounts {
    const metrics = metricsByHook.get(hookName)
    if (!metrics) {
      throw new Error(`Hook metrics missing for ${hookName}`)
    }
    return metrics
  }

  function emitLifecycleEvent(
    event: Omit<
      RunnerHookLifecycleEvent,
      "tenantKey" | "runId" | "processorSessionId" | "timestamp"
    >,
  ): void {
    if (!input.onLifecycleEvent) return

    input.onLifecycleEvent({
      ...event,
      tenantKey: input.context.tenant.tenantKey,
      runId: input.context.tenant.runId,
      processorSessionId: input.context.tenant.processorSessionId,
      timestamp: new Date().toISOString(),
    })
  }

  function recordHookRegistration<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
  ): void {
    const metrics = getMetricRef(hook.hookName)
    metrics.registered += 1
    emitLifecycleEvent({
      type: "hook.registered",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
    })
  }

  function recordHookStarted<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
  ): number {
    const metrics = getMetricRef(hook.hookName)
    metrics.started += 1
    emitLifecycleEvent({
      type: "hook.started",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
    })
    return Date.now()
  }

  function recordHookCompleted<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    startedAt: number,
  ): void {
    const metrics = getMetricRef(hook.hookName)
    const durationMs = Math.max(0, Date.now() - startedAt)
    metrics.completed += 1
    metrics.durationMs += durationMs
    emitLifecycleEvent({
      type: "hook.completed",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
      durationMs,
    })
  }

  function recordHookFailed<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    startedAt: number,
    message: string,
  ): void {
    const metrics = getMetricRef(hook.hookName)
    const durationMs = Math.max(0, Date.now() - startedAt)
    metrics.failed += 1
    metrics.durationMs += durationMs
    emitLifecycleEvent({
      type: "hook.failed",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
      durationMs,
      message,
    })
  }

  function recordHookBlocked<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    message?: string,
  ): void {
    const metrics = getMetricRef(hook.hookName)
    metrics.blocked += 1
    emitLifecycleEvent({
      type: "hook.blocked",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
      message,
    })
  }

  function recordHookSyncWarning<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    message: string,
  ): void {
    const metrics = getMetricRef(hook.hookName)
    metrics.syncWarnings += 1
    emitLifecycleEvent({
      type: "hook.sync_warning",
      hookName: hook.hookName,
      mode: getRunnerHookMode(hook.hookName),
      serviceId: hook.serviceId,
      priority: hook.priority,
      message,
    })
  }

  for (const service of input.services) {
    if (!service.registerHooks) continue

    let registrations: RunnerHookRegistrationMap[] | undefined
    try {
      const value = service.registerHooks(getServiceContext(service.id))
      if (isPromiseLike(value)) {
        throw new Error("registerHooks() must return synchronously")
      }
      registrations = value
    } catch (error) {
      throw new Error(
        `Service ${service.id} failed to register hooks: ${toErrorMessage(error)}`,
        { cause: error },
      )
    }

    if (!registrations) continue
    if (!Array.isArray(registrations)) {
      throw new Error(
        `Service ${service.id} registerHooks() must return an array`,
      )
    }

    for (let index = 0; index < registrations.length; index += 1) {
      const registration = registrations[index]
      const registrationRecord = readRecord(registration)
      if (!registrationRecord) {
        throw new Error(
          `Service ${service.id} hook registration #${index + 1} must be an object`,
        )
      }

      const hookNameValue = registrationRecord.name
      if (
        !Predicate.isString(hookNameValue) ||
        !isRunnerHookName(hookNameValue)
      ) {
        throw new Error(
          `Service ${service.id} registered unknown hook name: ${String(hookNameValue)}`,
        )
      }

      const handlerValue = registrationRecord.handler
      if (!Predicate.isFunction(handlerValue)) {
        throw new Error(
          `Service ${service.id} hook ${hookNameValue} is missing a handler function`,
        )
      }

      const priority = normalizePriority(registrationRecord.priority)

      const existingHooks = hooksByName.get(hookNameValue)
      if (!existingHooks) {
        throw new Error(`Hook registry is missing hook ${hookNameValue}`)
      }

      const registeredHook: RegisteredRunnerHook = {
        serviceId: service.id,
        hookName: hookNameValue,
        // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: isRunnerHookName and Predicate.isFunction validate the registration discriminant and callable handler before this correlation is restored.
        handler: handlerValue as RunnerHookHandler<typeof hookNameValue>,
        priority,
        order: registrationOrder,
      }
      existingHooks.push(registeredHook)
      recordHookRegistration(registeredHook)
      registrationOrder += 1
    }
  }

  for (const hooks of hooksByName.values()) {
    hooks.sort((left, right) => {
      if (right.priority !== left.priority) {
        return right.priority - left.priority
      }
      return left.order - right.order
    })
  }

  function createHookContext<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
  ): RunnerHookHandlerContext {
    return {
      ...getServiceContext(hook.serviceId),
      serviceId: hook.serviceId,
      hookName: hook.hookName,
    }
  }

  function getHooksForName<Name extends RunnerHookName>(
    hookName: Name,
  ): RegisteredRunnerHook<Name>[] {
    /* oxlint-disable outer-anti-slop/no-chained-type-assertions, typescript-eslint/no-unsafe-type-assertion -- SAFETY: hooksByName is initialized for every RunnerHookName and values are inserted only with their matching hookName discriminant. */
    return (hooksByName.get(hookName) ||
      []) as unknown as RegisteredRunnerHook<Name>[]
    /* oxlint-enable outer-anti-slop/no-chained-type-assertions, typescript-eslint/no-unsafe-type-assertion */
  }

  function logHookFailure<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    error: Parameters<typeof toErrorMessage>[0],
  ): void {
    getServiceContext(hook.serviceId).log(
      `[service-hooks] ${hook.hookName} handler from ${hook.serviceId} failed: ${toErrorMessage(error)}`,
    )
  }

  function logHookWarning<Name extends RunnerHookName>(
    hook: RegisteredRunnerHook<Name>,
    message: string,
  ): void {
    getServiceContext(hook.serviceId).log(
      `[service-hooks] ${hook.hookName} handler from ${hook.serviceId}: ${message}`,
    )
  }

  async function runToolExecuteBeforeHook(
    event: RunnerHookEventMap["tool.execute.before"],
  ): Promise<RunnerHookResultMap["tool.execute.before"] | undefined> {
    const hooks = getHooksForName("tool.execute.before")
    if (hooks.length === 0) return undefined

    let params = { ...event.params }
    let paramsChanged = false
    let blocked = false
    let blockReason: string | undefined

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["tool.execute.before"] = {
        ...event,
        params: { ...params },
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(
          decodeToolExecuteBeforeHookResult(rawResult),
        )
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        const resultParams = result.params
        if (resultParams) {
          params = {
            ...params,
            ...resultParams,
          }
          paramsChanged = true
        }

        if (result.block === true) {
          blocked = true
          if (!blockReason) {
            blockReason = normalizeBlockReason(result.blockReason)
          }
          recordHookBlocked(hook, blockReason)
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!paramsChanged && !blocked) return undefined

    const blockResult = blocked
      ? blockReason
        ? { block: true as const, blockReason }
        : { block: true as const }
      : {}
    return paramsChanged ? { ...blockResult, params } : blockResult
  }

  async function runServiceExecuteBeforeHook(
    event: RunnerHookEventMap["service.execute.before"],
  ): Promise<RunnerHookResultMap["service.execute.before"] | undefined> {
    const hooks = getHooksForName("service.execute.before")
    if (hooks.length === 0) return undefined

    let serviceInput = { ...event.input }
    let inputChanged = false
    let blocked = false
    let blockReason: string | undefined

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["service.execute.before"] = {
        ...event,
        input: { ...serviceInput },
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(
          decodeServiceExecuteBeforeHookResult(rawResult),
        )
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        const resultInput = result.input
        if (resultInput) {
          serviceInput = {
            ...serviceInput,
            ...resultInput,
          }
          inputChanged = true
        }

        if (result.block === true) {
          blocked = true
          if (!blockReason) {
            blockReason = normalizeBlockReason(result.blockReason)
          }
          recordHookBlocked(hook, blockReason)
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!inputChanged && !blocked) return undefined

    const blockResult = blocked
      ? blockReason
        ? { block: true as const, blockReason }
        : { block: true as const }
      : {}
    return inputChanged ? { ...blockResult, input: serviceInput } : blockResult
  }

  async function runRunFinalizeBeforeHook(
    event: RunnerHookEventMap["run.finalize.before"],
  ): Promise<RunnerHookResultMap["run.finalize.before"] | undefined> {
    const hooks = getHooksForName("run.finalize.before")
    if (hooks.length === 0) return undefined

    let output = { ...event.output }
    let outputChanged = false

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["run.finalize.before"] = {
        output: { ...output },
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = toFinalizeHookResult(rawResult)
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        const patch = result.output
        if (!patch) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        output = {
          ...output,
          ...patch,
        }
        outputChanged = true
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!outputChanged) return undefined
    return { output }
  }

  async function runPermissionRequestBeforeHook(
    event: RunnerHookEventMap["permission.request.before"],
  ): Promise<RunnerHookResultMap["permission.request.before"] | undefined> {
    const hooks = getHooksForName("permission.request.before")
    if (hooks.length === 0) return undefined

    let decision: "allow" | "deny" | undefined
    let message: string | undefined

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["permission.request.before"] = {
        ...event,
        patterns: [...event.patterns],
        metadata: { ...event.metadata },
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(
          decodePermissionRequestBeforeHookResult(rawResult),
        )
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        const nextDecision = result.decision
        const nextMessage = normalizeBlockReason(result.message)
        if (nextDecision === "deny") {
          decision = "deny"
          message = nextMessage
          recordHookBlocked(hook, message)
        } else if (nextDecision === "allow" && decision !== "deny") {
          decision = "allow"
          message = nextMessage
        }

        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!decision) return undefined
    return message ? { decision, message } : { decision }
  }

  async function runRunStopBeforeHook(
    event: RunnerHookEventMap["run.stop.before"],
  ): Promise<RunnerHookResultMap["run.stop.before"] | undefined> {
    const hooks = getHooksForName("run.stop.before")
    if (hooks.length === 0) return undefined

    let blocked = false
    let blockReason: string | undefined
    const additionalContexts: string[] = []

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["run.stop.before"] = { ...event }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(decodeAdditionalContextResult(rawResult))
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        appendResultAdditionalContexts(additionalContexts, result)
        if (result.block === true) {
          blocked = true
          if (!blockReason) {
            blockReason = normalizeBlockReason(result.blockReason)
          }
          recordHookBlocked(hook, blockReason)
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!blocked && additionalContexts.length === 0) return undefined
    const blockResult = blocked
      ? blockReason
        ? { block: true as const, blockReason }
        : { block: true as const }
      : {}
    return additionalContexts.length > 0
      ? { ...blockResult, additionalContexts }
      : blockResult
  }

  async function runSessionStartBeforeHook(
    event: RunnerHookEventMap["session.start.before"],
  ): Promise<RunnerHookResultMap["session.start.before"] | undefined> {
    const hooks = getHooksForName("session.start.before")
    if (hooks.length === 0) return undefined

    let blocked = false
    let blockReason: string | undefined
    const additionalContexts: string[] = []

    for (const hook of hooks) {
      const hookEvent: RunnerSessionStartBeforeHookEvent = {
        ...event,
        model: { ...event.model },
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(decodeAdditionalContextResult(rawResult))
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        appendResultAdditionalContexts(additionalContexts, result)
        if (result.block === true) {
          blocked = true
          if (!blockReason) {
            blockReason = normalizeBlockReason(result.blockReason)
          }
          recordHookBlocked(hook, blockReason)
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!blocked && additionalContexts.length === 0) return undefined
    const blockResult = blocked
      ? blockReason
        ? { block: true as const, blockReason }
        : { block: true as const }
      : {}
    return additionalContexts.length > 0
      ? { ...blockResult, additionalContexts }
      : blockResult
  }

  async function runPromptSubmitBeforeHook(
    event: RunnerHookEventMap["prompt.submit.before"],
  ): Promise<RunnerHookResultMap["prompt.submit.before"] | undefined> {
    const hooks = getHooksForName("prompt.submit.before")
    if (hooks.length === 0) return undefined

    let prompt = event.prompt
    let promptChanged = false
    let blocked = false
    let blockReason: string | undefined
    const additionalContexts: string[] = []

    for (const hook of hooks) {
      const baseHookEvent = {
        ...event,
        prompt,
        model: { ...event.model },
      }
      const promptPartsHookEvent = event.promptParts
        ? { ...baseHookEvent, promptParts: [...event.promptParts] }
        : baseHookEvent
      const hookEvent: RunnerPromptSubmitBeforeHookEvent =
        event.transcriptPromptParts
          ? {
              ...promptPartsHookEvent,
              transcriptPromptParts: [...event.transcriptPromptParts],
            }
          : promptPartsHookEvent

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = await hook.handler(hookEvent, createHookContext(hook))
        const result = decodeOptional(
          decodePromptSubmitBeforeHookResult(rawResult),
        )
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        if (hasPromptSubmitPatch(result)) {
          prompt = result.prompt!
          promptChanged = true
        }
        appendResultAdditionalContexts(additionalContexts, result)
        if (result.block === true) {
          blocked = true
          if (!blockReason) {
            blockReason = normalizeBlockReason(result.blockReason)
          }
          recordHookBlocked(hook, blockReason)
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (additionalContexts.length > 0) {
      prompt = appendAdditionalContextsToPrompt(prompt, additionalContexts)
      promptChanged = true
    }

    if (!promptChanged && !blocked && additionalContexts.length === 0) {
      return undefined
    }

    const promptResult = promptChanged ? { prompt } : {}
    const blockResult = blocked
      ? blockReason
        ? { ...promptResult, block: true as const, blockReason }
        : { ...promptResult, block: true as const }
      : promptResult
    return additionalContexts.length > 0
      ? { ...blockResult, additionalContexts }
      : blockResult
  }

  async function runToolExecuteAfterHook(
    event: RunnerHookEventMap["tool.execute.after"],
  ): Promise<void> {
    const hooks = getHooksForName("tool.execute.after")
    if (hooks.length === 0) return

    await Promise.all(
      hooks.map(async (hook) => {
        const hookEvent: RunnerHookEventMap["tool.execute.after"] = {
          ...event,
          params: { ...event.params },
        }

        const startedAt = recordHookStarted(hook)
        try {
          await hook.handler(hookEvent, createHookContext(hook))
          recordHookCompleted(hook, startedAt)
        } catch (error) {
          recordHookFailed(hook, startedAt, toErrorMessage(error))
          logHookFailure(hook, error)
        }
      }),
    )
  }

  async function runServiceExecuteAfterHook(
    event: RunnerHookEventMap["service.execute.after"],
  ): Promise<void> {
    const hooks = getHooksForName("service.execute.after")
    if (hooks.length === 0) return

    await Promise.all(
      hooks.map(async (hook) => {
        const baseHookEvent = { ...event, input: { ...event.input } }
        const hookEvent: RunnerHookEventMap["service.execute.after"] =
          event.output
            ? { ...baseHookEvent, output: { ...event.output } }
            : baseHookEvent

        const startedAt = recordHookStarted(hook)
        try {
          await hook.handler(hookEvent, createHookContext(hook))
          recordHookCompleted(hook, startedAt)
        } catch (error) {
          recordHookFailed(hook, startedAt, toErrorMessage(error))
          logHookFailure(hook, error)
        }
      }),
    )
  }

  function runMessageWriteBeforeHook(
    event: RunnerHookEventMap["message.write.before"],
  ): RunnerHookResultMap["message.write.before"] | undefined {
    const hooks = getHooksForName("message.write.before")
    if (hooks.length === 0) return undefined

    let message = cloneMessageRecord(event.message)
    let messageChanged = false

    for (const hook of hooks) {
      const hookEvent: RunnerHookEventMap["message.write.before"] = {
        message: cloneMessageRecord(message),
      }

      const startedAt = recordHookStarted(hook)
      try {
        const rawResult = hook.handler(hookEvent, createHookContext(hook))
        if (isPromiseLike(rawResult)) {
          const warningMessage =
            "returned a Promise; this hook is synchronous and the result was ignored"
          recordHookSyncWarning(hook, warningMessage)
          void Promise.resolve(rawResult).catch((error) => {
            logHookFailure(hook, error)
          })
          recordHookCompleted(hook, startedAt)
          logHookWarning(hook, warningMessage)
          continue
        }

        const result = decodeOptional(
          decodeMessageWriteBeforeHookResult(rawResult),
        )
        if (!result) {
          recordHookCompleted(hook, startedAt)
          continue
        }

        if (result.block === true) {
          const blockReason = normalizeBlockReason(result.blockReason)
          recordHookBlocked(hook, blockReason)
          recordHookCompleted(hook, startedAt)
          return blockReason ? { block: true, blockReason } : { block: true }
        }

        const nextMessage = result.message
        if (nextMessage) {
          message = nextMessage
          messageChanged = true
        }
        recordHookCompleted(hook, startedAt)
      } catch (error) {
        recordHookFailed(hook, startedAt, toErrorMessage(error))
        logHookFailure(hook, error)
      }
    }

    if (!messageChanged) return undefined
    return { message }
  }

  function cloneMetricCounts(
    counts: RunnerHookMetricCounts,
  ): RunnerHookMetricCounts {
    return {
      registered: counts.registered,
      started: counts.started,
      completed: counts.completed,
      failed: counts.failed,
      blocked: counts.blocked,
      syncWarnings: counts.syncWarnings,
      durationMs: counts.durationMs,
    }
  }

  function buildMetricsSnapshot(): RunnerHookMetricsSnapshot {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the following loop populates one metric entry for every closed RUNNER_HOOK_NAMES member before the snapshot is returned.
    const byHook = {} as Record<RunnerHookName, RunnerHookMetricCounts>
    const totals = createEmptyMetricCounts()

    for (const hookName of RUNNER_HOOK_NAMES) {
      const counts = cloneMetricCounts(getMetricRef(hookName))
      byHook[hookName] = counts
      totals.registered += counts.registered
      totals.started += counts.started
      totals.completed += counts.completed
      totals.failed += counts.failed
      totals.blocked += counts.blocked
      totals.syncWarnings += counts.syncWarnings
      totals.durationMs += counts.durationMs
    }

    return {
      totals,
      byHook,
    }
  }

  return {
    hasHooks(name) {
      return getHooksForName(name).length > 0
    },
    getHookCount(name) {
      if (name) return getHooksForName(name).length
      let total = 0
      for (const hooks of hooksByName.values()) {
        total += hooks.length
      }
      return total
    },
    getMetrics() {
      return buildMetricsSnapshot()
    },
    /* oxlint-disable typescript-eslint/no-unsafe-type-assertion -- SAFETY: each closed switch discriminant restores the generic hook event/result correlation that TypeScript cannot retain through indexed access. */
    async runModifyingHook<Name extends RunnerModifyingHookName>(
      name: Name,
      event: RunnerHookEventMap[Name],
    ): Promise<RunnerHookResultMap[Name] | undefined> {
      switch (name) {
        case "tool.execute.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with tool.execute.before.
          return (await runToolExecuteBeforeHook(
            event as RunnerHookEventMap["tool.execute.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "service.execute.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with service.execute.before.
          return (await runServiceExecuteBeforeHook(
            event as RunnerHookEventMap["service.execute.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "permission.request.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with permission.request.before.
          return (await runPermissionRequestBeforeHook(
            event as RunnerHookEventMap["permission.request.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "run.finalize.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with run.finalize.before.
          return (await runRunFinalizeBeforeHook(
            event as RunnerHookEventMap["run.finalize.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "run.stop.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with run.stop.before.
          return (await runRunStopBeforeHook(
            event as RunnerHookEventMap["run.stop.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "session.start.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with session.start.before.
          return (await runSessionStartBeforeHook(
            event as RunnerHookEventMap["session.start.before"],
          )) as RunnerHookResultMap[Name] | undefined
        case "prompt.submit.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with prompt.submit.before.
          return (await runPromptSubmitBeforeHook(
            event as RunnerHookEventMap["prompt.submit.before"],
          )) as RunnerHookResultMap[Name] | undefined
        default:
          return undefined
      }
    },
    /* oxlint-enable typescript-eslint/no-unsafe-type-assertion */
    /* oxlint-disable typescript-eslint/no-unsafe-type-assertion -- SAFETY: each closed switch discriminant restores the generic observer event correlation that TypeScript cannot retain through indexed access. */
    async runObserverHook<Name extends RunnerObserverHookName>(
      name: Name,
      event: RunnerHookEventMap[Name],
    ): Promise<void> {
      switch (name) {
        case "tool.execute.after": {
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name and event with tool.execute.after.
          await runToolExecuteAfterHook(
            event as RunnerHookEventMap["tool.execute.after"],
          )
          return
        }
        case "service.execute.after": {
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name and event with service.execute.after.
          await runServiceExecuteAfterHook(
            event as RunnerHookEventMap["service.execute.after"],
          )
          return
        }
        default:
          return
      }
    },
    /* oxlint-enable typescript-eslint/no-unsafe-type-assertion */
    /* oxlint-disable typescript-eslint/no-unsafe-type-assertion -- SAFETY: the closed message.write.before branch restores the generic synchronous hook event/result correlation. */
    runSyncHook<Name extends RunnerSyncHookName>(
      name: Name,
      event: RunnerHookEventMap[Name],
    ): RunnerHookResultMap[Name] | undefined {
      switch (name) {
        case "message.write.before":
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: the switch discriminant correlates Name, event, and result with message.write.before.
          return runMessageWriteBeforeHook(
            event as RunnerHookEventMap["message.write.before"],
          ) as RunnerHookResultMap[Name] | undefined
        default:
          return undefined
      }
    },
    /* oxlint-enable typescript-eslint/no-unsafe-type-assertion */
  }
}
