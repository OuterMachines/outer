import { renamedDynamicAddress } from "#outer/apps/dynamic-tool-identity"
import {
  SpaceCallableInventorySchema,
  type AdvertisedCallable,
  type CallableInventoryBlocker,
  type SpaceCallableAdmissionPolicy,
  type SpaceCallableInventoryEntry,
  type SpaceCallableInventoryProcessor,
  type SpaceCallableInventorySource,
  type CallableSourceActivation,
  callableAdmissionExposure,
  defaultToolExposure,
  mcpToolAnnotations,
  SPACE_CALLABLE_INVENTORY_SCHEMA_VERSION,
} from "@outer/gate/contracts/callable-admission"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import { Effect, Schema } from "effect"
import { instantiateCallableAdmissionPolicy } from "#outer/spaces/published-callable-admission"

export type AdministrativeCallableAdvertisement = {
  readonly callable: AdvertisedCallable
  readonly name: string | null
  readonly description: string | null
  readonly available: boolean
  readonly blockers: ReadonlyArray<CallableInventoryBlocker>
}

type AdministrativeProcessorAdvertisement = {
  readonly processorId: string
  readonly displayName: string
  readonly revision: string | null
  readonly available: boolean
  readonly nativeManifestDigest: string | null
}

export type AdministrativeCallableSource = Omit<
  SpaceCallableInventorySource,
  "activation"
>

function callableSourceActivation(input: {
  readonly source: AdministrativeCallableSource
  readonly policy: SpaceCallableAdmissionPolicy
}): CallableSourceActivation {
  const admittedGeneration =
    input.policy.seededSources.find(
      (seed) => sourceKey(seed) === sourceKey(input.source.source),
    )?.revision ?? null
  const advertisedGeneration = input.source.advertised
    ? input.source.source.revision
    : null
  return {
    admittedGeneration,
    advertisedGeneration,
    status:
      input.source.availability !== "available" || advertisedGeneration === null
        ? "unavailable"
        : admittedGeneration === null
          ? "inactive"
          : "active",
  }
}

function sourceKey(source: {
  readonly group: string
  readonly sourceId: string
}) {
  return `${source.group}:${source.sourceId}`
}

