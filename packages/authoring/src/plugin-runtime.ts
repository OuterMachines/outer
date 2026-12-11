// @ts-nocheck
// Shared implementation for generated Outer plugin artifact protocol entrypoints.
// Keep behavior changes focused; generated dist/index.mjs files should only wrap this module.

import { OUTER_PLUGIN_API_VERSION } from "#outer-authoring/plugin-api-version"
import { pluginCredentialProfiles } from "#outer-authoring/plugin-credential-profiles"
import { OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION } from "@outer/processor/model-transport"

export function extractOuterPluginCandidate(value) {
  const seen = new Set()
  let candidate = value
  while (candidate && typeof candidate === "object") {
    if (seen.has(candidate)) break
    seen.add(candidate)
    if ("plugin" in candidate && candidate.plugin !== undefined)
      return candidate.plugin
    if ("default" in candidate && candidate.default !== undefined) {
      candidate = candidate.default
      continue
    }
    return candidate
  }
  return candidate
}

function pluginProviders(plugin) {
  return Array.isArray(plugin?.providers)
    ? plugin.providers.filter(
        (provider) => provider && typeof provider === "object",
      )
    : []
}

export function getOuterPluginTriggerSurface(plugin) {
  return plugin?.triggerSurface ?? null
}

function providerCapabilityEntries(providers, type) {
  return providers.flatMap((provider) => {
    const providerId = provider?.providerId ?? provider?.id
    return Array.isArray(provider?.capabilities)
      ? provider.capabilities.flatMap((provide) => {
          if (!provide || typeof provide !== "object" || provide.type !== type)
            return []
          const id =
            provide.id ??
            provide.processorId ??
            provide.toolId ??
            provide.name ??
            provide.providerId ??
            provide.coordinatorId ??
            provider?.id
          return [{ ...provider, ...provide, id, providerId }]
        })
      : []
  })
}

function pluginCapabilities(plugin) {
  const providers = pluginProviders(plugin)
  return {
    providers,
    modelProviders: providerCapabilityEntries(providers, "model_provider"),
    processors: providerCapabilityEntries(providers, "processor"),
  }
}

export async function getOuterPluginService(plugin, serviceId) {
  const normalizedServiceId =
    typeof serviceId === "string" ? serviceId.trim() : ""
  return pluginProviders(plugin).find((service) => {
    const candidate = service?.providerId ?? service?.id
    return (
      typeof candidate === "string" && candidate.trim() === normalizedServiceId
    )
  })
}

function definitionProtocolId(definition) {
  const protocol = definition?.protocol
  return protocol && typeof protocol === "object" && !Array.isArray(protocol)
    ? typeof protocol.id === "string"
      ? protocol.id
      : null
    : null
}

const PROTOCOL_VERSION = OUTER_PLUGIN_API_VERSION
const protocolCapabilities = {
  methods: [
    "activate",
    "deactivate",
    "callTool",
    "handleEvent",
    "resolveProvider",
    "callProviderOperation",
    "openProviderStream",
    "providerStreamRpcResult",
    "providerStreamInput",
    "closeProviderStream",
    "disposeProvider",
    "configure",
    "runUserAction",
    "setup",
    "status",
  ],
}
const exportedCapabilityCache = new WeakMap()

async function collectExportedCapabilities(plugin) {
  if (plugin && typeof plugin === "object") {
    const cached = exportedCapabilityCache.get(plugin)
    if (cached) return cached
    const promise = Promise.resolve(pluginCapabilities(plugin))
    exportedCapabilityCache.set(plugin, promise)
    return promise
  }
  return await Promise.resolve(pluginCapabilities(plugin))
}

function exportedToolDefinitions(capabilities) {
  if (!Array.isArray(capabilities.providers)) return []
  return capabilities.providers.flatMap((service) => {
    const providerCapabilities = Array.isArray(service?.capabilities)
      ? service.capabilities
      : []
    return providerCapabilities.flatMap((provide) => {
      const tools =
        provide?.type === "processor" && Array.isArray(provide.tools)
          ? provide.tools.map((tool) => ({
              ...tool,
              type: "tool",
              processorId: provide.processorId ?? provide.id,
            }))
          : []
      return tools.map((tool) => ({
        ...service,
        ...tool,
        id: tool.id ?? tool.name ?? service.id,
        providerId: service.providerId ?? service.id,
      }))
    })
  })
}

export async function getOuterPluginTool(plugin, toolId) {
  const capabilities = await collectExportedCapabilities(plugin)
  const matching = exportedToolDefinitions(capabilities).filter(
    (entry) =>
      entry?.name === toolId ||
      entry?.id === toolId ||
      entry?.toolId === toolId,
  )
  if (matching.length > 1)
    throw new Error(`Plugin tool "${toolId}" has ambiguous authored callbacks.`)
  return matching[0]
}

function recordFromUnknown(value) {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : null
}

function errorTextFromUnknown(error) {
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === "string" && error.trim()) return error.trim()
  const record = recordFromUnknown(error)
  if (record) {
    if (typeof record.message === "string" && record.message.trim()) {
      return record.message.trim()
    }
    try {
      const text = JSON.stringify(record)
      if (text && text !== "{}") return text
    } catch {}
  }
  const fallback = String(error)
  return fallback === "[object Object]" ? "Unknown object error" : fallback
}

function errorCodeFromUnknown(error, fallback) {
  const record = recordFromUnknown(error)
  const code = record?.code ?? record?._tag ?? record?.name
  return typeof code === "string" && code.trim() ? code.trim() : fallback
}

function errorDataFromUnknown(error) {
  const record = recordFromUnknown(error)
  if (!record) return undefined
  if ("data" in record) return record.data
  if (error instanceof Error) {
    return {
      name: error.name,
      ...(error.stack ? { stack: error.stack } : {}),
    }
  }
  return record
}

