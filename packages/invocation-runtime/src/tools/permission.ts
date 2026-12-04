import type {
  ProcessorToolAccessHint,
  ProcessorToolDefinition,
  ProcessorToolInvocationContext,
  ProcessorToolPermissionRequest,
  ProcessorToolPreflightContext,
  ProcessorToolPreflightResult,
} from "@outer/processor"
import { synthesizePreflightFromAccessHints } from "@outer/processor"
import { RunnerPermissionAuthorizeResultSchema } from "@outer/services/sandbox/runner"
import { resolveCoreToolPreflight } from "@outer/tools/core-preflight"

import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"

import type { AttemptToolDefinition } from "../host/invocation-session.js"

import type { RuntimeToolContext, ToolResult } from "./shared.js"
import { toolText } from "./shared.js"

const PermissionRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type PermissionRecordValue = Schema.Schema.Type<typeof PermissionRecordSchema>
type PermissionRecord = {
  -readonly [Key in keyof PermissionRecordValue]: PermissionRecordValue[Key]
}
type BoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

type RunnerWrappedTool = AttemptToolDefinition | ProcessorToolDefinition

function pluginToolRuntimeContext(
  context: RuntimeToolContext,
): PermissionRecord {
  const runtimeContext: PermissionRecord = {
    chatJid: context.chatJid,
    spaceSlug: context.spaceSlug,
  }
  if (context.hostBridge !== undefined)
    runtimeContext.hostBridge = context.hostBridge
  if (context.runId !== undefined) runtimeContext.runId = context.runId
  if (context.taskId !== undefined) runtimeContext.taskId = context.taskId
  if (context.attemptId !== undefined) {
    runtimeContext.attemptId = context.attemptId
  }
  if (context.attemptId !== undefined) {
    runtimeContext.attemptId = context.attemptId
  }
  if (context.threadId !== undefined) runtimeContext.threadId = context.threadId
  if (context.processorSessionId !== undefined) {
    runtimeContext.processorSessionId = context.processorSessionId
  }
  if (context.workspacePrimaryDir !== undefined) {
    runtimeContext.workspacePrimaryDir = context.workspacePrimaryDir
  }
  if (context.mountedPaths !== undefined) {
    runtimeContext.mountedPaths = context.mountedPaths
  }
  if (context.hostHomeDirectory !== undefined) {
    runtimeContext.hostHomeDirectory = context.hostHomeDirectory
  }
  if (context.sandboxHomeDirectory !== undefined) {
    runtimeContext.sandboxHomeDirectory = context.sandboxHomeDirectory
  }
  if (context.place !== undefined) {
    runtimeContext.place = context.place
  }
  return runtimeContext
}

function processorToolInvocationContext(input: {
  readonly context: RuntimeToolContext
  readonly executionContext: Pick<
    ProcessorToolInvocationContext,
    "abort" | "toolCallId"
  >
}): ProcessorToolInvocationContext {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: The runtime context projection supplies every optional Processor invocation member while executionContext supplies the two required call-scoped members.
  return {
    ...input.executionContext,
    ...pluginToolRuntimeContext(input.context),
  } as ProcessorToolInvocationContext
}

type ToolWithMetadata = AttemptToolDefinition & {
  outerAccessHints?: ProcessorToolAccessHint[]
  outerEffects?: ProcessorToolDefinition["effects"]
  outerPreflight?: ProcessorToolDefinition["preflight"]
}

interface PreparedToolExecution {
  normalizedParams: PermissionRecord
  permissionRequests: ProcessorToolPermissionRequest[]
}

type DeniedToolExecution = Extract<
  ProcessorToolPreflightResult,
  { action: "deny" }
>

function isDeniedToolExecution(
  value: PreparedToolExecution | DeniedToolExecution,
): value is DeniedToolExecution {
  return "action" in value && value.action === "deny"
}

function isOuterToolDefinition(
  tool: RunnerWrappedTool | undefined,
): tool is ProcessorToolDefinition {
  if (
    !tool ||
    !Predicate.isObject(tool) ||
    !Predicate.hasProperty(tool, "kind") ||
    tool.kind !== "outer_processor_tool" ||
    !Predicate.hasProperty(tool, "execute")
  ) {
    return false
  }
  // oxlint-disable-next-line typescript-eslint/unbound-method -- Tool definitions expose context-free execute callbacks; this guard only inspects callability and does not invoke the captured value.
  const execute = tool.execute
  return Predicate.isFunction(execute)
}

export interface RunnerPermissionApi {
  readonly wrapTool: <T extends RunnerWrappedTool>(
    tool: T,
    context: RuntimeToolContext,
  ) => T
  readonly wrapTools: <T extends RunnerWrappedTool>(
    tools: T[],
    context: RuntimeToolContext,
  ) => T[]
}

export class RunnerPermissionService extends EffectContext.Service<
  RunnerPermissionService,
  RunnerPermissionApi
