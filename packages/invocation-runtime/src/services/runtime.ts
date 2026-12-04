import {
  Effect,
  Context as EffectContext,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect"
import { isProcessorToolDefinition } from "../host/processor-contract.js"
import type { SandboxRunInput } from "../types/index.js"
import { plainObjectSchema } from "../utils/records.js"
import {
  type CreateRunnerHookRunnerInput,
  createRunnerHookRunner,
  type RunnerHookRunner,
  RunnerHookRunnerFactoryService,
} from "./hooks/index.js"
import {
  RunnerServiceRegistryService,
  resolveRunnerServices,
} from "./registry.js"
import type {
  LoadedService,
  RunnerRegisteredTool,
  RunnerToolExecuteBeforeHookEvent,
  ServiceDirectories,
  ServiceExecutionContext,
} from "./types/index.js"

const decodeRecordOption = Schema.decodeUnknownOption(plainObjectSchema)
type ToolParameterRecord = Schema.Schema.Type<typeof plainObjectSchema>
type ToolBoundaryValue = Schema.Schema.Type<typeof Schema.Unknown>

function readRecord(value: ToolBoundaryValue): ToolParameterRecord | undefined {
  const result = decodeRecordOption(value)
  return Option.isSome(result) ? result.value : undefined
}

function normalizeToolParams(value: ToolBoundaryValue): ToolParameterRecord {
  return { ...readRecord(value) }
}

function blockedToolResult(
  toolName: string,
  message: string,
  format: "processor" | "pi",
) {
  return {
    content: [
      format === "processor"
        ? { type: "input_text" as const, text: message }
        : { type: "text" as const, text: message },
    ],
    details: {
      blocked: true,
      hook: "tool.execute.before",
      toolName,
    },
    isError: true,
  }
}

function normalizeServiceId(id: string): string {
  return id.trim().toLowerCase()
}

interface WrapToolsInput<T extends RunnerRegisteredTool> {
  tools: T[]
  source: RunnerToolExecuteBeforeHookEvent["source"]
  hookRunner: RunnerHookRunner
}

function wrapToolsWithServiceHooks<T extends RunnerRegisteredTool>(
  input: WrapToolsInput<T>,
): T[] {
  return input.tools.map((tool) => {
    if (!tool.execute) return tool

    if (isProcessorToolDefinition(tool)) {
      const originalExecute = tool.execute.bind(tool)
      // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: spreading the original generic tool preserves every subtype member while replacing execute with the same Processor execute contract.
      return {
        ...tool,
        execute: async (
          params: Parameters<typeof originalExecute>[0],
          executionContext: Parameters<typeof originalExecute>[1],
        ) => {
          const originalParams = normalizeToolParams(params)
          const toolCallId = executionContext.toolCallId
          const beforeHookResult = await input.hookRunner.runModifyingHook(
            "tool.execute.before",
            {
              toolName: tool.name,
              toolCallId,
              source: input.source,
              params: { ...originalParams },
            },
          )

          const hookParams = beforeHookResult?.params
            ? {
                ...originalParams,
                ...beforeHookResult.params,
              }
            : originalParams

          if (beforeHookResult?.block) {
            const message =
              beforeHookResult.blockReason ||
              `Blocked by service hook before executing ${tool.name}.`

            await input.hookRunner.runObserverHook("tool.execute.after", {
              toolName: tool.name,
              toolCallId,
              source: input.source,
              params: { ...hookParams },
              error: message,
            })

            return blockedToolResult(tool.name, message, "processor")
          }

          const startedAt = Date.now()

          try {
            const result = await originalExecute(hookParams, executionContext)

            await input.hookRunner.runObserverHook("tool.execute.after", {
              toolName: tool.name,
              toolCallId,
              source: input.source,
              params: { ...hookParams },
              result,
              durationMs: Date.now() - startedAt,
            })

            return result
          } catch (error) {
            const errorMessage =
              error instanceof Error ? error.message : String(error)

            await input.hookRunner.runObserverHook("tool.execute.after", {
              toolName: tool.name,
              toolCallId,
              source: input.source,
              params: { ...hookParams },
              error: errorMessage,
              durationMs: Date.now() - startedAt,
            })

            throw error
          }
        },
      } as T
    }

    const originalExecute = tool.execute.bind(tool)
    const wrappedExecute: typeof originalExecute = async (...args) => {
      const toolCallId = Predicate.isString(args[0]) ? args[0] : undefined
      const originalParams = normalizeToolParams(args[1])
      const beforeHookResult = await input.hookRunner.runModifyingHook(
        "tool.execute.before",
        {
          toolName: tool.name,
          toolCallId,
          source: input.source,
          params: { ...originalParams },
        },
      )

      const hookParams = beforeHookResult?.params
        ? {
            ...originalParams,
            ...beforeHookResult.params,
          }
        : originalParams

      if (beforeHookResult?.block) {
        const message =
          beforeHookResult.blockReason ||
          `Blocked by service hook before executing ${tool.name}.`

        await input.hookRunner.runObserverHook("tool.execute.after", {
          toolName: tool.name,
          toolCallId,
          source: input.source,
          params: { ...hookParams },
          error: message,
        })

        return blockedToolResult(tool.name, message, "pi")
      }

      const executeArgs = [...args]
      executeArgs[1] = hookParams
      const startedAt = Date.now()

      try {
        const result = await originalExecute(...executeArgs)

        await input.hookRunner.runObserverHook("tool.execute.after", {
          toolName: tool.name,
          toolCallId,
          source: input.source,
          params: { ...hookParams },
          result,
          durationMs: Date.now() - startedAt,
        })

        return result
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error)

        await input.hookRunner.runObserverHook("tool.execute.after", {
          toolName: tool.name,
          toolCallId,
          source: input.source,
          params: { ...hookParams },
          error: errorMessage,
          durationMs: Date.now() - startedAt,
        })

        throw error
      }
    }

    // oxlint-disable-next-line typescript-eslint/no-unsafe-type-assertion -- SAFETY: spreading the original generic tool preserves subtype members and wrappedExecute retains the original invocation execute signature.
    return {
      ...tool,
      execute: wrappedExecute,
    } as T
  })
}