export function createOuterPluginRuntime(plugin, callbacks = {}) {
  const emitStreamFrame =
    typeof callbacks.emitStreamFrame === "function"
      ? callbacks.emitStreamFrame
      : () => {}
  const callHostCapability =
    typeof callbacks.callHostCapability === "function"
      ? callbacks.callHostCapability
      : async () => {
          throw new Error(
            "Host capability calls are not available through this plugin runtime.",
          )
        }
  let cachedCapabilitiesPromise = null
  let currentConfig = null

  function stableStringify(value) {
    const seen = new WeakSet()
    const normalize = (input) => {
      if (input && typeof input === "object") {
        if (seen.has(input)) return "[Circular]"
        seen.add(input)
        try {
          if (Array.isArray(input)) {
            return input.map((entry) => normalize(entry))
          }
          const output = {}
          for (const key of Object.keys(input).sort()) {
            const nextValue = input[key]
            if (
              typeof nextValue === "undefined" ||
              typeof nextValue === "function"
            )
              continue
            output[key] = normalize(nextValue)
          }
          return output
        } finally {
          seen.delete(input)
        }
      }
      return input ?? null
    }
    return JSON.stringify(normalize(value))
  }

  async function collectCapabilities() {
    if (cachedCapabilitiesPromise !== null) return cachedCapabilitiesPromise
    cachedCapabilitiesPromise = Promise.resolve(pluginCapabilities(plugin))
    return cachedCapabilitiesPromise
  }

  function findTool(capabilities, toolId) {
    return exportedToolDefinitions(capabilities).find(
      (entry) =>
        entry?.name === toolId ||
        entry?.id === toolId ||
        entry?.toolId === toolId,
    )
  }

  async function invokeTool(request) {
    const capabilities = await collectCapabilities(currentConfig)
    const params = request.params ?? {}
    const tool =
      (Array.isArray(plugin?.tools)
        ? plugin.tools.find((entry) => entry?.name === params.toolId)
        : undefined) ?? findTool(capabilities, params.toolId)
    if (!tool) throw new Error("Unknown plugin tool: " + params.toolId)
    const handler = tool.execute ?? tool.run ?? tool.handler
    if (typeof handler !== "function") {
      return { toolId: params.toolId, status: "declared" }
    }
    return await handler(params.input, params.context ?? {})
  }

  function stderrLogger() {
    const write = (level, message, metadata) => {
      process.stderr.write(
        `${level} ${message}${metadata === undefined ? "" : ` ${stableStringify(metadata)}`}\n`,
      )
    }
    return {
      debug() {},
      info() {},
      warn(message, metadata) {
        write("WARN", message, metadata)
      },
      error(message, metadata) {
        write("ERROR", message, metadata)
      },
    }
  }

  function credentialRefsFromContext(context) {
    const profiles = new Map(
      pluginCredentialProfiles(context).map((profile) => [
        profile.providerId,
        profile,
      ]),
    )
    return {
      has(providerId) {
        const id = String(providerId ?? "")
        return profiles.get(id)?.connected === true
      },
      getRef(providerId) {
        const id = String(providerId ?? "")
        return profiles.get(id)?.credentialRef ?? null
      },
      profile(providerId) {
        const id = String(providerId ?? "")
        return profiles.get(id) ?? null
      },
      refs() {
        return [...profiles.values()].flatMap((profile) =>
          profile.credentialRef ? [profile.credentialRef] : [],
        )
      },
    }
  }

  function providerStorageDescriptor(context) {
    const descriptor = context?.providerStorage
    if (!descriptor || typeof descriptor !== "object") return null
    const serviceId =
      typeof descriptor.serviceId === "string" && descriptor.serviceId.trim()
        ? descriptor.serviceId.trim()
        : null
    const providerId =
      typeof descriptor.providerId === "string" && descriptor.providerId.trim()
        ? descriptor.providerId.trim()
        : null
    const needs = Array.isArray(descriptor.needs) ? descriptor.needs : []
    if (!serviceId || needs.length === 0) return null
    return { serviceId, providerId, needs }
  }

  function storageRequest(input) {
    return typeof input === "string" ? { key: input } : (input ?? {})
  }

  function blobReadRequest(input) {
    return typeof input === "string" ? { contentAddress: input } : (input ?? {})
  }

  function providerStorageNeedForKind(descriptor, kind, requestedScope) {
    return descriptor.needs.find((need) => {
      if (!need || need.kind !== kind) return false
      if (requestedScope && need.scope !== requestedScope) return false
      return true
    })
  }

  function providerStorageOperationInput(descriptor, hostContext, kind, input) {
    const requestedScope =
      typeof input.scope === "string" && input.scope.trim()
        ? input.scope.trim()
        : undefined
    const need = providerStorageNeedForKind(descriptor, kind, requestedScope)
    if (!need) {
      throw new Error(`Provider did not declare ${kind} storage.`)
    }
    const request = {
      ...input,
      pluginId: hostContext.pluginId,
      providerId: descriptor.providerId ?? hostContext.providerId,
      personId: hostContext.personId,
      profileId: hostContext.profileId,
      taskId: hostContext.taskId,
      attemptId: hostContext.attemptId,
      authorityScope: hostContext.providerStorageAuthorityScope,
      serviceId: descriptor.serviceId,
      scope: need.scope,
      namespace:
        typeof input.namespace === "string" && input.namespace.trim()
          ? input.namespace.trim()
          : need.namespace,
    }
    if (hostContext.spaceSlug) request.spaceSlug = hostContext.spaceSlug
    if (hostContext.spaceId) request.spaceId = hostContext.spaceId
    return request
  }

  function providerStorageFromContext(context, hostContext) {
    const descriptor = providerStorageDescriptor(context)
    if (!descriptor) return undefined
    const hasKv = descriptor.needs.some((need) => need?.kind === "kv")
    const hasBlob = descriptor.needs.some((need) => need?.kind === "blob")
    const callProviderStorage = (operation, input) =>
      callHostCapability({
        capability: "provider.storage",
        operation,
        input,
        context: hostContext,
      })
    const storage = {}
    if (hasKv) {
      storage.kv = {
        get(input) {
          return callProviderStorage(
            "kvGet",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "kv",
              storageRequest(input),
            ),
          )
        },
        set(input) {
          return callProviderStorage(
            "kvSet",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "kv",
              storageRequest(input),
            ),
          )
        },
        delete(input) {
          return callProviderStorage(
            "kvDelete",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "kv",
              storageRequest(input),
            ),
          )
        },
        list(input) {
          return callProviderStorage(
            "kvList",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "kv",
              input ?? {},
            ),
          )
        },
      }
    }
    if (hasBlob) {
      storage.blob = {
        put(input) {
          return callProviderStorage(
            "blobPut",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "blob",
              input ?? {},
            ),
          )
        },
        get(input) {
          return callProviderStorage(
            "blobGet",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "blob",
              blobReadRequest(input),
            ),
          )
        },
        putBytes(input) {
          return callProviderStorage(
            "blobPutBytes",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "blob",
              input ?? {},
            ),
          )
        },
        getBytes(input) {
          return callProviderStorage(
            "blobGetBytes",
            providerStorageOperationInput(
              descriptor,
              hostContext,
              "blob",
              blobReadRequest(input),
            ),
          )
        },
      }
    }
    return storage
  }

  function runtimeContext(context, options = {}) {
    const {
      storage: contextStorage,
      providerStorage: _providerStorage,
      credentialProfiles: _credentialProfiles,
      ...contextWithoutStorage
    } = context ?? {}
    const hostContext = {
      pluginId: context?.pluginId ?? process.env.OUTER_PLUGIN_ID ?? "plugin",
      personId: context?.personId ?? "",
      profileId: context?.profileId ?? "",
      spaceSlug: context?.spaceSlug ?? "",
      spaceId: context?.spaceId ?? "",
      providerId: context?.providerId ?? "",
      taskId: context?.taskId ?? "",
      attemptId: context?.attemptId ?? "",
      grantRef: context?.grantRef ?? "",
      providerStorageAuthorityScope:
        context?.providerStorageAuthorityScope ?? context?.authorityScope ?? "",
      serviceSettings: context?.serviceSettings ?? null,
      userSettings: context?.userSettings ?? null,
      config: context?.config ?? context?.serviceSettings ?? null,
    }
    const placeHostContext = {
      ...hostContext,
      taskId: "",
      attemptId: "",
      grantRef: "",
    }
    const providerStorage = providerStorageFromContext(context, hostContext)
    const credentialRefs = credentialRefsFromContext(context ?? {})
    return {
      ...contextWithoutStorage,
      ...hostContext,
      runtimePacks: context?.runtimePacks ?? {},
      ...(providerStorage
        ? { storage: providerStorage }
        : contextStorage !== undefined
          ? { storage: contextStorage }
          : {}),
      credentialRefs,

      hostHttp: {
        fetch(input) {
          const requestText = stableStringify(input)
          const requestCredentialRefs = credentialRefs
            .refs()
            .filter((ref) =>
              requestText.includes(
                `{{OUTER_CREDENTIAL_SLOT:${ref.credentialRefId}}}`,
              ),
            )
          return callHostCapability({
            capability: "host.http",
            operation: "fetch",
            input: { ...input, credentialRefs: requestCredentialRefs },
            context: hostContext,
          })
        },
      },
      accounts: {
        secret(input) {
          return callHostCapability({
            capability: "host.accounts",
            operation: "secret",
            input: input ?? {},
            context: hostContext,
          })
        },
      },
      hostControl: {
        place: {
          inspectProvider(input) {
            return callHostCapability({
              capability: "host.place",
              operation: "inspectProvider",
              input,
              context: placeHostContext,
            })
          },
        },
        runtimePack: {
          execute(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "execute",
              input,
              context: hostContext,
            })
          },
          openSession(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "openSession",
              input,
              context: hostContext,
            })
          },
          writeSession(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "writeSession",
              input,
              context: hostContext,
            })
          },
          pollSession(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "pollSession",
              input,
              context: hostContext,
            })
          },
          signalSession(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "signalSession",
              input,
              context: hostContext,
            })
          },
          closeSession(input) {
            return callHostCapability({
              capability: "host.runtime-pack",
              operation: "closeSession",
              input,
              context: hostContext,
            })
          },
        },
      },
      getUserSettings() {
        return Promise.resolve(context?.userSettings ?? null)
      },
      ...(options.modelTransport
        ? { modelTransport: options.modelTransport }
        : {}),
      updateUserSettings(settings) {
        if (typeof options.updateUserSettings !== "function") {
          throw new Error(
            "updateUserSettings is not available for this artifact runtime request.",
          )
        }
        return options.updateUserSettings(settings)
      },
      logger: stderrLogger(),
    }
  }

  async function runtimeServiceFromLayer(serviceTag, layer, Effect) {
    return await runEffectWithRuntimePlatform(
      Effect.gen(function* () {
        return yield* serviceTag
      }).pipe(Effect.provide(layer)),
      Effect,
    )
  }

  const BLOCKED_OBJECT_OPERATIONS = new Set([
    "__proto__",
    "constructor",
    "prototype",
    "toString",
    "valueOf",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
  ])
  const BLOCKED_DEFINITION_OPERATIONS = new Set([
    "createRuntimeLayer",
    "createRuntime",
    "start",
    "stop",
    "activate",
    "deactivate",
    "registerHooks",
    "promptSections",
    "setup",
    "computerSetup",
  ])

  function resolveServiceOperation(service, operation, isRawDefinition) {
    if (
      !service ||
      typeof service !== "object" ||
      typeof operation !== "string" ||
      operation.length === 0 ||
      BLOCKED_OBJECT_OPERATIONS.has(operation)
    ) {
      return undefined
    }
    if (isRawDefinition) {
      if (
        BLOCKED_DEFINITION_OPERATIONS.has(operation) ||
        !Object.hasOwn(service, operation)
      ) {
        return undefined
      }
    } else if (!Object.hasOwn(service, operation)) {
      if (operation in Object.prototype) return undefined
    }
    const method = service[operation]
    return typeof method === "function" ? method : undefined
  }

  async function runRuntimeServiceLayerMethod(
    serviceTag,
    layer,
    Effect,
    operation,
    input,
  ) {
    return await Effect.runPromise(
      Effect.gen(function* () {
        const service = yield* serviceTag
        const method =
          service &&
          typeof service === "object" &&
          typeof operation === "string" &&
          operation.length > 0 &&
          !BLOCKED_OBJECT_OPERATIONS.has(operation) &&
          Object.hasOwn(service, operation)
            ? service[operation]
            : undefined
        if (typeof method !== "function") {
          return yield* Effect.fail(
            new Error("Plugin service does not expose operation: " + operation),
          )
        }
        const output = yield* Effect.try({
          try: () => method.call(service, input),
          catch: (error) => error,
        })
        if (isEffectResult(output, Effect)) {
          return yield* output
        }
        return yield* Effect.tryPromise({
          try: () => Promise.resolve(output),
          catch: (error) => error,
        })
      }).pipe(Effect.provide(layer)),
    )
  }

  function isEffectResult(value, Effect) {
    if (typeof Effect?.isEffect === "function") {
      return Effect.isEffect(value)
    }
    if (!value || typeof value !== "object") return false
    if (value._id === "Effect") return true
    return Object.getOwnPropertySymbols(value).some((symbol) =>
      String(symbol).includes("effect/Effect"),
    )
  }

  let runtimePlatformLayerPromise = null

  async function runtimePlatformLayer() {
    if (!runtimePlatformLayerPromise) {
      runtimePlatformLayerPromise = import("@outer/utils/node-services")
        .then((nodeServices) => nodeServices?.layer ?? null)
        .catch(() => null)
    }
    return runtimePlatformLayerPromise
  }

  async function runEffectWithRuntimePlatform(effect, Effect) {
    const layer = await runtimePlatformLayer()
    return await Effect.runPromise(
      layer ? effect.pipe(Effect.provide(layer)) : effect,
    )
  }

  async function prepareExecutionSurface(event, context) {
    const capabilities = await collectCapabilities(currentConfig)
    const definition = capabilities.providers.find((service) =>
      (Array.isArray(service?.capabilities) ? service.capabilities : []).some(
        (provide) =>
          provide?.type === "execution_surface" &&
          (provide.surfaceId === event.surfaceId ||
            provide.id === event.surfaceId),
      ),
    )
    if (!definition)
      throw new Error("Unknown execution surface: " + event.surfaceId)
    const runtime = runtimeContext(context)
    const state = definition.resolveState?.(runtime)
    if (state && state.available === false) {
      throw new Error(
        state.reason ?? "Execution surface unavailable: " + event.surfaceId,
      )
    }
    const { Effect } = await import("effect")
    const { RuntimeExecutionSurfaceService } =
      await import("@outer/services/execution-surface")
    return await runRuntimeServiceLayerMethod(
      RuntimeExecutionSurfaceService,
      definition.createRuntimeLayer(runtime),
      Effect,
      "prepareRun",
      event.input ?? {},
    )
  }

  function providerIdFor(kind, entry) {
    switch (kind) {
      case "providerAuth":
        return entry?.id ?? entry?.providerId
      case "credentialProviderRegistry":
        return entry?.providerId ?? entry?.id
      case "modelGraphProvider":
        return entry?.providerId ?? entry?.id
      case "modelProvider":
        return entry?.providerId ?? entry?.id
      case "evidenceSearchProvider":
        return entry?.providerId ?? entry?.id
      case "workspace":
      case "place":
        return entry?.providerId ?? entry?.id
      case "transcription":
        return entry?.transcriptionServiceId ?? entry?.id
      case "image":
        return entry?.imageServiceId ?? entry?.id
      case "classifier":
        return entry?.classifierServiceId ?? entry?.id
      case "passwordSource":
        return entry?.passwordSourceId ?? entry?.id
      case "processor":
        return entry?.processorId ?? entry?.id
      case "managedApp":
        return entry?.appId ?? entry?.serverId ?? entry?.id
      case "managedMcp":
        return entry?.serverId ?? entry?.id
      default:
        return entry?.providerId ?? entry?.id
    }
  }

  function provideId(provide, fields) {
    for (const field of fields) {
      const value = provide?.[field]
      if (typeof value === "string" && value.trim()) return value.trim()
    }
    return null
  }

  function providerDefinitionsForProvide(capabilities, type, targetId, fields) {
    if (!Array.isArray(capabilities.providers)) return []
    return capabilities.providers.flatMap((provider) => {
      const providerCapabilities = Array.isArray(provider?.capabilities)
        ? provider.capabilities
        : []
      return providerCapabilities.flatMap((provide) => {
        if (provide?.type !== type) return []
        const id = provideId(provide, fields)
        if (!id || id !== targetId) return []
        return [
          {
            ...provider,
            ...provide,
            id: provider.id,
            providerId: provider.providerId ?? provider.id,
          },
        ]
      })
    })
  }

  function providerBucket(capabilities, kind, targetId) {
    switch (kind) {
      case "providerAuth":
        return providerDefinitionsForProvide(
          capabilities,
          "model_access_provider",
          targetId,
          ["providerId", "id"],
        )
      case "credentialProviderRegistry":
        return providerDefinitionsForProvide(
          capabilities,
          "credential_provider_registry",
          targetId,
          ["providerId", "id"],
        )
      case "modelGraphProvider":
        return providerDefinitionsForProvide(
          capabilities,
          "model_graph_provider",
          targetId,
          ["providerId", "id"],
        )
      case "modelProvider":
        return providerDefinitionsForProvide(
          capabilities,
          "model_provider",
          targetId,
          ["providerId", "id"],
        )
      case "evidenceSearchProvider":
        return providerDefinitionsForProvide(
          capabilities,
          "evidence_search_provider",
          targetId,
          ["providerId", "id"],
        )
      case "workspace":
        return providerDefinitionsForProvide(
          capabilities,
          "workspace_provider",
          targetId,
          ["providerId", "id"],
        )
      case "place":
        return providerDefinitionsForProvide(capabilities, "place", targetId, [
          "providerId",
          "id",
        ])
      case "transcription":
        return providerDefinitionsForProvide(
          capabilities,
          "transcription_service",
          targetId,
          ["transcriptionServiceId", "id"],
        )
      case "image":
        return providerDefinitionsForProvide(
          capabilities,
          "image_service",
          targetId,
          ["imageServiceId", "id"],
        )
      case "classifier":
        return providerDefinitionsForProvide(
          capabilities,
          "classifier_service",
          targetId,
          ["classifierServiceId", "id"],
        )
      case "passwordSource":
        return providerDefinitionsForProvide(
          capabilities,
          "password_source",
          targetId,
          ["passwordSourceId", "id"],
        )
      case "processor":
        return capabilities.processors
      case "managedApp":
        return providerDefinitionsForProvide(
          capabilities,
          "managed_app_server",
          targetId,
          ["appId", "serverId", "id"],
        )
      case "managedMcp":
        return providerDefinitionsForProvide(
          capabilities,
          "managed_mcp_server",
          targetId,
          ["serverId", "id"],
        )
      default:
        return capabilities.providers
    }
  }

  async function resolveRegisteredService(target, context) {
    const capabilities = await collectCapabilities(currentConfig)
    const definition = providerBucket(
      capabilities,
      target.kind,
      target.providerId,
    ).find((entry) => providerIdFor(target.kind, entry) === target.providerId)
    if (!definition)
      throw new Error(
        "Unknown plugin provider: " + target.kind + ":" + target.providerId,
      )
    return { definition, runtime: runtimeContext(context ?? {}) }
  }

  const activeProviderRuntimes = new Map()
  const startingProviderRuntimes = new Map()
  const providerRuntimeGenerations = new Map()
  const placeRuntimes = new Map()

  async function placeService(target, definition, runtime) {
    const key = stableStringify({
      provider: providerRuntimeKey(target),
      personId: runtime.personId,
      profileId: runtime.profileId,
      spaceSlug: runtime.spaceSlug,
      config: runtime.config,
      serviceSettings: runtime.serviceSettings,
    })
    let pending = placeRuntimes.get(key)
    if (!pending) {
      if (placeRuntimes.size >= 64)
        throw new Error("place runtime capacity is exhausted.")
      pending = (async () => {
        const { Context, Effect, Exit, Layer, Scope } = await import("effect")
        const { PlaceProvider } = await import("@outer/services/place")
        const scope = await Effect.runPromise(Scope.make())
        const platform = await runtimePlatformLayer()
        const layer = definition.createRuntimeLayer(
          runtimeContext({
            ...runtime,
            taskId: undefined,
            attemptId: undefined,
            grantRef: undefined,
          }),
        )
        try {
          const services = await Effect.runPromise(
            Layer.buildWithScope(
              platform ? layer.pipe(Layer.provideMerge(platform)) : layer,
              scope,
            ),
          )
          return {
            provider: providerRuntimeKey(target),
            service: Context.get(services, PlaceProvider),
            close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
          }
        } catch (error) {
          await Effect.runPromise(Scope.close(scope, Exit.void))
          throw error
        }
      })()
      placeRuntimes.set(key, pending)
    }
    try {
      return (await pending).service
    } catch (error) {
      if (placeRuntimes.get(key) === pending) placeRuntimes.delete(key)
      throw error
    }
  }

  async function closePlaceRuntimes(provider) {
    let closed = false
    for (const [key, pending] of placeRuntimes) {
      const runtime = await pending.catch(() => null)
      if (runtime && provider && runtime.provider !== provider) continue
      placeRuntimes.delete(key)
      if (runtime) {
        await runtime.close()
        closed = true
      }
    }
    return closed
  }

  function providerRuntimeKey(target) {
    return (
      String(target?.kind ?? "provider") +
      ":" +
      String(target?.providerId ?? "")
    )
  }

  async function stopProviderRuntime(key) {
    providerRuntimeGenerations.set(
      key,
      (providerRuntimeGenerations.get(key) ?? 0) + 1,
    )
    const placeClosed = await closePlaceRuntimes(key)
    const pending = startingProviderRuntimes.get(key)
    if (pending) {
      await pending.catch(() => null)
    }
    const runtime = activeProviderRuntimes.get(key)
    if (!runtime) return placeClosed || Boolean(pending)
    activeProviderRuntimes.delete(key)
    if (typeof runtime.stop === "function") {
      await runtime.stop()
    }
    return true
  }

  async function stopAllProviderRuntimes() {
    await closePlaceRuntimes()
    const keys = Array.from(
      new Set([
        ...activeProviderRuntimes.keys(),
        ...startingProviderRuntimes.keys(),
      ]),
    )
    for (const key of keys) {
      await stopProviderRuntime(key)
    }
  }

  async function ensureStartedRegisteredProvider(target, definition, runtime) {
    if (target?.kind !== "provider" || typeof definition.start !== "function") {
      return null
    }
    const key = providerRuntimeKey(target)
    const existing = activeProviderRuntimes.get(key)
    if (existing) return existing
    const inFlight = startingProviderRuntimes.get(key)
    if (inFlight) return await inFlight
    const generation = providerRuntimeGenerations.get(key) ?? 0
    const startPromise = (async () => {
      const started = await definition.start({
        ...runtime,
        config: runtime.config ?? runtime.serviceSettings ?? null,
      })
      const serviceRuntime =
        started && typeof started === "object" ? started : { stop: undefined }
      if ((providerRuntimeGenerations.get(key) ?? 0) !== generation) {
        if (typeof serviceRuntime.stop === "function") {
          await serviceRuntime.stop()
        }
        throw new Error("Provider runtime was stopped while starting: " + key)
      }
      activeProviderRuntimes.set(key, serviceRuntime)
      return serviceRuntime
    })()
    startingProviderRuntimes.set(key, startPromise)
    try {
      return await startPromise
    } finally {
      if (startingProviderRuntimes.get(key) === startPromise) {
        startingProviderRuntimes.delete(key)
      }
    }
  }

  async function runtimeServiceFor(target, definition, runtime) {
    switch (target.kind) {
      case "workspace": {
        const { Effect } = await import("effect")
        const { WorkspaceProviderService } =
          await import("@outer/services/sandbox")
        return await runtimeServiceFromLayer(
          WorkspaceProviderService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "place": {
        return await placeService(target, definition, runtime)
      }
      case "transcription": {
        const { Effect } = await import("effect")
        const { RuntimeTranscriptionService } =
          await import("@outer/services/transcription")
        return await runtimeServiceFromLayer(
          RuntimeTranscriptionService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "image": {
        const { Effect } = await import("effect")
        const { RuntimeImageService } = await import("@outer/services/image")
        return await runtimeServiceFromLayer(
          RuntimeImageService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "classifier": {
        const { Effect } = await import("effect")
        const { RuntimeClassifierService } =
          await import("@outer/services/classifier")
        return await runtimeServiceFromLayer(
          RuntimeClassifierService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "passwordSource": {
        const { Effect } = await import("effect")
        const { RuntimePasswordSourceService } =
          await import("@outer/services/password-source")
        return await runtimeServiceFromLayer(
          RuntimePasswordSourceService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "evidenceSearchProvider": {
        const { Effect } = await import("effect")
        const { RuntimeEvidenceSearchProviderService } =
          await import("@outer/services/evidence-search")
        return await runtimeServiceFromLayer(
          RuntimeEvidenceSearchProviderService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "credentialProviderRegistry": {
        const { Effect } = await import("effect")
        const { RuntimeCredentialProviderRegistryService } =
          await import("@outer/services/provider-auth")
        return await runtimeServiceFromLayer(
          RuntimeCredentialProviderRegistryService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "modelGraphProvider": {
        const { Effect } = await import("effect")
        const { RuntimeModelGraphProviderService } =
          await import("@outer/services/model-graph")
        return await runtimeServiceFromLayer(
          RuntimeModelGraphProviderService,
          definition.createRuntimeLayer(runtime),
          Effect,
        )
      }
      case "provider": {
        if (
          definitionProtocolId(definition) === "outer.composer" &&
          typeof definition.createRuntimeLayer === "function"
        ) {
          const { Effect } = await import("effect")
          const { RuntimeComposerProviderService } =
            await import("@outer/services/composer")
          return await runtimeServiceFromLayer(
            RuntimeComposerProviderService,
            definition.createRuntimeLayer(runtime),
            Effect,
          )
        }
        if (
          definitionProtocolId(definition) === "outer.execution-surface" &&
          typeof definition.createRuntimeLayer === "function"
        ) {
          const { Effect } = await import("effect")
          const { RuntimeExecutionSurfaceService } =
            await import("@outer/services/execution-surface")
          return await runtimeServiceFromLayer(
            RuntimeExecutionSurfaceService,
            definition.createRuntimeLayer(runtime),
            Effect,
          )
        }
        if (
          definitionProtocolId(definition) === "outer.folder-kind-provider" &&
          typeof definition.createRuntimeLayer === "function"
        ) {
          const { Effect } = await import("effect")
          const { RuntimeFolderKindProviderService } =
            await import("@outer/services/folder-kind")
          return await runtimeServiceFromLayer(
            RuntimeFolderKindProviderService,
            definition.createRuntimeLayer(runtime),
            Effect,
          )
        }

        if (
          definitionProtocolId(definition) === "outer.model-graph" &&
          typeof definition.createRuntimeLayer === "function"
        ) {
          const { Effect } = await import("effect")
          const { RuntimeModelGraphProviderService } =
            await import("@outer/services/model-graph")
          return await runtimeServiceFromLayer(
            RuntimeModelGraphProviderService,
            definition.createRuntimeLayer(runtime),
            Effect,
          )
        }
        if (
          definitionProtocolId(definition) === "outer.scheduler" &&
          typeof definition.createRuntimeLayer === "function"
        ) {
          const { Effect } = await import("effect")
          const { RuntimeSchedulerProviderService } =
            await import("@outer/services/scheduler")
          return await runtimeServiceFromLayer(
            RuntimeSchedulerProviderService,
            definition.createRuntimeLayer(runtime),
            Effect,
          )
        }
        return definition
      }
      case "processor":
        return await definition.createRuntime(runtime)
      default:
        return definition
    }
  }

  async function callRuntimeLayerBackedService(params, definition, runtime) {
    if (typeof definition?.createRuntimeLayer !== "function") {
      return { handled: false }
    }

    async function callWith(
      serviceTag,
      layer = definition.createRuntimeLayer(runtime),
    ) {
      const { Effect, Schema } = await import("effect")
      const protocolId = definitionProtocolId(definition)
      const protocolRef = definition?.protocol
      let operationBoundary
      if (
        protocolId === "outer.evidence-search" ||
        protocolId === "outer.workspace-provider" ||
        protocolId === "outer.place"
      ) {
        const { resolveProtocol } = await import("@outer/services/protocols")
        const range =
          typeof protocolRef?.range === "string"
            ? protocolRef.range
            : typeof protocolRef?.version === "string"
              ? "^" + protocolRef.version
              : null
        const protocol = range
          ? resolveProtocol({ id: protocolId, range })
          : undefined
        if (!protocol) {
          throw new Error(
            "Plugin service references an unavailable protocol: " + protocolId,
          )
        }
        operationBoundary = protocol.operations[params.operation]
        if (!operationBoundary) {
          throw new Error(
            "Protocol " +
              protocolId +
              " does not declare operation: " +
              params.operation,
          )
        }
      }
      const operationInput = operationBoundary
        ? Schema.decodeUnknownSync(operationBoundary.request)(
            serviceInputFor(params),
            { onExcessProperty: "error" },
          )
        : serviceInputFor(params)
      const result = await runRuntimeServiceLayerMethod(
        serviceTag,
        layer,
        Effect,
        params.operation,
        operationInput,
      )
      return operationBoundary
        ? Schema.decodeUnknownSync(operationBoundary.response)(result, {
            onExcessProperty: "error",
          })
        : result
    }

    switch (params.target?.kind) {
      case "workspace": {
        const { WorkspaceProviderService } =
          await import("@outer/services/sandbox")
        return {
          handled: true,
          value: await callWith(WorkspaceProviderService),
        }
      }
      case "place": {
        const { Effect, Schema } = await import("effect")
        if (
          params.operation !== "capabilities" &&
          params.operation !== "release"
        ) {
          return { handled: false }
        }
        const service = await placeService(params.target, definition, runtime)
        return {
          handled: true,
          value: await runEffectWithRuntimePlatform(
            Effect.gen(function* () {
              if (params.operation === "capabilities") {
                return yield* service.capabilities
              }
              const { PlaceReleaseProtocolInputSchema } = yield* Effect.promise(
                () => import("@outer/services/place"),
              )
              const input = yield* Schema.decodeUnknownEffect(
                PlaceReleaseProtocolInputSchema,
                { onExcessProperty: "error" },
              )(serviceInputFor(params))
              const live = Array.from(activeStreams.values()).find(
                (state) => state.launchId === input.request.launchId,
              )
              if (live?.resource) {
                yield* live.resource.shutdown(
                  input.reason,
                  input.keepForChildren
                    ? { keepForChildren: true }
                    : input.handOff
                      ? { handOff: true }
                      : undefined,
                )
                return undefined
              }
              if (!service.release) {
                return yield* Effect.fail(
                  new Error(
                    "Execution-cell host does not implement release by recovery handle.",
                  ),
                )
              }
              yield* service.release(input)
              return undefined
            }),
            Effect,
          ),
        }
      }
      case "transcription": {
        const { RuntimeTranscriptionService } =
          await import("@outer/services/transcription")
        return {
          handled: true,
          value: await callWith(RuntimeTranscriptionService),
        }
      }
      case "image": {
        const { RuntimeImageService } = await import("@outer/services/image")
        return {
          handled: true,
          value: await callWith(RuntimeImageService),
        }
      }
      case "classifier": {
        const { RuntimeClassifierService } =
          await import("@outer/services/classifier")
        return {
          handled: true,
          value: await callWith(RuntimeClassifierService),
        }
      }
      case "passwordSource": {
        const { RuntimePasswordSourceService } =
          await import("@outer/services/password-source")
        return {
          handled: true,
          value: await callWith(RuntimePasswordSourceService),
        }
      }
      case "evidenceSearchProvider": {
        const { RuntimeEvidenceSearchProviderService } =
          await import("@outer/services/evidence-search")
        return {
          handled: true,
          value: await callWith(RuntimeEvidenceSearchProviderService),
        }
      }
      case "credentialProviderRegistry": {
        const { RuntimeCredentialProviderRegistryService } =
          await import("@outer/services/provider-auth")
        return {
          handled: true,
          value: await callWith(RuntimeCredentialProviderRegistryService),
        }
      }
      case "modelGraphProvider": {
        const { RuntimeModelGraphProviderService } =
          await import("@outer/services/model-graph")
        return {
          handled: true,
          value: await callWith(RuntimeModelGraphProviderService),
        }
      }
      case "modelProvider": {
        const { Effect, Stream } = await import("effect")
        const { RuntimeModelProviderService } =
          await import("@outer/services/model")
        if (params.operation === "stream") {
          return {
            handled: true,
            value: await runEffectWithRuntimePlatform(
              Effect.gen(function* () {
                const service = yield* RuntimeModelProviderService
                const events = yield* Stream.runCollect(
                  service.stream(serviceInputFor(params)),
                )
                return Array.from(events)
              }).pipe(Effect.provide(definition.createRuntimeLayer(runtime))),
              Effect,
            ),
          }
        }
        return {
          handled: true,
          value: await callWith(RuntimeModelProviderService),
        }
      }
      case "provider": {
        if (definitionProtocolId(definition) === "outer.composer") {
          const { RuntimeComposerProviderService } =
            await import("@outer/services/composer")
          return {
            handled: true,
            value: await callWith(RuntimeComposerProviderService),
          }
        }
        if (definitionProtocolId(definition) === "outer.execution-surface") {
          const { RuntimeExecutionSurfaceService } =
            await import("@outer/services/execution-surface")
          return {
            handled: true,
            value: await callWith(RuntimeExecutionSurfaceService),
          }
        }
        if (definitionProtocolId(definition) === "outer.folder-kind-provider") {
          const { RuntimeFolderKindProviderService } =
            await import("@outer/services/folder-kind")
          return {
            handled: true,
            value: await callWith(RuntimeFolderKindProviderService),
          }
        }

        if (definitionProtocolId(definition) === "outer.model") {
          const { Effect, Stream } = await import("effect")
          const { RuntimeModelProviderService } =
            await import("@outer/services/model")
          if (params.operation === "stream") {
            return {
              handled: true,
              value: await runEffectWithRuntimePlatform(
                Effect.gen(function* () {
                  const service = yield* RuntimeModelProviderService
                  const events = yield* Stream.runCollect(
                    service.stream(serviceInputFor(params)),
                  )
                  return Array.from(events)
                }).pipe(Effect.provide(definition.createRuntimeLayer(runtime))),
                Effect,
              ),
            }
          }
          return {
            handled: true,
            value: await callWith(RuntimeModelProviderService),
          }
        }
        if (definitionProtocolId(definition) === "outer.model-graph") {
          const { RuntimeModelGraphProviderService } =
            await import("@outer/services/model-graph")
          return {
            handled: true,
            value: await callWith(RuntimeModelGraphProviderService),
          }
        }
        if (definitionProtocolId(definition) === "outer.scheduler") {
          const { RuntimeSchedulerProviderService } =
            await import("@outer/services/scheduler")
          return {
            handled: true,
            value: await callWith(RuntimeSchedulerProviderService),
          }
        }
        return { handled: false }
      }
      default:
        return { handled: false }
    }
  }

  async function requireGeneralProviderOperation(operation) {
    if (
      [
        "oauth.login",
        "oauth.refresh",
        "loginCredentialProviderOAuth",
        "refreshCredentialProviderOAuth",
      ].includes(operation)
    ) {
      const { Effect } = await import("effect")
      await runEffectWithRuntimePlatform(
        Effect.fail(
          new Error(
            "OAuth operations require enrolled host credential authority.",
          ),
        ),
        Effect,
      )
    }
  }

  async function callRegisteredService(params) {
    await requireGeneralProviderOperation(params.operation)
    const { definition, runtime } = await resolveRegisteredService(
      params.target,
      params.context,
    )
    const startedService = await ensureStartedRegisteredProvider(
      params.target,
      definition,
      runtime,
    )
    if (
      params.operation === "resolveState" &&
      typeof definition.resolveState === "function"
    ) {
      return await definition.resolveState(runtime)
    }
    if (params.target?.kind === "provider" && params.operation === "start") {
      return { started: Boolean(startedService) }
    }
    if (params.target?.kind === "provider" && params.operation === "stop") {
      return {
        stopped: await stopProviderRuntime(providerRuntimeKey(params.target)),
      }
    }
    if (params.operation === "definition") {
      const output = {}
      for (const key of Object.keys(definition)) {
        if (typeof definition[key] !== "function") output[key] = definition[key]
      }
      return output
    }
    if (
      params.target?.kind === "processor" &&
      params.operation === "discoverModels"
    ) {
      const { Effect } = await import("effect")
      const { ProcessorModelDiscoveryResultSchema } =
        await import("@outer/services/processor")
      const { Schema } = await import("effect")
      return await runEffectWithRuntimePlatform(
        definition
          .discoverModels(runtime)
          .pipe(
            Effect.flatMap(
              Schema.decodeUnknownEffect(ProcessorModelDiscoveryResultSchema),
            ),
          ),
        Effect,
      )
    }
    const layerBacked = await callRuntimeLayerBackedService(
      params,
      definition,
      runtime,
    )
    if (layerBacked.handled) {
      return layerBacked.value
    }
    const service = await runtimeServiceFor(params.target, definition, runtime)
    const method = resolveServiceOperation(
      service,
      params.operation,
      service === definition,
    )
    if (
      (params.target.kind === "managedApp" ||
        params.target.kind === "managedMcp") &&
      params.operation === "resolveConfig" &&
      typeof method === "function"
    ) {
      return await method.call(service, runtime)
    }
    if (
      (params.target.kind === "managedApp" ||
        params.target.kind === "managedMcp") &&
      params.operation === "resolveConfig" &&
      typeof method !== "function"
    ) {
      return {}
    }
    if (typeof method !== "function") {
      throw new Error(
        "Plugin service does not expose operation: " + params.operation,
      )
    }
    return await method.call(service, serviceInputFor(params))
  }

  function serviceInputFor(params) {
    return params.input
  }

  function sendStreamFrame(frame) {
    emitStreamFrame({ kind: "stream", ...frame })
  }

  const streamRpcWaiters = new Map()
  const activeStreams = new Map()

  function streamClosedError(streamId) {
    return new Error("Artifact service stream was closed: " + streamId)
  }

  function rejectStreamRpcWaiters(streamId, error) {
    for (const [rpcId, waiter] of streamRpcWaiters) {
      if (waiter.streamId !== streamId) continue
      streamRpcWaiters.delete(rpcId)
      waiter.reject(error)
    }
  }

  function requestStreamRpc(streamId, next, method, payload) {
    const state = activeStreams.get(streamId)
    if (!state || state.closed)
      return Promise.reject(streamClosedError(streamId))
    const rpcId = "rpc_" + crypto.randomUUID()
    next({ type: "rpcRequest", rpcId, method, payload })
    return new Promise((resolve, reject) => {
      streamRpcWaiters.set(rpcId, { streamId, resolve, reject })
    })
  }

  function modelTransportRuntimeForStream(params, next, state) {
    const route = params.context?.modelTransportRoute
    const binding = params.context?.modelEgressBinding
    if (
      !route ||
      typeof route !== "object" ||
      typeof route.accessProviderId !== "string" ||
      typeof route.routeId !== "string" ||
      !binding ||
      typeof binding !== "object" ||
      typeof binding.semanticRequestId !== "string"
    ) {
      throw new Error(
        "Provider stream is missing its host-issued model egress binding.",
      )
    }
    const eventHandlers = new Map()
    let nextPhysicalAttemptIndex = 0
    let modelTurnIndex = 0
    const previousInputHandler = state.inputHandler
    state.inputHandler = async (input) => {
      if (
        input &&
        typeof input === "object" &&
        input.type === "modelTransportEvent" &&
        typeof input.transportRequestId === "string"
      ) {
        const handler = eventHandlers.get(input.transportRequestId)
        if (!handler) return
        await handler(input.event)
        return
      }
      if (typeof previousInputHandler === "function") {
        await previousInputHandler(input)
        return
      }
      throw new Error("Model-provider stream received invalid host input.")
    }
    const protocolVersion = OUTER_MODEL_TRANSPORT_PROTOCOL_VERSION
    return {
      route: {
        accessProviderId: route.accessProviderId,
        routeId: route.routeId,
      },
      async open(input, onEvent) {
        const transportRequestId = "model_transport_" + crypto.randomUUID()
        const physicalAttemptIndex = nextPhysicalAttemptIndex++
        eventHandlers.set(transportRequestId, onEvent)
        try {
          return await requestStreamRpc(
            params.streamId,
            next,
            "host.model_transport.open",
            {
              ...input,
              semanticRequestId: binding.semanticRequestId,
              physicalAttemptIndex,
              relationship: physicalAttemptIndex === 0 ? "initial" : "retry",
              transportRequestId,
            },
          )
        } finally {
          eventHandlers.delete(transportRequestId)
        }
      },
      send(input) {
        return requestStreamRpc(
          params.streamId,
          next,
          "host.model_transport.send",
          { protocolVersion, ...input },
        )
      },
      halfClose(streamId) {
        return requestStreamRpc(
          params.streamId,
          next,
          "host.model_transport.half_close",
          { protocolVersion, streamId },
        )
      },
      close(input) {
        return requestStreamRpc(
          params.streamId,
          next,
          "host.model_transport.close",
          { protocolVersion, ...input },
        )
      },
      beginModelTurn() {
        return modelTurnIndex++
      },
      recordModelUsage(usage) {
        state.modelTransportUsageClaim = usage
      },
    }
  }

  async function disposeActiveStream(_streamId, state) {
    if (!state?.dispose) return
    const dispose = state.dispose
    state.dispose = null
    await dispose()
  }

  function serviceRuntimeContext(params, next) {
    const context = params.context ?? {}
    const { hostHttp, credentialRefs } = runtimeContext(context)
    const request = (method, payload) =>
      requestStreamRpc(params.streamId, next, method, payload)
    return {
      hostHttp,
      credentialRefs,
      pluginId: context.pluginId ?? process.env.OUTER_PLUGIN_ID ?? "plugin",
      personId: context.personId ?? "",
      spaceSlug: context.spaceSlug ?? "",
      emitStatus(status) {
        next({ type: "serviceStatus", value: status })
      },
      spaces: {
        list(input) {
          return request("spaces.list", input ?? {})
        },
        get(input) {
          return request("spaces.get", input)
        },
      },
      triggerAuthoring: {
        describeSources(input) {
          return request("triggerAuthoring.describeSources", input)
        },
        preview(input) {
          return request("triggerAuthoring.preview", input)
        },
        propose(input) {
          return request("triggerAuthoring.propose", input)
        },
      },
      log(message, metadata) {
        next({
          type: "serviceLog",
          value: { level: "info", message, metadata },
        })
      },
      logger: {
        debug(message, metadata) {
          next({
            type: "serviceLog",
            value: { level: "debug", message, metadata },
          })
        },
        info(message, metadata) {
          next({
            type: "serviceLog",
            value: { level: "info", message, metadata },
          })
        },
        warn(message, metadata) {
          next({
            type: "serviceLog",
            value: { level: "warn", message, metadata },
          })
        },
        error(message, metadata) {
          next({
            type: "serviceLog",
            value: { level: "error", message, metadata },
          })
        },
      },
      integration: context.integration ?? { plugin: null },
      storageDir: context.storageDir ?? "",
    }
  }

  async function runServiceRuntimeStream(params, next) {
    const { definition } = await resolveRegisteredService(
      params.target,
      params.context,
    )
    if (typeof definition.createRuntime !== "function") {
      throw new Error(
        "Plugin provider does not expose a runtime: " +
          params.target.providerId,
      )
    }
    const runtime = definition.createRuntime(
      serviceRuntimeContext(params, next),
    )
    activeStreams.get(params.streamId).dispose = async () => {
      if (typeof runtime.dispose === "function") await runtime.dispose()
    }
    if (typeof runtime.configure === "function") {
      await runtime.configure(params.input?.config ?? { spaces: [] })
    }
    if (params.operation === "dispatchAppIngress") {
      if (typeof runtime.dispatchAppIngress !== "function")
        return { dispatched: false }
      await runtime.dispatchAppIngress(params.input?.event)
      return { dispatched: true }
    }
    if (params.operation === "runOperation") {
      if (typeof runtime.runOperation !== "function") {
        throw new Error(
          "Plugin provider does not implement runOperation: " +
            params.target.providerId,
        )
      }
      return await runtime.runOperation(params.input?.operation ?? {})
    }
    throw new Error("Unsupported service stream operation: " + params.operation)
  }

  async function openRegisteredServiceStream(params) {
    await requireGeneralProviderOperation(params.operation)
    const streamId =
      typeof params.streamId === "string" && params.streamId.trim()
        ? params.streamId.trim()
        : "stream_" + crypto.randomUUID()
    if (activeStreams.has(streamId)) {
      throw new Error("Artifact service stream is already open: " + streamId)
    }
    let seq = 0
    const next = (payload) =>
      sendStreamFrame({ streamId, seq: seq++, event: "next", payload })
    const fail = (error) => {
      const data = errorDataFromUnknown(error)
      const streamError = {
        code: errorCodeFromUnknown(error, "PLUGIN_SERVICE_STREAM_ERROR"),
        message: errorTextFromUnknown(error),
      }
      if (data) streamError.data = data
      sendStreamFrame({
        streamId,
        seq: seq++,
        event: "error",
        error: streamError,
      })
    }
    const complete = (payload) =>
      sendStreamFrame({ streamId, seq: seq++, event: "complete", payload })
    activeStreams.set(streamId, {
      closed: false,
      dispose: null,
      executionHandle: null,
      inputHandler: null,
    })
    Promise.resolve()
      .then(async () => {
        if (params.target?.kind === "provider") {
          const output = await runServiceRuntimeStream(
            { ...params, streamId },
            next,
          )
          complete({ value: output })
          return
        }
        const resolvedService = await resolveRegisteredService(
          params.target,
          params.context,
        )
        const definition = resolvedService.definition
        let runtime = resolvedService.runtime
        if (params.context?.modelTransportEnabled === true) {
          const state = activeStreams.get(streamId)
          if (!state) throw streamClosedError(streamId)
          runtime = runtimeContext(params.context ?? {}, {
            modelTransport: modelTransportRuntimeForStream(
              { ...params, streamId },
              next,
              state,
            ),
          })
        }
        const service = await runtimeServiceFor(
          params.target,
          definition,
          runtime,
        )
        if (
          params.target?.kind === "modelProvider" &&
          params.operation === "stream"
        ) {
          const { Effect, Fiber, Stream } = await import("effect")
          const { RuntimeModelProviderService } =
            await import("@outer/services/model")
          const state = activeStreams.get(streamId)
          if (!state || state.closed) throw streamClosedError(streamId)
          const streamEffect = Effect.gen(function* () {
            const modelProvider = yield* RuntimeModelProviderService
            yield* modelProvider
              .stream(serviceInputFor(params))
              .pipe(
                Stream.runForEach((event) =>
                  Effect.suspend(() =>
                    state.closed
                      ? Effect.interrupt
                      : Effect.sync(() => next(event)),
                  ),
                ),
              )
          }).pipe(Effect.provide(definition.createRuntimeLayer(runtime)))
          const platform = await runtimePlatformLayer()
          const fiber = Effect.runFork(
            platform
              ? streamEffect.pipe(Effect.provide(platform))
              : streamEffect,
          )
          state.dispose = async () => {
            await Effect.runPromise(Fiber.interrupt(fiber))
          }
          await Effect.runPromise(Fiber.join(fiber))
          if (state.closed) return
          complete({})
          return
        }
        if (
          params.target?.kind === "processor" &&
          params.operation === "respond"
        ) {
          const method = service?.respond
          if (typeof method !== "function") {
            throw new Error(
              "Processor does not expose respond: " + params.target.providerId,
            )
          }
          complete({
            value: await method.call(service, {
              ...(params.input && typeof params.input === "object"
                ? params.input
                : {}),
              onStreamEvent: (event) => next(event),
              requestHostRpc: (input) =>
                requestStreamRpc(streamId, next, input.method, input.payload),
            }),
          })
          return
        }
        if (
          params.target?.kind === "place" &&
          (params.operation === "launch" ||
            params.operation === "launchSuccessor")
        ) {
          const { Deferred, Effect, Schema } = await import("effect")
          const {
            PlaceSampleRequestSchema,
            PlaceLaunchProtocolInputSchema,
            PlaceSampleResponseSchema,
            PlaceResourceSampleSchema,
            validatePlaceSuccessorInput,
          } = await import("@outer/services/place")
          const successor =
            params.operation === "launchSuccessor"
              ? await runEffectWithRuntimePlatform(
                  validatePlaceSuccessorInput(params.input),
                  Effect,
                )
              : undefined
          const handsOff =
            successor !== undefined &&
            typeof service?.launchSuccessor === "function"
          const method = handsOff ? service?.launchSuccessor : service?.launch
          if (typeof method !== "function") {
            throw new Error("place does not expose " + params.operation)
          }
          const input =
            successor === undefined || handsOff
              ? (successor ?? params.input)
              : { request: successor.request, payload: successor.payload }
          const resource = await runEffectWithRuntimePlatform(
            method.call(service, input),
            Effect,
          )
          const released = await runEffectWithRuntimePlatform(
            Deferred.make(),
            Effect,
          )
          let disposePromise = null
          const disposeResource = () => {
            if (disposePromise !== null) return disposePromise
            disposePromise = runEffectWithRuntimePlatform(
              resource
                .shutdown(new Error("Execution-cell host stream closed."))
                .pipe(Effect.ensuring(Deferred.succeed(released, undefined))),
              Effect,
            )
            return disposePromise
          }
          const state = activeStreams.get(streamId)
          if (!state || state.closed) {
            await disposeResource()
            throw streamClosedError(streamId)
          }
          state.dispose = disposeResource
          state.launchId = input.request.launchId
          state.resource = resource
          if (
            !Schema.toEquivalence(
              PlaceLaunchProtocolInputSchema.fields.request,
            )(
              Schema.decodeUnknownSync(
                PlaceLaunchProtocolInputSchema.fields.request,
                { onExcessProperty: "error" },
              )(resource.request),
              input.request,
            )
          ) {
            throw new Error("place substituted the immutable stream request.")
          }
          state.inputHandler = async (input) => {
            if (Schema.is(PlaceSampleRequestSchema)(input)) {
              const result = await runEffectWithRuntimePlatform(
                (Effect.isEffect(resource.sampleResources)
                  ? resource.sampleResources
                  : Effect.fail(
                      new Error("Provider has no resource observation source"),
                    )
                ).pipe(
                  Effect.flatMap(
                    Schema.decodeUnknownEffect(PlaceResourceSampleSchema),
                  ),
                  Effect.match({
                    onSuccess: (sample) => ({ kind: "sample", sample }),
                    onFailure: () => ({
                      kind: "unavailable",
                      message: "Provider resource observation is unavailable",
                    }),
                  }),
                ),
                Effect,
              )
              next(
                Schema.decodeUnknownSync(PlaceSampleResponseSchema)({
                  type: "resourceSampleResponse",
                  requestId: input.requestId,
                  result,
                }),
              )
              return
            }
            if (
              !input ||
              typeof input !== "object" ||
              input.type !== "cellFrame" ||
              !input.value ||
              typeof input.value !== "object"
            ) {
              throw new Error(
                "Execution-cell host stream requires a cellFrame input.",
              )
            }
            const value = input.value
            await runEffectWithRuntimePlatform(
              resource.channel.send({
                ...value,
                ...(typeof value.payloadBase64 === "string"
                  ? {
                      payload: Uint8Array.from(
                        Buffer.from(value.payloadBase64, "base64"),
                      ),
                    }
                  : {}),
              }),
              Effect,
            )
          }
          next(
            resource.receipt === null
              ? {
                  type: "launchReady",
                  recoveryHandle: resource.recoveryHandle ?? null,
                  workspacePathBindings: resource.workspacePathBindings ?? [],
                  environmentDigest: resource.environmentDigest,
                  placeStart: resource.placeStart,
                }
              : {
                  type: "launchReceipt",
                  value: resource.receipt,
                  recoveryHandle: resource.recoveryHandle ?? null,
                  workspacePathBindings: resource.workspacePathBindings ?? [],
                  environmentDigest: resource.environmentDigest,
                  placeStart: resource.placeStart,
                },
          )
          let outputStreamsEnding = false
          while (!state.closed) {
            let frame
            try {
              frame = await runEffectWithRuntimePlatform(
                resource.channel.receive,
                Effect,
              )
            } catch (error) {
              if (outputStreamsEnding) break
              throw error
            }
            next({
              type: "cellFrame",
              value: {
                ...frame,
                ...(frame.payload
                  ? {
                      payloadBase64: Buffer.from(frame.payload).toString(
                        "base64",
                      ),
                    }
                  : {}),
                payload: undefined,
              },
            })
            if (frame.kind !== "end" && frame.kind !== "error") continue
            if (frame.streamId === "lifecycle") break
            outputStreamsEnding = true
          }
          if (state.closed) {
            await disposeResource()
          } else {
            await runEffectWithRuntimePlatform(Deferred.await(released), Effect)
          }
          complete({ value: { receipt: resource.receipt } })
          return
        }
        const method = resolveServiceOperation(
          service,
          params.operation,
          service === definition,
        )
        if (typeof method !== "function") {
          throw new Error(
            "Plugin service stream operation is unavailable: " +
              params.operation,
          )
        }
        complete({ value: await method.call(service, params.input) })
      })
      .catch(fail)
      .finally(async () => {
        const state = activeStreams.get(streamId)
        activeStreams.delete(streamId)
        rejectStreamRpcWaiters(streamId, streamClosedError(streamId))
        try {
          await disposeActiveStream(streamId, state)
        } catch {}
      })
    return { streamId }
  }

  function deliverProviderStreamRpcResult(params) {
    const waiter = streamRpcWaiters.get(params.rpcId)
    if (!waiter) return { delivered: false }
    streamRpcWaiters.delete(params.rpcId)
    if (params.ok) {
      waiter.resolve(params.result)
      return { delivered: true }
    }
    const error = new Error(
      params.error?.message ?? "Artifact service stream RPC failed.",
    )
    error.code = params.error?.code
    error.data = params.error?.data
    waiter.reject(error)
    return { delivered: true }
  }

  async function deliverStreamInput(params) {
    const streamId = String(params.streamId ?? "")
    const state = activeStreams.get(streamId)
    if (!state || state.closed) return { delivered: false }
    if (typeof state.inputHandler !== "function") {
      throw new Error(
        "Artifact service stream does not accept host input: " + streamId,
      )
    }
    await state.inputHandler(params.input)
    return { delivered: true }
  }

  async function closeRegisteredServiceStream(params) {
    const streamId = String(params.streamId ?? "")
    const state = activeStreams.get(streamId)
    if (!state) return { closed: false }
    state.closed = true
    const error = streamClosedError(streamId)
    rejectStreamRpcWaiters(streamId, error)
    await disposeActiveStream(streamId, state)
    return { closed: true }
  }

  async function runUserAction(params) {
    const definition = plugin?.settings?.user
    const actions = Array.isArray(definition?.actions)
      ? definition.actions.filter(
          (action) => action && typeof action === "object",
        )
      : []
    const action = actions.find((candidate) => candidate.id === params.actionId)
    if (!action || typeof action.run !== "function") {
      throw new Error(
        'Plugin user action "' + String(params.actionId ?? "") + '" not found.',
      )
    }
    let userSettings = params.context?.userSettings ?? null
    let userSettingsUpdated = false
    const runtime = runtimeContext(params.context ?? {}, {
      async updateUserSettings(settings) {
        userSettings = settings ?? null
        userSettingsUpdated = true
      },
    })
    const result = await action.run(runtime, params.input ?? null)
    const record =
      result && typeof result === "object" && !Array.isArray(result)
        ? result
        : {}
    return {
      status: record.status ?? null,
      userSettingsUpdated,
      userSettings,
    }
  }

  async function runSetup(params) {
    const setup = plugin?.setup
    if (!setup || typeof setup.check !== "function") {
      throw new Error("Plugin declares no setup.")
    }
    const runtime = runtimeContext(params.context ?? {})
    const input = params.input ?? {}
    switch (params.step) {
      case "check":
        return { ready: (await setup.check(runtime)) === true }
      case "start": {
        const space = (runtime.spaces ?? []).find(
          (candidate) =>
            input.space !== undefined &&
            (candidate.spaceId === input.space ||
              candidate.spaceSlug === input.space),
        )
        const started = await setup.start(runtime, {
          redirectUri: String(input.redirectUri ?? ""),
          state: String(input.state ?? ""),
          ...(space === undefined ? {} : { space }),
        })
        if (started && typeof started.open === "string")
          return { open: started.open }
        return { done: true }
      }
      case "complete": {
        if (typeof setup.complete === "function")
          await setup.complete(runtime, { query: input.query ?? {} })
        return { ready: (await setup.check(runtime)) === true }
      }
      default:
        throw new Error(
          'Plugin setup step "' + String(params.step ?? "") + '" not found.',
        )
    }
  }

  async function runComputerSetup(params) {
    const setup = plugin?.computerSetup
    const runtime = runtimeContext(params.context ?? {})
    switch (params.step) {
      case "check":
        if (typeof setup?.check !== "function")
          throw new Error("Plugin declares no computer setup check.")
        return await setup.check(runtime)
      case "run":
        if (typeof setup?.run !== "function")
          throw new Error("Plugin declares no computer setup step.")
        await setup.run(runtime)
        return { done: true }
      case "progress":
        return typeof setup?.progress === "function"
          ? setup.progress(runtime)
          : null
      case "remove":
        if (typeof setup?.remove === "function") await setup.remove(runtime)
        return { done: true }
      default:
        throw new Error(
          'Plugin computer setup step "' +
            String(params.step ?? "") +
            '" not found.',
        )
    }
  }

  async function handleRequest(request, trustedContext = {}) {
    switch (request.method) {
      case "activate": {
        const params = request.params ?? {}
        currentConfig = params.context?.config ?? currentConfig
        if (plugin && typeof plugin.activate === "function") {
          return await plugin.activate(params.context ?? {})
        }
        await collectCapabilities(currentConfig)
        return { activated: true }
      }
      case "deactivate": {
        const params = request.params ?? {}
        for (const streamId of Array.from(activeStreams.keys())) {
          await closeRegisteredServiceStream({ streamId }).catch(
            () => undefined,
          )
        }
        for (const [rpcId, waiter] of Array.from(streamRpcWaiters.entries())) {
          streamRpcWaiters.delete(rpcId)
          waiter.reject(new Error("Plugin runtime deactivated."))
        }
        await stopAllProviderRuntimes()
        if (plugin && typeof plugin.deactivate === "function") {
          return await plugin.deactivate(params.context ?? {})
        }
        return { deactivated: true }
      }
      case "callTool":
        return await invokeTool(request)
      case "handleEvent": {
        const params = request.params ?? {}
        if (params.event?.kind === "outer.promptSections") {
          return {
            contributions:
              typeof plugin?.promptSections === "function"
                ? await plugin.promptSections({
                    ...trustedContext,
                    tools: Array.isArray(params.event.tools)
                      ? params.event.tools.filter(
                          (tool) => typeof tool === "string",
                        )
                      : [],
                  })
                : [],
          }
        }
        if (params.event?.kind === "outer.prepareExecutionSurface") {
          return await prepareExecutionSurface(
            params.event,
            params.context ?? {},
          )
        }
        if (
          params.event?.kind === "outer.tool_call.before" ||
          params.event?.kind === "outer.tool_call.after"
        ) {
          const phase =
            params.event.kind === "outer.tool_call.before" ? "before" : "after"
          const hook = plugin?.toolCallHooks?.[phase]
          if (typeof hook !== "function")
            throw new Error(
              "Plugin " +
                String(plugin?.id ?? "") +
                " has no " +
                phase +
                " tool-call hook.",
            )
          return (
            (await hook(params.event.call, params.event.options ?? {})) ?? {
              kind: "unchanged",
            }
          )
        }
        if (params.event?.kind === "outer.declare") {
          return {
            declarations:
              plugin && typeof plugin.declare === "function"
                ? await plugin.declare(params.event.space)
                : [],
          }
        }
        if (plugin && typeof plugin.handleEvent === "function") {
          return await plugin.handleEvent(params.event, params.context ?? {})
        }
        return { handled: false }
      }
      case "resolveProvider": {
        const params = request.params ?? {}
        const { definition, runtime } = await resolveRegisteredService(
          params.target,
          params.context ?? {},
        )
        const started = await ensureStartedRegisteredProvider(
          params.target,
          definition,
          runtime,
        )
        const output = {}
        for (const key of Object.keys(definition)) {
          if (typeof definition[key] !== "function")
            output[key] = definition[key]
        }
        if (started) output.started = true
        return output
      }
      case "callProviderOperation":
        return await callRegisteredService(request.params ?? {})
      case "openProviderStream":
        return await openRegisteredServiceStream(request.params ?? {})
      case "providerStreamRpcResult":
        return deliverProviderStreamRpcResult(request.params ?? {})
      case "providerStreamInput":
        return await deliverStreamInput(request.params ?? {})
      case "closeProviderStream":
        return await closeRegisteredServiceStream(request.params ?? {})
      case "disposeProvider":
        return {
          disposed: await stopProviderRuntime(
            providerRuntimeKey(request.params?.target),
          ),
        }
      case "configure": {
        const params = request.params ?? {}
        currentConfig = params.settings ?? null
        if (plugin && typeof plugin.configure === "function") {
          return await plugin.configure(params.settings ?? {})
        }
        return { configured: true }
      }
      case "runUserAction":
        return await runUserAction(request.params ?? {})
      case "setup":
        return await runSetup(request.params ?? {})
      case "computerSetup":
        return await runComputerSetup(request.params ?? {})
      case "status":
        return { status: "running" }
      default:
        throw new Error("Unknown plugin protocol method: " + request.method)
    }
  }

  let shuttingDown = false

  async function shutdownPluginRuntime(reason) {
    if (shuttingDown) return
    shuttingDown = true
    for (const [streamId, state] of Array.from(activeStreams.entries())) {
      state.closed = true
      activeStreams.delete(streamId)
      rejectStreamRpcWaiters(streamId, streamClosedError(streamId))
      try {
        await disposeActiveStream(streamId, state)
      } catch {}
    }
    await stopAllProviderRuntimes()
    if (plugin && typeof plugin.deactivate === "function") {
      await plugin.deactivate({ reason })
    }
  }

  return {
    protocolVersion: PROTOCOL_VERSION,
    capabilities: protocolCapabilities,
    handleRequest,
    shutdown: shutdownPluginRuntime,
  }
}
