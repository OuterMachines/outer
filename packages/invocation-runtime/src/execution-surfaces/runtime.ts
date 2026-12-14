import { CODE_MODE_PROGRAM_TOOL } from "@outer/gate/contracts/task-tools"
import { pathToFileURL } from "node:url"
import type {
  ToolProgramLifecycleObserverApi,
  ToolProgramRuntimeLease,
} from "@outer/services/execution-surface"
import type {
  ExecutionSurfaceBootstrapInput,
  ExecutionSurfaceBootstrapResult,
  ExecutionSurfaceDefinition,
  ExecutionSurfaceToolInventoryEntry,
  LlmHost,
  ProgramPlaceHost,
  ToolDispatchHost,
  TaskValuesHost,
  ProgramReplayHost,
} from "@outer/services/execution-surface/runtime"
import { readModuleCacheKey } from "@outer/utils/module-cache-key"
import { Option, Predicate, Schema } from "effect"

import {
  adaptPiToolToProcessorTool,
  isProcessorToolDefinition,
} from "../host/processor-contract.js"
import type { HostToolInventoryEntry } from "../host/tool-runtime.js"
import type { SandboxRunInput } from "../types/index.js"

const ExecutionSurfaceRuntimeStateSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
type ExecutionSurfaceRuntimeState = Schema.Schema.Type<
  typeof ExecutionSurfaceRuntimeStateSchema
>
type DynamicExecutionSurfaceValue = Schema.Schema.Type<typeof Schema.Unknown>

/* oxlint-disable typescript-eslint/no-unnecessary-type-arguments -- The explicit result contract preserves publicToolInventory and runtimeState for the dynamically loaded surface. */
export type LoadedExecutionSurfaceDefinition = ExecutionSurfaceDefinition<
  ExecutionSurfaceRuntimeState | null,
  ExecutionSurfaceBootstrapInput,
  ExecutionSurfaceBootstrapResult
>
/* oxlint-enable typescript-eslint/no-unnecessary-type-arguments */
type LoadedExecutionSurfaceBootstrapInput = Parameters<
  LoadedExecutionSurfaceDefinition["bootstrap"]
>[0]

export interface BootstrappedExecutionSurface {
  publicToolInventory: HostToolInventoryEntry[]
  runtimeState?: ExecutionSurfaceRuntimeState | null
  dispose?: () => Promise<void>
}

function runtimeStateDisposer(
  runtimeState: ExecutionSurfaceRuntimeState | null | undefined,
): (() => Promise<void>) | undefined {
  const lifecycle = runtimeState?.lifecycle
  if (!lifecycle || !Predicate.isObject(lifecycle)) {
    return undefined
  }
  const dispose = lifecycle.dispose
  if (!Predicate.isFunction(dispose)) return undefined
  let disposed = false
  return async () => {
    if (disposed) return
    disposed = true
    await dispose()
  }
}

export function normalizeExecutionSurfaceToolInventory(
  entries: HostToolInventoryEntry[],
): ExecutionSurfaceToolInventoryEntry[] {
  return entries.map((entry) => ({
    ...entry,
    tool: isProcessorToolDefinition(entry.tool)
      ? entry.tool
      : adaptPiToolToProcessorTool(entry.tool),
  }))
}

function extractExecutionSurfaceCandidate(
  value: DynamicExecutionSurfaceValue,
): LoadedExecutionSurfaceDefinition | undefined {
  const seen = new Set<object>()
  let candidate = value

  while (candidate && Predicate.isObject(candidate)) {
    if (seen.has(candidate)) break
    seen.add(candidate)

    if (
      "id" in candidate &&
      Predicate.isString(candidate.id) &&
      "bootstrap" in candidate &&
      Predicate.isFunction(candidate.bootstrap)
    ) {
      /* oxlint-disable outer-anti-slop/no-chained-type-assertions, typescript-eslint/no-unsafe-type-assertion -- SAFETY: the dynamic module candidate has the required id discriminant and callable bootstrap; bootstrap result validation remains owned below. */
      return candidate as unknown as LoadedExecutionSurfaceDefinition
      /* oxlint-enable outer-anti-slop/no-chained-type-assertions, typescript-eslint/no-unsafe-type-assertion */
    }

    if ("executionSurface" in candidate) {
      candidate = candidate.executionSurface
      continue
    }

    if ("default" in candidate) {
      candidate = candidate.default
      continue
    }

    break
  }

  return undefined
}