>()("@outer/invocation-runtime/RunnerPermissionService") {
  static readonly layer = Layer.effect(
    this,
    Effect.sync(() =>
      RunnerPermissionService.of({
        wrapTool: <T extends RunnerWrappedTool>(
          tool: T,
          context: RuntimeToolContext,
        ) => wrapToolWithPermissions(tool, context),
        wrapTools: <T extends RunnerWrappedTool>(
          tools: T[],
          context: RuntimeToolContext,
        ) => wrapToolsWithPermissions(tools, context),
      }),
    ),
  )
}

export class PermissionRemountRequiredError extends Error {
  readonly toolName: string

  constructor(toolName: string) {
    super(`External access for ${toolName} was granted and requires a remount.`)
    this.name = "PermissionRemountRequiredError"
    this.toolName = toolName
  }
}

function getToolAccessHints(
  tool: RunnerWrappedTool | undefined,
): ProcessorToolAccessHint[] {
  if (!tool) return []
  if (isOuterToolDefinition(tool)) {
    return Array.isArray(tool.accessHints) ? tool.accessHints : []
  }
  if (!("outerAccessHints" in tool)) return []
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: The property check above establishes the invocation-tool compatibility extension before it is read.
  const hints = (tool as ToolWithMetadata).outerAccessHints
  return Array.isArray(hints) ? hints : []
}

function getToolPreflight(
  tool: RunnerWrappedTool | undefined,
): ProcessorToolDefinition["preflight"] | undefined {
  if (!tool) return undefined

  const fallbackPreflight = resolveCoreToolPreflight(
    tool.name,
    getToolAccessHints(tool),
  )

  if (isOuterToolDefinition(tool)) {
    // oxlint-disable-next-line typescript-eslint/unbound-method -- Processor preflight definitions are context-free callbacks; the wrapper immediately invokes the captured function without a receiver.
    const preflight = tool.preflight
    return preflight
      ? (args, context) => preflight(args, context)
      : fallbackPreflight
  }
  if (!("outerPreflight" in tool)) return fallbackPreflight
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: The property check above establishes the invocation-tool compatibility extension before it is read.
  return (tool as ToolWithMetadata).outerPreflight || fallbackPreflight
}

function createPreflightContext(
  context: RuntimeToolContext,
): ProcessorToolPreflightContext {
  return {
    runId: context.runId,
    threadId: context.threadId,
    processorSessionId: context.processorSessionId,
    spaceSlug: context.spaceSlug,
    chatJid: context.chatJid,
    mountedPaths: context.mountedPaths,
    hostHomeDirectory: context.hostHomeDirectory,
    sandboxHomeDirectory: context.sandboxHomeDirectory,
  }
}

async function prepareToolExecution(input: {
  toolName: string
  params: BoundaryValue
  context: RuntimeToolContext
  tool?: RunnerWrappedTool
}): Promise<PreparedToolExecution | DeniedToolExecution> {
  const params = Schema.decodeUnknownOption(PermissionRecordSchema)(
    input.params,
  ).pipe(Option.getOrElse(() => ({})))
  const preflight = getToolPreflight(input.tool)
  if (preflight) {
    const result = await preflight(
      params,
      createPreflightContext(input.context),
    )
    if (result.action === "deny") {
      return result
    }
    return {
      normalizedParams: Schema.decodeUnknownSync(PermissionRecordSchema)(
        result.args || {},
      ),
      permissionRequests: result.permissionRequests || [],
    }
  }

  const accessHints = getToolAccessHints(input.tool)
  if (accessHints.length > 0) {
    const result = synthesizePreflightFromAccessHints({
      toolName: input.toolName,
      args: params,
      accessHints,
      context: createPreflightContext(input.context),
    })
    if (result.action === "deny") {
      return result
    }
    return {
      normalizedParams: Schema.decodeUnknownSync(PermissionRecordSchema)(
        result.args || {},
      ),
      permissionRequests: result.permissionRequests || [],
    }
  }

  return {
    normalizedParams: params,
    permissionRequests: [],
  }
}

function permissionDeniedResult(input: {
  toolName: string
  message?: string
}): ToolResult {
  return toolText(
    input.message || `Permission denied for tool ${input.toolName}.`,
    true,
  )
}

function requestToolPermission(input: {
  context: RuntimeToolContext
  toolName: string
  permission: string
  patterns: string[]
  metadata?: PermissionRecord
  scope?: string
}) {
  return Effect.gen(function* () {
    const host = input.context.hostBridge
    if (host?.authorizePermission === undefined)
      return {
        allowed: false,
        message: "Place permission authorization is unavailable.",
      }
    const authorize = host.authorizePermission
    return yield* Effect.tryPromise(() =>
      authorize({
        sourceSpace: input.context.spaceSlug,
        toolName: input.toolName,
        permission: input.permission,
        patterns: input.patterns,
        scope: input.scope,
        metadata: {
          ...input.metadata,
          taskId: input.context.taskId,
          attemptId: input.context.attemptId,
        },
      }),
    ).pipe(
      Effect.flatMap(
        Schema.decodeUnknownEffect(RunnerPermissionAuthorizeResultSchema),
      ),
    )
  }).pipe(
    Effect.catch(() =>
      Effect.succeed({
        allowed: false,
        message: "Place permission authorization failed.",
      }),
    ),
    Effect.runPromise,
  )
}