export interface ServiceRuntime extends RunnerHookRunner {
  activeServiceIds: string[]
  wrapTools<T extends RunnerRegisteredTool>(
    tools: T[],
    source: RunnerToolExecuteBeforeHookEvent["source"],
  ): T[]
}

interface CreateServiceRuntimeInput {
  sandboxInput: SandboxRunInput
  directories: ServiceDirectories
  log: (message: string) => void
  services?: LoadedService[]
}

interface CreateServiceRuntimeDependencies {
  resolveRunnerServices: (
    sandboxInput: SandboxRunInput,
    log: (message: string) => void,
  ) => Promise<LoadedService[]>
  createRunnerHookRunner: (
    input: CreateRunnerHookRunnerInput,
  ) => RunnerHookRunner
}

interface RunnerProviderRuntimeApi {
  readonly create: (
    input: CreateServiceRuntimeInput,
  ) => Effect.Effect<ServiceRuntime>
}

export class RunnerProviderRuntimeService extends EffectContext.Service<
  RunnerProviderRuntimeService,
  RunnerProviderRuntimeApi
>()("@outer/invocation-runtime/RunnerProviderRuntimeService") {
  static readonly layer = Layer.effect(
    this,
    Effect.gen(function* () {
      const registry = yield* RunnerServiceRegistryService
      const hookRunnerFactory = yield* RunnerHookRunnerFactoryService

      return RunnerProviderRuntimeService.of({
        create: (input) =>
          Effect.promise(() =>
            createServiceRuntimeWithDeps(
              {
                resolveRunnerServices: (sandboxInput, log) =>
                  Effect.runPromise(registry.resolve(sandboxInput, log)),
                createRunnerHookRunner: (runnerInput) =>
                  hookRunnerFactory.create(runnerInput),
              },
              input,
            ),
          ),
      })
    }),
  )
}

async function createServiceRuntimeWithDeps(
  deps: CreateServiceRuntimeDependencies,
  input: CreateServiceRuntimeInput,
): Promise<ServiceRuntime> {
  const baseContextForSandboxInput = (
    sandboxInput: SandboxRunInput,
  ): ServiceExecutionContext => ({
    input: sandboxInput,
    dirs: input.directories,
    tenant: {
      tenantKey: sandboxInput.spaceId,
      chatJid: sandboxInput.chatJid,
      runId: sandboxInput.runId,
      processorSessionId: sandboxInput.processorSessionId,
    },
    resolvedMounts: sandboxInput.resolvedProviderMounts || [],
    integration: {
      plugin: null,
    },
    log: input.log,
  })

  const baseContext = baseContextForSandboxInput(input.sandboxInput)

  const serviceIntegrationsForSandboxInput = (sandboxInput: SandboxRunInput) =>
    new Map<string, ServiceExecutionContext["integration"]>(
      (sandboxInput.providerExecutions || []).map((execution) => [
        normalizeServiceId(execution.providerId),
        execution.integration || { plugin: null },
      ]),
    )

  const getServiceContext = (
    serviceId: string,
    sandboxInput: SandboxRunInput = input.sandboxInput,
  ): ServiceExecutionContext => {
    const serviceIntegrations = serviceIntegrationsForSandboxInput(sandboxInput)
    return {
      ...baseContextForSandboxInput(sandboxInput),
      integration: serviceIntegrations.get(normalizeServiceId(serviceId)) || {
        plugin: null,
      },
    }
  }

  const services =
    input.services ||
    (await deps.resolveRunnerServices(input.sandboxInput, input.log))

  const shouldLogHookLifecycleEvents =
    process.env.OUTER_EXTENSION_HOOK_EVENTS === "1"

  const hookRunner = deps.createRunnerHookRunner({
    services,
    context: baseContext,
    getContext: getServiceContext,
    onLifecycleEvent: shouldLogHookLifecycleEvents
      ? (event) => {
          input.log(`[service-hooks:event] ${JSON.stringify(event)}`)
        }
      : undefined,
  })

  return {
    ...hookRunner,
    activeServiceIds: services.map((service) => service.id),
    wrapTools(tools, source) {
      return wrapToolsWithServiceHooks({
        tools,
        source,
        hookRunner,
      })
    },
  }
}

export async function createServiceRuntime(
  input: CreateServiceRuntimeInput,
): Promise<ServiceRuntime> {
  return createServiceRuntimeWithDeps(
    {
      resolveRunnerServices,
      createRunnerHookRunner,
    },
    input,
  )
}