export async function loadExecutionSurfaceDefinitionFromEntryPath(
  entryPath: string,
  surfaceId?: string,
): Promise<LoadedExecutionSurfaceDefinition> {
  const cacheKey = readModuleCacheKey(entryPath)
  const module = await import(`${pathToFileURL(entryPath).href}?t=${cacheKey}`)
  if (surfaceId && Predicate.isFunction(module.getExecutionSurface)) {
    const direct = await module.getExecutionSurface(surfaceId)
    const definition = extractExecutionSurfaceCandidate(direct)
    if (definition) return definition
  }
  const definition = extractExecutionSurfaceCandidate(module)
  if (!definition) {
    throw new Error(
      `Execution surface module "${entryPath}" did not export a valid execution surface definition.`,
    )
  }
  return definition
}

function isCallablesOnlyToolEntry(entry: HostToolInventoryEntry) {
  return (
    entry.descriptor.source === "mcp" ||
    (entry.descriptor.source === "tool" &&
      entry.descriptor.callableAddress !== undefined)
  )
}

export type ToolExposures = ReadonlyMap<
  string,
  "direct" | "code_mode" | "search"
>

export function rosterToolExposures(
  threadPrompt:
    | {
        readonly processorExecutionCommit?: {
          readonly callableRoster: {
            readonly callables: ReadonlyArray<{
              readonly address: string
              readonly exposure: "direct" | "code_mode" | "search"
            }>
          }
        }
      }
    | undefined,
): ToolExposures {
  return new Map(
    (
      threadPrompt?.processorExecutionCommit?.callableRoster.callables ?? []
    ).map((callable) => [callable.address, callable.exposure] as const),
  )
}

function withToolExposures(input: {
  readonly entries: HostToolInventoryEntry[]
  readonly exposures: ToolExposures | undefined
}): HostToolInventoryEntry[] {
  return input.entries.map((entry) => {
    const address = entry.descriptor.callableAddress
    const exposure =
      address === undefined ? undefined : input.exposures?.get(address)
    return exposure === undefined
      ? entry
      : { ...entry, descriptor: { ...entry.descriptor, exposure } }
  })
}

function liveAttemptId(input: Pick<SandboxRunInput, "attemptId">) {
  if (input.attemptId === undefined)
    throw new Error("A Tool Program runs only inside an Attempt.")
  return input.attemptId
}