function authorizePreflightPermissionRequests(input: {
  context: RuntimeToolContext
  toolName: string
  params: BoundaryValue
  permissionRequests: ProcessorToolPermissionRequest[]
}): Promise<ToolResult | undefined> {
  return Effect.gen(function* () {
    for (const request of input.permissionRequests) {
      const patterns = request.patterns
        .map((pattern) => pattern.trim())
        .filter(Boolean)
      if (patterns.length === 0) continue
      const result = yield* Effect.promise(() =>
        requestToolPermission({
          context: input.context,
          toolName: input.toolName,
          permission: request.permission,
          patterns,
          metadata: request.metadata,
          scope: request.scope,
        }),
      )
      if (!result.allowed)
        return permissionDeniedResult({
          toolName: input.toolName,
          message: result.message,
        })
      if ("restartRequired" in result && result.restartRequired)
        return yield* Effect.fail(
          new PermissionRemountRequiredError(input.toolName),
        )
    }
    return undefined
  }).pipe(Effect.runPromise)
}

async function executePiToolWithPermissions(input: {
  tool: AttemptToolDefinition
  args: BoundaryValue[]
  context: RuntimeToolContext
}): Promise<ToolResult> {
  const { tool, args, context } = input
  const originalExecute = tool.execute
  if (!originalExecute) {
    return permissionDeniedResult({
      toolName: tool.name,
      message: `Tool ${tool.name} is not executable.`,
    })
  }

  const prepared = await prepareToolExecution({
    toolName: tool.name,
    params: args[1],
    context,
    tool,
  })
  if (isDeniedToolExecution(prepared)) {
    return permissionDeniedResult({
      toolName: tool.name,
      message: prepared.message,
    })
  }

  const authorizationResult = await authorizePreflightPermissionRequests({
    context,
    toolName: tool.name,
    params: prepared.normalizedParams,
    permissionRequests: prepared.permissionRequests,
  })
  if (authorizationResult) {
    return authorizationResult
  }

  const executeArgs = [...args]
  executeArgs[1] = prepared.normalizedParams
  const runtimeContext = pluginToolRuntimeContext(context)
  if (context.place && Predicate.isObject(executeArgs[3])) {
    executeArgs[3] = {
      ...executeArgs[3],
      ...runtimeContext,
    }
  } else if (context.place) {
    executeArgs[3] = runtimeContext
  }
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: AttemptToolDefinition owns this variadic execute signature; the wrapper preserves the original arguments while replacing only its decoded parameter record.
  return (await (
    originalExecute as (...input: BoundaryValue[]) => BoundaryValue
  )(...executeArgs)) as ToolResult
}

async function executeOuterToolWithPermissions(input: {
  tool: ProcessorToolDefinition
  params: BoundaryValue
  executionContext: {
    abort: AbortSignal
    toolCallId: string
  }
  context: RuntimeToolContext
}): Promise<BoundaryValue> {
  const { tool, params, executionContext, context } = input
  const prepared = await prepareToolExecution({
    toolName: tool.name,
    params,
    context,
    tool,
  })
  if (isDeniedToolExecution(prepared)) {
    return permissionDeniedResult({
      toolName: tool.name,
      message: prepared.message,
    })
  }

  const authorizationResult = await authorizePreflightPermissionRequests({
    context,
    toolName: tool.name,
    params: prepared.normalizedParams,
    permissionRequests: prepared.permissionRequests,
  })
  if (authorizationResult) {
    return authorizationResult
  }

  return tool.execute(
    prepared.normalizedParams,
    processorToolInvocationContext({ context, executionContext }),
  )
}

export function wrapToolWithPermissions<T extends RunnerWrappedTool>(
  tool: T,
  context: RuntimeToolContext,
): T {
  if (isOuterToolDefinition(tool)) {
    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: The Outer discriminant above establishes this branch; the wrapper preserves every definition field and its schema-derived execute contract.
    return {
      ...tool,
      execute: async (
        params: PermissionRecord,
        executionContext: {
          abort: AbortSignal
          toolCallId: string
        },
      ) =>
        executeOuterToolWithPermissions({
          tool,
          params,
          executionContext,
          context,
        }),
    } as T
  }

  if (!tool.execute) return tool

  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: This branch contains an AttemptToolDefinition and preserves its complete surface while delegating its existing variadic execution contract.
  return {
    ...tool,
    execute: async (...args: BoundaryValue[]) =>
      executePiToolWithPermissions({
        tool,
        args,
        context,
      }),
  } as T
}

export function wrapToolsWithPermissions<T extends RunnerWrappedTool>(
  tools: T[],
  context: RuntimeToolContext,
): T[] {
  return tools.map((tool) => wrapToolWithPermissions(tool, context))
}
