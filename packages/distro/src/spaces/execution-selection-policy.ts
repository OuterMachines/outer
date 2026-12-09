import {
  SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
  type CommittedExecutionSelection,
  type ExecutionSelectionFallback,
  type ExecutionSelectionTuple,
  SPACE_EXECUTION_CATALOG_SCHEMA_VERSION,
  type SpaceExecutionCatalog,
  type SpaceExecutionCatalogEntry,
  type SpaceExecutionDefaults,
  spaceExecutionRefusal,
} from "@outer/gate/contracts/execution-selection"
import { isAccountSpaceId } from "@outer/gate/contracts/space-rules"
import { sealExecutionCatalog } from "@outer/services/effort/execution-selection"
import { Data, Effect } from "effect"
import { canonicalProcessorSourceArtifactFingerprint } from "#outer/task/invocation/runtime/processor-discovery"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

export class SpaceExecutionSelectionPolicyError extends Data.TaggedError(
  "SpaceExecutionSelectionPolicyError",
)<{
  readonly message: string
}> {}

export function executionDefaultsLimitedTo(
  defaults: SpaceExecutionDefaults | undefined,
  processorIds: ReadonlyArray<string>,
): SpaceExecutionDefaults {
  const { default: named, ...rest } = defaults ?? {
    schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
    processorSelection: { mode: "all" as const },
  }
  return {
    ...rest,
    processorSelection: { mode: "selected", processorIds: [...processorIds] },
    ...(named !== undefined && processorIds.includes(named.processorId)
      ? { default: named }
      : {}),
  }
}

export function followsSpaceDefault(task: {
  readonly declaration?: object | undefined
  readonly executionSelection: { readonly source: string }
}) {
  return (
    task.declaration !== undefined &&
    (task.executionSelection.source === "default" ||
      task.executionSelection.source === "default_fallback")
  )
}

export type ExecutionSelectionChoice = {
  readonly selection: ExecutionSelectionTuple
  readonly fallback?: ExecutionSelectionFallback
}

export function committedChoice(
  committed: CommittedExecutionSelection,
  choice: ExecutionSelectionChoice,
): CommittedExecutionSelection {
  const { fallback: _passedOver, ...kept } = committed
  return choice.fallback === undefined
    ? {
        ...kept,
        source: kept.source === "default_fallback" ? "default" : kept.source,
        selection: choice.selection,
      }
    : {
        ...kept,
        source: "default_fallback",
        selection: choice.selection,
        fallback: choice.fallback,
      }
}

export function executionDefaultsWithPersonal(
  defaults: SpaceExecutionDefaults | undefined,
  personal: ExecutionSelectionTuple | undefined,
): SpaceExecutionDefaults | undefined {
  if (personal === undefined || defaults?.default !== undefined) return defaults
  const base = defaults ?? {
    schemaVersion: SPACE_EXECUTION_DEFAULTS_SCHEMA_VERSION,
    processorSelection: { mode: "all" as const },
  }
  return spaceExecutionRefusal(base, personal) === undefined
    ? { ...base, default: personal }
    : defaults
}

const restrictedCatalogEntries = new WeakMap<
  object,
  Map<string, SpaceExecutionCatalog["entries"]>
>()

function catalogEntriesRestrictedTo(
  entries: SpaceExecutionCatalog["entries"],
  eligibleProcessorIds: ReadonlySet<string>,
) {
  const key = [...eligibleProcessorIds].sort().join("\u0000")
  const held =
    restrictedCatalogEntries.get(entries) ??
    new Map<string, SpaceExecutionCatalog["entries"]>()
  const known = held.get(key)
  if (known !== undefined) return known
  const restricted = entries.map((entry) => {
    const eligible =
      entry.eligible && eligibleProcessorIds.has(entry.execution.processorId)
    return eligible === entry.eligible ? entry : { ...entry, eligible }
  })
  const kept = restricted.every((entry, index) => entry === entries[index])
    ? entries
    : restricted
  held.set(key, kept)
  restrictedCatalogEntries.set(entries, held)
  return kept
}

