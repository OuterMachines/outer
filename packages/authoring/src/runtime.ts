import * as Arr from "effect/Array"
import * as Predicate from "effect/Predicate"

import {
  OUTER_PLUGIN_DEFINITION_MARKER,
  OUTER_PLUGIN_DEFINITION_VERSION,
  type OuterPluginDefinition,
  type AuthoringValue,
  type PluginProtocolRef,
  type PluginProviderCapability,
  type PluginProviderDefinition,
  type ServiceComposerSourceDefinition,
} from "./types.js"

export {
  createEmptyRuntimeToolContext,
  executeRuntimeTool,
  PluginAuthoringError,
  type PluginAuthoringErrorCode,
  type PluginAuthoringErrorInput,
  type PluginAuthoringLogRecord,
  type PluginAuthoringResult,
  parseJsonWithSchema,
  parseJsonWithSchemaEffect,
  parsePluginSettings,
  parsePluginSettingsEffect,
  pluginAuthoringError,
  pluginAuthoringErrorToLog,
  pluginAuthoringErrorToResult,
  runtimeToolContextFromInvocation,
} from "./author-utils.js"

function isAuthoringRecord(
  value: AuthoringValue,
): value is Record<string, AuthoringValue> {
  return Predicate.isObject(value) && !Array.isArray(value)
}

function authoringRecord(
  value: AuthoringValue,
): Record<string, AuthoringValue> {
  return isAuthoringRecord(value) ? value : {}
}

export function isPluginDefinition(
  value: AuthoringValue,
): value is OuterPluginDefinition {
  if (!value || !Predicate.isObject(value)) return false
  const candidate = authoringRecord(value)
  return (
    candidate[OUTER_PLUGIN_DEFINITION_MARKER] ===
      OUTER_PLUGIN_DEFINITION_VERSION &&
    Predicate.isString(candidate.id) &&
    (Predicate.isString(candidate.displayName) ||
      Predicate.isString(candidate.name)) &&
    Predicate.isString(candidate.description)
  )
}

type AuthoredOnlyProviderInput = {
  readonly tools?: AuthoringValue
  readonly runtimeMetadata?: AuthoringValue
  readonly workingWords?: AuthoringValue
  readonly workingWordsMode?: AuthoringValue
  readonly composerSources?: ReadonlyArray<ServiceComposerSourceDefinition>
  readonly taskTrees?: AuthoringValue
  readonly skills?: AuthoringValue
  readonly subagents?: AuthoringValue
  readonly instructionContributions?: AuthoringValue
}

type OuterProviderDefinitionInput = Omit<
  PluginProviderDefinition,
  "providerId" | "scope"
> &
  AuthoredOnlyProviderInput & {
    readonly providerId?: string
    readonly id?: string
    scope?: PluginProviderDefinition["scope"]
  }

type ConsumedProviderKey = keyof AuthoredOnlyProviderInput | "capabilities"

type MadeProviderDefinition = PluginProviderDefinition & {
  readonly runtimeMetadata: Record<string, AuthoringValue>
}

function providerMetadataFields(input: Record<string, AuthoringValue>) {
  const metadata: Record<string, AuthoringValue> = {}
  for (const key of [
    "runtimeMetadata",
    "workingWords",
    "workingWordsMode",
    "taskTrees",
    "skills",
  ]) {
    if (input[key] === undefined) continue
    if (key === "runtimeMetadata") {
      const runtimeMetadata =
        input.runtimeMetadata &&
        Predicate.isObject(input.runtimeMetadata) &&
        !Array.isArray(input.runtimeMetadata)
          ? { ...authoringRecord(input.runtimeMetadata) }
          : {}
      delete runtimeMetadata.runnerProviderRuntime
      if (Object.keys(runtimeMetadata).length > 0) {
        metadata.runtimeMetadata = runtimeMetadata
      }
      continue
    }
    metadata[key] = input[key]
  }
  return metadata
}

function providerRunnerRuntimeMetadata(
  input: Record<string, AuthoringValue>,
): false | Record<string, true> {
  const metadata: Record<string, true> = {}
  if (Predicate.isFunction(input.registerHooks)) {
    metadata.hooks = true
  }
  return Object.keys(metadata).length > 0 ? metadata : false
}

