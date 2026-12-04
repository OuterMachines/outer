import { readModuleCacheKey } from "@outer/utils/module-cache-key"
import { loadExecutionSurfaceDefinitionFromEntryPath } from "#execution-surface-runtime"
import { Executor, type ExecutorDefinition } from "@outer/processor/executor"
import type { SandboxProcessorExecution } from "@outer/services/sandbox"
import {
  RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT,
  RuntimeExecutablePreloadedExecutorsSchema,
  type RuntimeExecutablePreloadedExecutors,
} from "@outer/services/runtime-executable/types"
import { Data, Effect, Option, Predicate, Schema } from "effect"
import { pathToFileURL } from "url"

export class ExecutorResolutionError extends Data.TaggedError(
  "ExecutorResolutionError",
)<{ readonly message: string; readonly cause?: unknown }> {}

const ModuleRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type ModuleRecord = Schema.Schema.Type<typeof ModuleRecordSchema>
const moduleRecord = (value: ModuleRecord[string]) =>
  Option.getOrUndefined(Schema.decodeUnknownOption(ModuleRecordSchema)(value))

const loaded = new Map<string, ExecutorDefinition>()

function declared(
  record: ModuleRecord | undefined,
  localProcessorId: string,
): ExecutorDefinition | undefined {
  if (record === undefined) return undefined
  if (Executor.is(record)) return record
  const processors = record.processors
  if (Array.isArray(processors))
    return processors.find(
      (candidate): candidate is ExecutorDefinition =>
        Executor.is(candidate) && candidate.id.trim() === localProcessorId,
    )
  return (
    declared(moduleRecord(record.processor), localProcessorId) ??
    declared(moduleRecord(record.default), localProcessorId)
  )
}

function provider(module: ModuleRecord, providerId: string | undefined) {
  if (providerId === undefined) return Effect.succeed(module)
  const getProvider = module.getProvider
  if (Predicate.isFunction(getProvider))
    return Effect.tryPromise({
      try: async () =>
        moduleRecord(await getProvider(providerId.trim())) ?? module,
      catch: (cause) =>
        new ExecutorResolutionError({
          message: `Provider "${providerId}" could not be loaded.`,
          cause,
        }),
    })
  const providers = moduleRecord(module.default ?? module)?.providers
  const found = Array.isArray(providers)
    ? providers.map(moduleRecord).find((entry) => {
        const id = entry?.providerId ?? entry?.serviceId ?? entry?.id
        return Predicate.isString(id) && id.trim() === providerId.trim()
      })
    : undefined
  return Effect.succeed(found ?? module)
}

export function loadExecutor(execution: SandboxProcessorExecution) {
  return Effect.gen(function* () {
    if (!("entryPath" in execution))
      return yield* new ExecutorResolutionError({
        message: `The worker cannot run provider-hosted Processor "${execution.processorId}" itself.`,
      })
    const localProcessorId = (
      execution.localProcessorId ?? execution.processorId
    ).trim()
    const key = `${execution.entryPath}\0${execution.providerId ?? ""}\0${localProcessorId}`
    const cached = loaded.get(key)
    if (cached !== undefined) return cached
    const module = yield* Effect.tryPromise({
      try: () =>
        import(
          `${pathToFileURL(execution.entryPath).href}?t=${readModuleCacheKey(execution.entryPath)}`
        ),
      catch: (cause) =>
        new ExecutorResolutionError({
          message: `Executor "${execution.slug}" could not be imported.`,
          cause,
        }),
    }).pipe(Effect.map(moduleRecord))
    const executor =
      module === undefined
        ? undefined
        : declared(
            yield* provider(module, execution.providerId),
            localProcessorId,
          )
    if (executor === undefined)
      return yield* new ExecutorResolutionError({
        message: `Executor "${localProcessorId}" was not declared by ${execution.providerId ?? execution.slug}.`,
      })
    loaded.set(key, executor)
    return executor
  })
}

type PreloadedExecutor = Extract<
  RuntimeExecutablePreloadedExecutors[number],
  { readonly localProcessorId: string }
>

const preloadedExecution = (
  preloaded: PreloadedExecutor,
): SandboxProcessorExecution => ({
  source: "provider",
  id: preloaded.localProcessorId,
  slug: preloaded.localProcessorId,
  displayName: preloaded.localProcessorId,
  processorId: preloaded.localProcessorId,
  localProcessorId: preloaded.localProcessorId,
  entryPath: preloaded.entryPath,
  ...(preloaded.providerId === undefined
    ? {}
    : { providerId: preloaded.providerId }),
})

export function preloadExecutorsNamedIn(
  environment: Record<string, string | undefined>,
) {
  const named = environment[RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT]
  delete environment[RUNTIME_EXECUTABLE_PRELOADED_EXECUTORS_ENVIRONMENT]
  if (named === undefined) return Effect.succeed([])
  return Schema.decodeUnknownEffect(RuntimeExecutablePreloadedExecutorsSchema)(
    named,
  ).pipe(
    Effect.mapError(
      (cause) =>
        new ExecutorResolutionError({
          message:
            "The executors named for this runtime to load ahead are not a valid list.",
          cause,
        }),
    ),
    Effect.flatMap((preloaded) =>
      Effect.forEach(
        preloaded,
        (entry) =>
          "surfaceId" in entry
            ? Effect.tryPromise({
                try: () =>
                  loadExecutionSurfaceDefinitionFromEntryPath(
                    entry.entryPath,
                    entry.surfaceId,
                  ),
                catch: (cause) =>
                  new ExecutorResolutionError({
                    message: `Execution surface "${entry.surfaceId}" could not be loaded ahead.`,
                    cause,
                  }),
              }).pipe(
                Effect.map(() => entry.surfaceId),
                Effect.result,
              )
            : loadExecutor(preloadedExecution(entry)).pipe(
                Effect.map((executor) => executor.id),
                Effect.result,
              ),
        { concurrency: 1 },
      ),
    ),
  )
}