export function processorsUnpinnedInSpace(input: {
  readonly spaceId: string
  readonly rules: { readonly plugins: ReadonlyArray<{ readonly id: string }> }
  readonly processors: ReadonlyArray<{
    readonly processorId: string
    readonly pluginId: string
  }>
}): ReadonlySet<string> {
  if (isAccountSpaceId(input.spaceId)) return new Set()
  const pinned = new Set(input.rules.plugins.map((pin) => pin.id))
  return new Set(
    input.processors
      .filter((processor) => !pinned.has(processor.pluginId))
      .map((processor) => processor.processorId),
  )
}

export function restrictSpaceExecutionCatalog(input: {
  readonly catalog: SpaceExecutionCatalog
  readonly eligibleProcessorIds: ReadonlySet<string>
}) {
  const { digest: _digest, ...content } = input.catalog
  return sealExecutionCatalog({
    ...content,
    entries: catalogEntriesRestrictedTo(
      content.entries,
      input.eligibleProcessorIds,
    ),
  })
}

export function captureSpaceExecutionCatalog(input: {
  readonly spaceId: string
  readonly rulesVersionId: string
  readonly runtimeContext: Pick<
    SpaceRuntimeContext,
    "key" | "processors" | "internalModelCatalog"
  >
}) {
  return Effect.gen(function* () {
    const processors = new Map<string, string>()
    for (const processor of input.runtimeContext.processors) {
      if (processors.has(processor.processorId))
        return yield* new SpaceExecutionSelectionPolicyError({
          message: `Processor ${processor.processorId} has ambiguous captured runtime sources.`,
        })
      const fingerprint = yield* Effect.try({
        try: () =>
          canonicalProcessorSourceArtifactFingerprint(
            processor.source.artifactFingerprint,
          ),
        catch: () =>
          new SpaceExecutionSelectionPolicyError({
            message: `Processor ${processor.processorId} has no verified captured source fingerprint.`,
          }),
      })
      processors.set(processor.processorId, fingerprint)
    }
    const catalog = yield* sealExecutionCatalog({
      schemaVersion: SPACE_EXECUTION_CATALOG_SCHEMA_VERSION,
      spaceId: input.spaceId,
      rulesVersionId: input.rulesVersionId,
      revision: input.runtimeContext.key.runtimeGraphRevision.fingerprint,
      entries: yield* capturedCatalogEntries({
        executionModels:
          input.runtimeContext.internalModelCatalog.executionModels,
        processors,
      }),
    })
    return catalog
  })
}

type CapturedExecutionModels =
  SpaceRuntimeContext["internalModelCatalog"]["executionModels"]

const capturedEntries = new WeakMap<
  CapturedExecutionModels,
  Map<string, ReadonlyArray<SpaceExecutionCatalogEntry>>
>()

function capturedCatalogEntries(input: {
  readonly executionModels: CapturedExecutionModels
  readonly processors: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const key = JSON.stringify([...input.processors])
    const held = capturedEntries.get(input.executionModels) ?? new Map()
    capturedEntries.set(input.executionModels, held)
    const known = held.get(key)
    if (known !== undefined) return known
    const entries: Array<SpaceExecutionCatalogEntry> = []
    for (const model of input.executionModels) {
      const processorVersion = input.processors.get(model.processorId)
      const modelId = model.modelId ?? model.nativeModelId
      if (processorVersion === undefined || modelId === undefined)
        return yield* new SpaceExecutionSelectionPolicyError({
          message: `Captured model route ${model.routeId} has no exact Processor artifact or model identity.`,
        })
      const reasoning = [
        { kind: "omit" as const },
        ...model.variants.map((value) => ({ kind: "set" as const, value })),
      ]
      const speeds = [
        { kind: "standard" as const },
        ...model.speedTiers.map((serviceTierId) => ({
          kind: "service_tier" as const,
          serviceTierId,
        })),
      ]
      for (const directive of reasoning) {
        for (const speed of speeds) {
          const entry: SpaceExecutionCatalogEntry = {
            execution: {
              processorId: model.processorId,
              modelRouteRef: model.modelRouteRef,
              reasoning: directive,
              speed,
            },
            processorVersion,
            modelId,
            eligible: model.availability === "available",
          }
          if (model.listPrice !== undefined)
            Object.assign(entry, { listPrice: model.listPrice })
          if (model.permissionOnly)
            Object.assign(entry, { permissionOnly: true })
          if (model.processorLiveCall) Object.assign(entry, { liveCall: true })
          entries.push(entry)
        }
      }
    }
    held.set(key, entries)
    return entries
  })
}