function providerRuntimeMetadata(input: {
  readonly runtimeMetadata?: AuthoringValue
  readonly runnerProviderRuntime: false | Record<string, true>
}) {
  const metadata =
    input.runtimeMetadata &&
    Predicate.isObject(input.runtimeMetadata) &&
    !Array.isArray(input.runtimeMetadata)
      ? { ...authoringRecord(input.runtimeMetadata) }
      : {}
  metadata.runnerProviderRuntime = input.runnerProviderRuntime
  return metadata
}

function providerCapabilitiesFromInput(input: {
  readonly providerId: string
  readonly scope: PluginProviderDefinition["scope"]
  readonly protocol?: PluginProtocolRef
  readonly storage?: PluginProviderDefinition["storage"]
  readonly composerSources?: ReadonlyArray<ServiceComposerSourceDefinition>
  readonly provided?: AuthoringValue
}): PluginProviderCapability[] {
  const source =
    input.provided && Predicate.isObject(input.provided)
      ? authoringRecord(input.provided)
      : {}
  const capabilities: PluginProviderCapability[] = []
  const composerSources = Arr.isArray(input.composerSources)
    ? input.composerSources.filter(isAuthoringRecord)
    : []
  for (const composerSource of composerSources) {
    const sourceId =
      Predicate.isString(composerSource.sourceId) &&
      composerSource.sourceId.trim()
        ? composerSource.sourceId.trim()
        : null
    if (!sourceId) continue
    capabilities.push({
      ...composerSource,
      type: "composer_source",
      id: sourceId,
      sourceId,
      providerId: input.providerId,
    })
  }
  const metadata = providerMetadataFields(source)
  if (Object.keys(metadata).length > 0) {
    capabilities.push({ type: "metadata", metadata })
  }
  return capabilities
}

function makeProvider<T extends OuterProviderDefinitionInput>(
  input: T,
): Omit<T, ConsumedProviderKey> & MadeProviderDefinition {
  const scope: PluginProviderDefinition["scope"] = input.scope ?? "user"
  const providerId =
    Predicate.isString(input.providerId) && input.providerId.trim()
      ? input.providerId.trim()
      : Predicate.isString(input.id) && input.id.trim()
        ? input.id.trim()
        : ""
  if (!providerId) {
    throw new TypeError("Provider id is required")
  }
  const source = authoringRecord(input)
  if (Array.isArray(source.provides)) {
    throw new TypeError(
      "Provider.make() accepts capabilities, not retired provides facets",
    )
  }
  if (
    source.agents !== undefined ||
    source.subagents !== undefined ||
    source.roles !== undefined
  ) {
    throw new TypeError(
      "Provider.make() does not accept retired agents, subagents, or roles. Declare executable processors, instructions, callables, and spaces instead.",
    )
  }
  const {
    tools: _tools,
    runtimeMetadata: _runtimeMetadata,
    workingWords: _workingWords,
    workingWordsMode: _workingWordsMode,
    composerSources,
    taskTrees: _roots,
    skills: _skills,
    subagents: _subagents,
    capabilities: _capabilities,
    instructionContributions: _instructionContributions,
    ...definition
  } = input
  const runtimeMetadata = providerRuntimeMetadata({
    runtimeMetadata: _runtimeMetadata,
    runnerProviderRuntime: providerRunnerRuntimeMetadata(source),
  })
  const providedSource = {
    ...source,
    runtimeMetadata,
  }
  const provider: MadeProviderDefinition = {
    providerId,
    id: input.id ?? providerId,
    runtimeMetadata,
    spaceImport: input.spaceImport ?? true,
    scope,
    label: input.label ?? input.displayName ?? providerId,
    displayName: input.displayName ?? input.label ?? providerId,
    description: input.description ?? input.label ?? providerId,
    capabilities: input.capabilities
      ? [...input.capabilities]
      : providerCapabilitiesFromInput({
          providerId,
          scope,
          protocol: input.protocol,
          storage: input.storage,
          composerSources,
          provided: providedSource,
        }),
  }
  return { ...definition, ...provider }
}

export function isProviderDefinition(
  value: AuthoringValue,
): value is PluginProviderDefinition {
  if (!value || !Predicate.isObject(value)) return false
  const candidate = authoringRecord(value)
  return (
    Predicate.isString(candidate.providerId) &&
    (candidate.scope === "user" ||
      candidate.scope === "gateway" ||
      candidate.scope === "space" ||
      candidate.scope === "run")
  )
}

export const Provider = {
  make: makeProvider,
  is: isProviderDefinition,
} as const