export function projectAdministrativeCallableInventory(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly policy: SpaceCallableAdmissionPolicy
  readonly sources: ReadonlyArray<AdministrativeCallableSource>
  readonly advertised: ReadonlyArray<AdministrativeCallableAdvertisement>
  readonly processors: ReadonlyArray<AdministrativeProcessorAdvertisement>
  readonly codeMode: boolean
}) {
  return Effect.gen(function* () {
    const policy = instantiateCallableAdmissionPolicy(input)
    const sources = new Map(
      input.sources.map((source) => [sourceKey(source.source), source]),
    )
    for (const seed of policy.seededSources) {
      const key = sourceKey(seed)
      if (sources.has(key)) continue
      sources.set(key, {
        source: {
          group: seed.group,
          sourceId: seed.sourceId,
          revision: seed.revision,
        },
        metadata: seed.metadata ?? {
          displayName: seed.sourceId,
          version: null,
          packageId: seed.group === "package" ? seed.sourceId : null,
          processorId:
            seed.group === "processor_native" ||
            seed.group === "processor_authored"
              ? seed.sourceId
              : null,
          nativeManifestDigest: null,
        },
        advertised: false,
        availability: seed.group === "app" ? "disconnected" : "removed",
      })
    }
    const advertisements = new Map<
      string,
      AdministrativeCallableAdvertisement
    >()
    for (const advertisement of input.advertised) {
      if (advertisements.has(advertisement.callable.address))
        return yield* Effect.fail(
          new Error(
            `Administrative callable address collision: ${advertisement.callable.address}`,
          ),
        )
      advertisements.set(advertisement.callable.address, advertisement)
    }
    const admissionByAddress = new Map(
      policy.entries.map((entry) => [entry.address, entry]),
    )
    const addresses = new Set([
      ...advertisements.keys(),
      ...admissionByAddress.keys(),
    ])
    const entries: Array<SpaceCallableInventoryEntry> = []
    for (const address of addresses) {
      const advertisement = advertisements.get(address)
      const admitted = admissionByAddress.get(address)
      if (!advertisement && admitted && renamedDynamicAddress(admitted))
        continue
      const callable = advertisement?.callable ?? admitted
      if (!callable) continue
      const source = sources.get(sourceKey(callable.source))
      const blockers = new Set<CallableInventoryBlocker>(
        advertisement?.blockers ?? [],
      )
      if (admitted?.exposure === "off") blockers.add("disabled")
      if (admitted?.stale) blockers.add("changed")
      if (source?.availability !== "available")
        blockers.add(
          source?.availability === "disabled"
            ? "source_disabled"
            : source?.availability === "disconnected"
              ? "source_disconnected"
              : source?.availability === "unavailable"
                ? "source_unavailable"
                : "source_removed",
        )
      if (!advertisement)
        blockers.add(
          source?.availability === "disconnected"
            ? "source_disconnected"
            : "source_unavailable",
        )
      const processorId =
        callable.source.group === "processor_native" ||
        callable.source.group === "processor_authored"
          ? callable.source.sourceId
          : null
      const available =
        advertisement?.available === true &&
        source?.availability === "available"
      entries.push({
        address,
        name: advertisement?.name ?? null,
        displayName: callable.displayName,
        description: advertisement?.description ?? null,
        source: callable.source,
        admittedSource: admitted?.source ?? null,
        fingerprint: callable.fingerprint,
        admittedFingerprint: admitted?.fingerprint ?? null,
        exposure: admitted
          ? callableAdmissionExposure({
              entry: admitted,
              codeMode: input.codeMode,
            })
          : defaultToolExposure({
              group: callable.source.group,
              address,
              codeMode: input.codeMode,
            }),
        advertised: advertisement !== undefined,
        available,
        effective: available && blockers.size === 0,
        required: callable.required,
        annotations:
          advertisement?.callable.annotations ?? mcpToolAnnotations(undefined),
        processorId,
        blockers: [...blockers].sort(),
      })
    }
    const processorAdvertisements = new Map(
      input.processors.map((processor) => [processor.processorId, processor]),
    )
    for (const source of sources.values()) {
      const processorId = source.metadata.processorId
      if (processorId === null || processorAdvertisements.has(processorId))
        continue
      processorAdvertisements.set(processorId, {
        processorId,
        displayName: processorId,
        revision: source.source.revision,
        available: false,
        nativeManifestDigest: source.metadata.nativeManifestDigest,
      })
    }
    const processors: Array<SpaceCallableInventoryProcessor> = []
    for (const processor of processorAdvertisements.values()) {
      const rejectedRequiredTools = entries
        .filter(
          (entry) =>
            entry.processorId === processor.processorId &&
            entry.advertised &&
            entry.required &&
            !entry.effective,
        )
        .map((entry) => entry.address)
        .sort()
      const blockers: Array<CallableInventoryBlocker> = []
      if (!processor.available) blockers.push("processor_unavailable")
      if (processor.nativeManifestDigest === null)
        blockers.push("native_manifest_unverified")
      if (rejectedRequiredTools.length > 0)
        blockers.push("required_tool_rejected")
      processors.push({
        ...processor,
        eligible: blockers.length === 0,
        rejectedRequiredTools,
        blockers,
      })
    }
    const byProcessor = new Map(
      processors.map((processor) => [processor.processorId, processor]),
    )
    const effectiveEntries = entries
      .map((entry) => {
        const processor =
          entry.processorId === null
            ? undefined
            : byProcessor.get(entry.processorId)
        if (!processor || processor.eligible) return entry
        return {
          ...entry,
          effective: false,
          blockers: [
            ...new Set([...entry.blockers, ...processor.blockers]),
          ].sort(),
        }
      })
      .sort((left, right) => left.address.localeCompare(right.address))
    const content = {
      schemaVersion: SPACE_CALLABLE_INVENTORY_SCHEMA_VERSION,
      admissionRevision: policy.revision,
      sources: [...sources.values()]
        .map((source) => ({
          ...source,
          activation: callableSourceActivation({ source, policy }),
        }))
        .sort((left, right) =>
          sourceKey(left.source).localeCompare(sourceKey(right.source)),
        ),
      entries: effectiveEntries,
      processors: processors.sort((left, right) =>
        left.processorId.localeCompare(right.processorId),
      ),
    }
    return yield* Schema.decodeUnknownEffect(SpaceCallableInventorySchema)({
      ...content,
      revision: yield* executionSelectionContentDigest(content),
    })
  })
}
