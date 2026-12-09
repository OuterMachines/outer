import { pathToFileURL } from "node:url"
import type { PluginProviderDefinition } from "@outer/authoring"
import { Provider } from "@outer/authoring/runtime"
import { readModuleCacheKey } from "@outer/utils/module-cache-key"
import { Effect, Context as EffectContext, Layer, Predicate } from "effect"

import type { SandboxRunInput } from "@outer/services/sandbox"
import type { LoadedService } from "#runner-services/types/index"

type ProviderExecution = NonNullable<
  SandboxRunInput["providerExecutions"]
>[number]
type DynamicModuleValue = Parameters<typeof Provider.is>[0]

type LoadedRunnerServiceModule = {
  readonly entryPath: string
  readonly loaded: DynamicModuleValue
  readonly providerIds: ReadonlyArray<string>
}

type FailedRunnerServiceModule = {
  readonly entryPath: string
  readonly errorMessage: string
  readonly providerIds: ReadonlyArray<string>
}

type RunnerServiceModuleLoad =
  | LoadedRunnerServiceModule
  | FailedRunnerServiceModule

interface RunnerServiceRegistryApi {
  readonly resolve: (
    input: SandboxRunInput,
    log: (message: string) => void,
  ) => Effect.Effect<LoadedService[]>
}

export class RunnerServiceRegistryService extends EffectContext.Service<
  RunnerServiceRegistryService,
  RunnerServiceRegistryApi
>()("@outer/invocation-runtime/RunnerServiceRegistryService") {
  static readonly layer = Layer.effect(
    this,
    Effect.sync(() =>
      RunnerServiceRegistryService.of({
        resolve: (input, log) =>
          Effect.promise(() => resolveRunnerServices(input, log)),
      }),
    ),
  )
}

function normalizeProviderId(id: string): string {
  return id.trim().toLowerCase()
}

function providerExecutionNeedsRunnerRuntime(
  execution: ProviderExecution,
): boolean {
  const metadata = execution.runnerProviderRuntime
  if (metadata === false) return false
  if (!metadata || !Predicate.isObject(metadata)) return true
  // oxlint-disable-next-line typescript-eslint/no-unnecessary-boolean-literal-compare -- The provider metadata is untrusted and only literal true enables runtime loading.
  return Object.values(metadata).some((value) => value === true)
}

function extractProviderCandidate(
  value: DynamicModuleValue,
): DynamicModuleValue {
  const seen = new Set<object>()
  let candidate = value

  while (candidate && Predicate.isObject(candidate)) {
    if (seen.has(candidate)) break
    seen.add(candidate)

    if ("provider" in candidate && candidate.provider !== undefined) {
      return candidate.provider
    }
    if ("default" in candidate && candidate.default !== undefined) {
      candidate = candidate.default
      continue
    }
    return candidate
  }

  return candidate
}

function adaptProviderDefinition(
  definition: PluginProviderDefinition,
): LoadedService {
  // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: Provider.is validates the authoring provider contract; these optional compatibility members are read only when present.
  const source = definition as PluginProviderDefinition & {
    enabledByDefault?: boolean
    registerHooks?: LoadedService["registerHooks"]
  }
  return {
    id: definition.providerId,
    description:
      definition.description ?? definition.label ?? definition.providerId,
    enabledByDefault: source.enabledByDefault !== false,
    registerHooks: Predicate.isFunction(source.registerHooks)
      ? (context) => {
          // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: LoadedService and PluginProviderDefinition use the same registered service context at this runtime adapter boundary.
          return source.registerHooks?.(context as never) as never
        }
      : undefined,
  }
}

async function loadRunnerModuleFromExecutions(
  entryPath: string,
  executions: ReadonlyArray<ProviderExecution>,
): Promise<RunnerServiceModuleLoad> {
  const providerIds = executions.map((execution) => execution.providerId)
  try {
    const cacheKey = readModuleCacheKey(entryPath)
    const loaded = await import(
      `${pathToFileURL(entryPath).href}?t=${cacheKey}`
    )
    return {
      entryPath,
      loaded,
      providerIds,
    }
  } catch (error) {
    return {
      entryPath,
      errorMessage: error instanceof Error ? error.message : String(error),
      providerIds,
    }
  }
}

