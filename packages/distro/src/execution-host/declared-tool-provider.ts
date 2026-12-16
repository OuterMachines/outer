import { personRef } from "@outer/gate/contracts/context-identity"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { leadDigest } from "@outer/gate/contracts/lead"
import {
  type ManagedMcpToolDescriptor,
  type ServiceExecutionPolicy,
  ServiceExecutionPolicySchema,
  type ToolExecutionPolicy,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Array as Arr, Effect, Schema, type Types } from "effect"
import { transcriptionProcessing } from "#outer/apps/services/computer-transcription"
import { spaceRulesForSpace } from "#outer/spaces/space-rules"
import {
  listDictationServices,
  resolveSelectedDictation,
} from "#outer/apps/services/dictation-selection"
import {
  dictationStateOf,
  spaceAgentDictation,
} from "#outer/apps/services/dictation-service"
import {
  imageStateOf,
  listImageServices,
  resolveSelectedImageService,
  spaceAgentImages,
} from "#outer/apps/services/image-selection"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { sourcePinnedInSpace } from "#outer/plugins/plugin-scope"
import {
  type GatewayPluginRuntimeSource,
  metadataString,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import type { SpaceRulesView } from "#outer/spaces/space-rules"

type ToolPolicy = NonNullable<ManagedMcpToolDescriptor["execution"]>
type Scope = { readonly spaceId: string; readonly personId: string }

const denied = () =>
  jobFailure(
    "denied",
    "The Space's selected service is unavailable or its authorization changed. Check that service before starting a new job.",
  )
const conflict = () =>
  jobFailure(
    "unsupported",
    "This tool and its selected service cannot run together under the current placement, data and network requirements.",
  )

function serviceSelection(
  scope: Scope,
  type: NonNullable<ToolPolicy["provider"]>,
  sources: readonly GatewayPluginRuntimeSource[],
) {
  return Effect.gen(function* () {
    const input = {
      personId: scope.personId,
      catalog: { spaceId: scope.spaceId, sources },
    }
    if (type === "image_service") {
      const { agentId, images } = yield* spaceAgentImages(scope)
      const state = imageStateOf(images)
      const selected = resolveSelectedImageService({
        state,
        services: yield* listImageServices(input),
      })
      if (
        !selected ||
        (images?.model !== undefined &&
          selected.models?.some(({ modelId }) => modelId === images.model) ===
            false) ||
        (state.selectionMode === "selected" &&
          state.service !== selected.imageServiceId)
      )
        return yield* Effect.fail(denied())
      return {
        agentId,
        choice: state.service,
        id: selected.imageServiceId,
        model: images?.model ?? selected.defaultModel,
        pluginId: selected.pluginId,
      }
    }
    const { agentId, dictation } = yield* spaceAgentDictation(scope)
    const state = dictationStateOf(dictation)
    if (state.selectionMode !== "selected") return yield* Effect.fail(denied())
    const selectedModel =
      (yield* spaceRulesForSpace(scope.spaceId))?.file.dictation?.model ??
      dictation?.model
    const selected = resolveSelectedDictation({
      state,
      services: yield* listDictationServices(input),
    })
    if (
      !selected?.transcriptionServiceId ||
      (selectedModel !== undefined &&
        !selected.models?.some(({ modelId }) => modelId === selectedModel)) ||
      state.service !== selected.dictationServiceId
    )
      return yield* Effect.fail(denied())
    return {
      agentId,
      choice: state.service,
      id: selected.transcriptionServiceId,
      pluginId: selected.pluginId,
      model: selectedModel ?? selected.defaultModel,
      dictation: selected.dictationServiceId,
    }
  })
}

function combinedRequirements(tool: ToolPolicy, service: ToolExecutionPolicy) {
  const first = tool.require ?? {}
  const second = service.require ?? {}
  const hard = [
    "providerId",
    "profileId",
    "guestOperatingSystem",
    "guestArchitecture",
    "workspaceIsolationOwner",
  ] as const
  if (
    hard.some(
      (name) =>
        first[name] !== undefined &&
        second[name] !== undefined &&
        first[name] !== second[name],
    )
  )
    return undefined
  const accelerator = first.accelerator ?? second.accelerator
  if (
    first.accelerator &&
    second.accelerator &&
    first.accelerator.device !== second.accelerator.device
  )
    return undefined
  const minMemory = Math.max(
    first.accelerator?.minimumMemoryBytes ?? 0,
    second.accelerator?.minimumMemoryBytes ?? 0,
  )
  const unique = (field: "devices" | "tools" | "brokers") =>
    [...new Set([...(first[field] ?? []), ...(second[field] ?? [])])].sort()
  const packs = new Map<
    string,
    NonNullable<typeof first.runtimePacks>[number]
  >()
  for (const pack of [
    ...(first.runtimePacks ?? []),
    ...(second.runtimePacks ?? []),
  ]) {
    const key = pack.packId + "\0" + pack.entrypoint
    const prior = packs.get(key)
    if (prior && canonicalJson(prior) !== canonicalJson(pack)) return undefined
    packs.set(key, pack)
  }
  const requirements: Types.Mutable<
    NonNullable<ToolExecutionPolicy["require"]>
  > = {
    ...first,
    ...second,
  }
  if (accelerator)
    requirements.accelerator = minMemory
      ? { ...accelerator, minimumMemoryBytes: minMemory }
      : accelerator
  if (first.devices || second.devices) requirements.devices = unique("devices")
  if (first.tools || second.tools) requirements.tools = unique("tools")
  if (first.brokers || second.brokers) requirements.brokers = unique("brokers")
  const ordered = [...packs.keys()].sort().map((key) => packs.get(key)!)
  if (Arr.isArrayNonEmpty(ordered)) requirements.runtimePacks = ordered
  return requirements
}

function intersect(tool: ToolPolicy, service: ServiceExecutionPolicy) {
  return Effect.gen(function* () {
    if (
      tool.mode !== service.mode ||
      (tool.residency === "external") !== (service.residency === "external") ||
      tool.network !== service.network
    )
      return yield* Effect.fail(conflict())
    const requirements = combinedRequirements(tool, service)
    if (!requirements) return yield* Effect.fail(conflict())
    const cpuMillis = Math.max(
      tool.resources?.cpuMillis ?? 0,
      service.resources?.cpuMillis ?? 0,
    )
    const memoryBytes = Math.max(
      tool.resources?.memoryBytes ?? 0,
      service.resources?.memoryBytes ?? 0,
    )
    const merged: Types.Mutable<ServiceExecutionPolicy> = {
      ...service,
      residency: tool.residency === "local" ? "local" : service.residency,
      require: requirements,
    }
    if (tool.prefer || service.prefer)
      merged.prefer = { ...tool.prefer, ...service.prefer }
    if (cpuMillis || memoryBytes)
      merged.resources = {
        ...(cpuMillis && { cpuMillis }),
        ...(memoryBytes && { memoryBytes }),
      }
    const policy = yield* Schema.decodeUnknownEffect(
      ServiceExecutionPolicySchema,
    )(merged).pipe(Effect.mapError(conflict))
    return { ...tool, ...policy }
  })
}

export function selectedToolProvider(
  scope: Scope,
  tool: ToolPolicy,
  sources: readonly GatewayPluginRuntimeSource[],
  pins: SpaceRulesView["file"]["plugins"],
) {
  return Effect.gen(function* () {
    const type = tool.provider
    if (!type) return undefined
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceIdSchema)(
      scope.spaceId,
    ).pipe(Effect.mapError(denied))
    const selection = yield* serviceSelection(scope, type, sources)
    const key =
      type === "image_service" ? "imageServiceId" : "transcriptionServiceId"
    const choices = sources.flatMap((source) =>
      sourceProviderCapabilities(source, type)
        .filter((record) => metadataString(record[key]) === selection.id)
        .map((record) => ({ source, record })),
    )
    const choice = choices[0]
    if (!choice || choices.length !== 1) return yield* Effect.fail(denied())
    const { record, source } = choice
    const providerId = metadataString(record.providerId)
    const pin = pins.find((entry) => entry.id === source.pluginId)
    if (
      !providerId ||
      !source.artifactFingerprint ||
      !pin ||
      pin.providers?.[providerId] === false ||
      !sourcePinnedInSpace(source, spaceId) ||
      source.pluginId !== selection.pluginId
    )
      return yield* Effect.fail(denied())
    if ("dictation" in selection) {
      const declarations = sourceProviderCapabilities(
        source,
        "dictation_service",
      ).filter(
        (entry) =>
          metadataString(entry.dictationServiceId) === selection.dictation,
      )
      const declaration = declarations[0]
      const owner = declaration && metadataString(declaration.providerId)
      if (
        transcriptionProcessing(record) !== "file" ||
        !owner ||
        declarations.length !== 1 ||
        pin.providers?.[owner] === false ||
        metadataString(declaration.transcriptionServiceId) !== selection.id
      )
        return yield* Effect.fail(denied())
    }
    const service = yield* Schema.decodeUnknownEffect(
      ServiceExecutionPolicySchema,
      { onExcessProperty: "error" },
    )(record.execution).pipe(Effect.mapError(conflict))
    const policy = yield* intersect(tool, service)
    const resource = {
      schemaVersion: "outer.resource-ref.v1",
      kind: "service",
      owner: personRef(scope.personId),
      providerId,
      id: selection.id,
    } as const
    const binding = {
      resource,
      spaceId,
      bindingRevision: leadDigest(canonicalJson([spaceId, type, selection])),
      grantRevision: leadDigest(
        canonicalJson([
          resource,
          source.pluginId,
          source.artifactFingerprint,
          service,
        ]),
      ),
    }
    return { source, policy, binding, model: selection.model }
  })
}