export async function bootstrapExecutionSurface(input: {
  sandboxInput: Pick<
    SandboxRunInput,
    | "executionSurfaceExecution"
    | "taskId"
    | "attemptId"
    | "processorToolBoundary"
    | "programInput"
    | "programOperations"
  >
  rawToolInventory: HostToolInventoryEntry[]
  toolExposures?: ToolExposures
  toolDispatchHost?: ToolDispatchHost
  llmHost?: LlmHost
  taskValuesHost?: TaskValuesHost
  programReplayHost?: ProgramReplayHost
  placeHost?: ProgramPlaceHost
  toolProgramLifecycleObserver?: ToolProgramLifecycleObserverApi
  toolProgramLifecycleLookupHost?: ExecutionSurfaceBootstrapInput["toolProgramLifecycleLookupHost"]
  toolProgramRuntimeLease?: ToolProgramRuntimeLease
  definitionPromise?: Promise<LoadedExecutionSurfaceDefinition>
}): Promise<BootstrappedExecutionSurface> {
  const execution = input.sandboxInput.executionSurfaceExecution
  const callablesOnly =
    input.sandboxInput.processorToolBoundary === "callables_only"
  const offered = callablesOnly
    ? input.rawToolInventory.filter(isCallablesOnlyToolEntry)
    : input.rawToolInventory
  if (!execution) {
    if (callablesOnly) return { publicToolInventory: offered }
    if (input.sandboxInput.processorToolBoundary === "none")
      return { publicToolInventory: [] }
    return {
      publicToolInventory: withToolExposures({
        entries: input.rawToolInventory.filter(
          (entry) => entry.descriptor.enabled ?? true,
        ),
        exposures: input.toolExposures,
      }).map((entry) => ({ ...entry, descriptor: { ...entry.descriptor } })),
    }
  }
  const rawToolInventory = withToolExposures({
    entries: offered,
    exposures: input.toolExposures,
  })

  const definition = await (input.definitionPromise ??
    loadExecutionSurfaceDefinitionFromEntryPath(
      execution.entryPath,
      execution.surfaceId,
    ))
  const normalizedRawToolInventory =
    normalizeExecutionSurfaceToolInventory(rawToolInventory)
  let bootstrapInput: LoadedExecutionSurfaceBootstrapInput = {
    execution: {
      surfaceId: execution.surfaceId,
      displayName: execution.displayName,
      description: execution.description,
      runnerConfig: execution.runnerConfig || null,
      capabilities: execution.capabilities || null,
      integration: execution.integration?.plugin
        ? {
            pluginId: execution.integration.plugin.pluginId,
            serviceSettings:
              execution.integration.plugin.serviceSettings || null,
            userSettings: execution.integration.plugin.userSettings || null,
            storage: execution.integration.plugin.storage,
          }
        : null,
    },
    rawToolInventory: normalizedRawToolInventory,
    runtimeAbi: "tool-program-quickjs-v1",
    runtimeManifestFingerprint:
      execution.runtimeManifestFingerprint ??
      execution.integration?.plugin?.pluginId ??
      execution.surfaceId,
  }
  const ownerTaskId = input.sandboxInput.taskId
  if (ownerTaskId !== undefined) {
    bootstrapInput = {
      ...bootstrapInput,
      toolProgramOwner: {
        taskId: ownerTaskId,
        get attemptId() {
          return liveAttemptId(input.sandboxInput)
        },
        surfaceId: execution.surfaceId,
        runtimeManifestFingerprint:
          execution.runtimeManifestFingerprint ??
          execution.integration?.plugin?.pluginId ??
          execution.surfaceId,
      },
    }
  }
  if (input.toolProgramLifecycleObserver) {
    bootstrapInput = {
      ...bootstrapInput,
      toolProgramLifecycleObserver: input.toolProgramLifecycleObserver,
    }
  }
  if (input.toolProgramLifecycleLookupHost) {
    bootstrapInput = {
      ...bootstrapInput,
      toolProgramLifecycleLookupHost: input.toolProgramLifecycleLookupHost,
    }
  }
  if (input.toolProgramRuntimeLease) {
    bootstrapInput = {
      ...bootstrapInput,
      toolProgramRuntimeLease: input.toolProgramRuntimeLease,
    }
  }
  if (input.toolDispatchHost) {
    bootstrapInput = {
      ...bootstrapInput,
      toolDispatchHost: input.toolDispatchHost,
    }
  }
  if (input.llmHost) {
    bootstrapInput = { ...bootstrapInput, llmHost: input.llmHost }
  }
  if (input.taskValuesHost) {
    bootstrapInput = { ...bootstrapInput, taskValuesHost: input.taskValuesHost }
  }
  if (input.programReplayHost) {
    bootstrapInput = {
      ...bootstrapInput,
      programReplayHost: input.programReplayHost,
    }
  }
  if (input.placeHost) {
    bootstrapInput = {
      ...bootstrapInput,
      placeHost: input.placeHost,
    }
  }
  bootstrapInput = {
    ...bootstrapInput,
    programOperations: input.sandboxInput.programOperations ?? [],
    programInput: () => input.sandboxInput.programInput,
  }
  const result = await definition.bootstrap(bootstrapInput)
  if (!Array.isArray(result?.publicToolInventory)) {
    throw new Error(
      `Execution surface "${execution.surfaceId}" did not return a public tool inventory.`,
    )
  }

  const runtimeStateResult = Schema.decodeUnknownOption(
    ExecutionSurfaceRuntimeStateSchema,
  )(result?.runtimeState)
  const runtimeState = Option.isSome(runtimeStateResult)
    ? runtimeStateResult.value
    : undefined
  const dispose = runtimeStateDisposer(runtimeState)
  const bootstrapped = {
    publicToolInventory:
      input.sandboxInput.processorToolBoundary === "none"
        ? []
        : result.publicToolInventory.some(
              (entry) => entry.descriptor.name === CODE_MODE_PROGRAM_TOOL,
            )
          ? result.publicToolInventory
          : [
              ...result.publicToolInventory,
              ...(callablesOnly
                ? offered
                : rawToolInventory.filter(
                    (entry) =>
                      (entry.descriptor.exposure === "direct" ||
                        entry.descriptor.exposure === "search") &&
                      (entry.descriptor.enabled ?? true),
                  )),
            ],
    runtimeState,
  }
  return dispose ? { ...bootstrapped, dispose } : bootstrapped
}