async function loadRunnerProviderFromModule(
  execution: ProviderExecution,
  loaded: DynamicModuleValue,
  log: (message: string) => void,
): Promise<LoadedService | undefined> {
  try {
    const loadedRecord = Predicate.isObject(loaded) ? loaded : undefined
    const getService = loadedRecord?.getService
    let candidate: DynamicModuleValue
    if (Predicate.isFunction(getService)) {
      /* oxlint-disable typescript-eslint/no-unsafe-type-assertion -- SAFETY: Predicate.isFunction establishes callability; Provider.is below validates the returned provider definition before use. */
      candidate = await (
        getService as (providerId: string) => DynamicModuleValue
      )(execution.providerId)
      /* oxlint-enable typescript-eslint/no-unsafe-type-assertion */
    } else {
      candidate = extractProviderCandidate(loaded)
    }
    if (!Provider.is(candidate)) {
      throw new Error(
        `Provider "${execution.providerId}" did not export a valid Outer provider definition.`,
      )
    }

    return adaptProviderDefinition(candidate)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    log(
      `Failed to load provider package "${execution.providerId}" from ${execution.entryPath}: ${message}`,
    )
    return undefined
  }
}

export async function resolveRunnerServices(
  input: SandboxRunInput,
  log: (message: string) => void,
): Promise<LoadedService[]> {
  const providerExecutions = Array.isArray(input.providerExecutions)
    ? input.providerExecutions
    : []
  const providerExecutionById = new Map(
    providerExecutions.map((execution) => [
      normalizeProviderId(execution.providerId),
      execution,
    ]),
  )
  const runnerProviderExecutions = providerExecutions.filter(
    providerExecutionNeedsRunnerRuntime,
  )
  const requestedIdsSource = Array.isArray(input.activeProviders)
    ? input.activeProviders.map(normalizeProviderId).filter(Boolean)
    : runnerProviderExecutions.map((item) =>
        normalizeProviderId(item.providerId),
      )
  const requestedIds = requestedIdsSource.filter((providerId) => {
    const execution = providerExecutionById.get(providerId)
    return !execution || providerExecutionNeedsRunnerRuntime(execution)
  })

  const resolved: LoadedService[] = []
  const seen = new Set<string>()
  const loadedFromPackages = new Map<string, LoadedService>()

  if (runnerProviderExecutions.length > 0) {
    const executionsByEntryPath = new Map<string, ProviderExecution[]>()
    for (const execution of runnerProviderExecutions) {
      const executions = executionsByEntryPath.get(execution.entryPath) ?? []
      executions.push(execution)
      executionsByEntryPath.set(execution.entryPath, executions)
    }

    const moduleResults = await Promise.all(
      Array.from(executionsByEntryPath.entries()).map(
        ([entryPath, executions]) =>
          loadRunnerModuleFromExecutions(entryPath, executions),
      ),
    )
    const loadedModules = new Map<string, DynamicModuleValue>()

    for (const moduleResult of moduleResults) {
      if ("errorMessage" in moduleResult) {
        for (const providerId of moduleResult.providerIds) {
          log(
            `Failed to load provider package "${providerId}" from ${moduleResult.entryPath}: ${moduleResult.errorMessage}`,
          )
        }
        continue
      }
      loadedModules.set(moduleResult.entryPath, moduleResult.loaded)
    }

    const loadedServices = await Promise.all(
      runnerProviderExecutions.map((execution) => {
        const loaded = loadedModules.get(execution.entryPath)
        if (!loaded) return Promise.resolve(undefined)
        return loadRunnerProviderFromModule(execution, loaded, log)
      }),
    )

    for (const service of loadedServices) {
      if (!service) continue
      loadedFromPackages.set(normalizeProviderId(service.id), service)
    }
  }

  for (const providerId of requestedIds) {
    if (seen.has(providerId)) continue
    seen.add(providerId)

    const service = loadedFromPackages.get(providerId)
    if (!service) {
      log(`Ignoring unknown provider id: ${providerId}`)
      continue
    }

    resolved.push(service)
  }

  return resolved
}
