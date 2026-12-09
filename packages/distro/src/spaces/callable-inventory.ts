import {
  type AdvertisedCallable,
  type CallableSourceRef,
  type CallableSourceGroup,
  type CallableSourceMetadata,
  PROGRAM_RUNTIME_CALLABLES,
  PROGRAM_RUNTIME_SOURCE,
  type SpaceCallableAdmissionPolicy,
} from "@outer/gate/contracts/callable-admission"
import type { EffectiveWebAccess } from "@outer/gate/contracts/space-place-permission"
import { metadataString } from "#outer/plugins/runtime-source-schema"
import type {
  PublishedCallable,
  PublishedCallablePublisher,
} from "@outer/services/tool"
import { Cause, Effect, Exit } from "effect"
import {
  CallableAdmissionError,
  admittedCallableEntry,
  reconcileCallableAdmission,
  settleComputerSourceAdmission,
} from "#outer/spaces/callable-admission"
import {
  advertisePublishedCallable,
  instantiateCallableAdmissionPolicy,
} from "#outer/spaces/published-callable-admission"
import {
  canonicalProcessorSourceArtifactFingerprint,
  resolvePreparedProcessorNativeCallables,
} from "#outer/task/invocation/runtime/processor-discovery"
import type { SpaceRuntimeContext } from "#outer/task/invocation/runtime/space-runtime-context-map-contract"

export type PlannedWebAccess = EffectiveWebAccess & {
  readonly placeServers?: ReadonlyArray<string>
}

type WebMarkedCallable = {
  readonly web?: true | undefined
  readonly source?: { readonly group: string; readonly sourceId: string }
  readonly provenance?: { readonly publisher: PublishedCallablePublisher }
}

function mcpServerOf(callable: WebMarkedCallable) {
  if (callable.source !== undefined)
    return callable.source.group === "mcp"
      ? callable.source.sourceId
      : undefined
  const publisher = callable.provenance?.publisher
  return publisher?.kind === "dynamic_source" &&
    publisher.sourceKind === "mcp_server"
    ? publisher.sourceId
    : undefined
}

export function offForWebAccess(
  callable: WebMarkedCallable,
  webAccess: PlannedWebAccess | undefined,
) {
  if (webAccess?.enabled !== false || callable.web !== true) return false
  const server = mcpServerOf(callable)
  return (
    server === undefined || webAccess.placeServers?.includes(server) !== true
  )
}

function effectiveCallableAdmissionPolicy(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly advertised: ReadonlyArray<AdvertisedCallable>
  readonly webAccess?: PlannedWebAccess | undefined
  readonly transcription?: boolean | undefined
  readonly images?: boolean | undefined
}): SpaceCallableAdmissionPolicy {
  const stored = new Map(
    input.policy.entries.map((entry) => [entry.address, entry] as const),
  )
  const advertised = new Set(
    input.advertised.map((callable) => callable.address),
  )
  return {
    ...input.policy,
    entries: [
      ...input.advertised.map((callable) =>
        admittedCallableEntry(
          callable,
          offForWebAccess(callable, input.webAccess) ||
            (input.transcription === false &&
              callable.transcription === true) ||
            (input.images === false &&
              callable.image === true &&
              callable.source.group !== "processor_native")
            ? "off"
            : stored.get(callable.address)?.exposure,
        ),
      ),
      ...input.policy.entries
        .filter((entry) => !advertised.has(entry.address))
        .map((entry) => ({ ...entry, stale: true as const })),
    ],
  }
}

export function captureSpaceCallableInventory(input: {
  readonly runtimeContext: Pick<
    SpaceRuntimeContext,
    "processors" | "pluginRuntimeSources"
  > & {
    readonly key: Pick<SpaceRuntimeContext["key"], "personId">
    readonly space: { readonly space: { readonly slug: string } }
  }
  readonly publishedCallables: ReadonlyArray<PublishedCallable>
  readonly policy: SpaceCallableAdmissionPolicy
  readonly webAccess?: PlannedWebAccess | undefined
  readonly transcription?: boolean | undefined
  readonly images?: boolean | undefined
}) {
  return Effect.gen(function* () {
    const packageRevisions = new Map<string, string>()
    const sourceMetadata = new Map<string, CallableSourceMetadata>()
    const sources: Array<CallableSourceRef> = []
    for (const source of input.runtimeContext.pluginRuntimeSources) {
      if (source.artifactFingerprint === undefined) continue
      sourceMetadata.set(`package:${source.pluginId}`, {
        displayName:
          metadataString(source.bundleManifest?.displayName) ?? source.pluginId,
        version: metadataString(source.bundleManifest?.version),
        packageId: source.pluginId,
        processorId: null,
        nativeManifestDigest: null,
      })
      packageRevisions.set(
        source.pluginId,
        canonicalProcessorSourceArtifactFingerprint(source.artifactFingerprint),
      )
      sources.push({
        group: "package",
        sourceId: source.pluginId,
        revision: canonicalProcessorSourceArtifactFingerprint(
          source.artifactFingerprint,
        ),
      })
    }
    sourceMetadata.set(
      `${PROGRAM_RUNTIME_SOURCE.group}:${PROGRAM_RUNTIME_SOURCE.sourceId}`,
      {
        displayName: "Programs",
        version: PROGRAM_RUNTIME_SOURCE.revision,
        packageId: null,
        processorId: null,
        nativeManifestDigest: null,
      },
    )
    sources.push(PROGRAM_RUNTIME_SOURCE)
    const advertised: Array<AdvertisedCallable> = [...PROGRAM_RUNTIME_CALLABLES]
    for (const callable of input.publishedCallables) {
      const publisher = callable.provenance.publisher
      if (
        publisher.kind === "bundle" &&
        publisher.processorId !== undefined &&
        !input.runtimeContext.processors.some(
          (processor) =>
            processor.processorId === publisher.processorId &&
            processor.pluginId === publisher.bundleId,
        )
      )
        return yield* new CallableAdmissionError({
          code: "foreign_source",
          message: `Callable ${callable.address} has no matching prepared Processor owner.`,
        })
      advertised.push(
        yield* advertisePublishedCallable({
          callable,
          personId: input.runtimeContext.key.personId,
          spaceSlug: input.runtimeContext.space.space.slug,
          packageRevisions,
        }),
      )
    }
    const nativeByProcessor = new Map<
      string,
      Effect.Success<ReturnType<typeof resolvePreparedProcessorNativeCallables>>
    >()
    for (const processor of input.runtimeContext.processors) {
      const packageMetadata = sourceMetadata.get(
        `package:${processor.pluginId}`,
      )
      const processorMetadata: CallableSourceMetadata = {
        displayName: processor.processorId,
        version: packageMetadata?.version ?? null,
        packageId: processor.pluginId,
        processorId: processor.processorId,
        nativeManifestDigest: null,
      }
      sourceMetadata.set(
        `processor_authored:${processor.processorId}`,
        processorMetadata,
      )
      const revision = packageRevisions.get(processor.pluginId)
      if (revision !== undefined)
        sources.push({
          group: "processor_authored",
          sourceId: processor.processorId,
          revision,
        })
      const native = yield* resolvePreparedProcessorNativeCallables(
        processor,
      ).pipe(Effect.exit)
      if (Exit.isFailure(native) && Cause.hasInterrupts(native.cause))
        return yield* Effect.failCause(native.cause)
      if (Exit.isSuccess(native)) {
        nativeByProcessor.set(processor.processorId, native.value)
        sourceMetadata.set(`processor_native:${processor.processorId}`, {
          ...processorMetadata,
          nativeManifestDigest: native.value.manifest.digest,
        })
        sources.push(native.value.source)
        advertised.push(...native.value.advertised)
      }
    }
    const addresses = new Set<string>()
    for (const callable of advertised) {
      if (addresses.has(callable.address))
        return yield* new CallableAdmissionError({
          code: "address_collision",
          message: `Callable ${callable.address} is advertised by multiple sources.`,
        })
      addresses.add(callable.address)
    }
    const instantiated = instantiateCallableAdmissionPolicy({
      policy: input.policy,
      personId: input.runtimeContext.key.personId,
      spaceSlug: input.runtimeContext.space.space.slug,
    })
    const policy = effectiveCallableAdmissionPolicy({
      policy: instantiated,
      advertised,
      webAccess: input.webAccess,
      transcription: input.transcription,
      images: input.images,
    })
    const processors = input.runtimeContext.processors.map((processor) => {
      const native = nativeByProcessor.get(processor.processorId)
      const rejectedRequiredTools = advertised
        .filter(
          (callable) =>
            callable.required &&
            (callable.source.group === "processor_native" ||
              callable.source.group === "processor_authored") &&
            callable.source.sourceId === processor.processorId &&
            policy.entries.some(
              (entry) =>
                entry.address === callable.address && entry.exposure === "off",
            ),
        )
        .map((callable) => callable.address)
      return {
        processorId: processor.processorId,
        eligible: native !== undefined && rejectedRequiredTools.length === 0,
        rejectedRequiredTools,
        nativeManifestDigest: native?.manifest.digest ?? null,
      }
    })
    return {
      advertised,
      sources,
      sourceMetadata,
      policy,
      processors,
      nativeByProcessor,
    }
  })
}

export function reconcileSpaceCallableInventory(input: {
  readonly sourceMetadata?: ReadonlyMap<string, CallableSourceMetadata>
  readonly sourceGroups?: ReadonlyArray<CallableSourceGroup>
  readonly sources?: ReadonlyArray<CallableSourceRef>
  readonly unread?: (source: CallableSourceRef) => boolean
  readonly offeredBefore: (
    source: CallableSourceRef,
  ) => ReadonlySet<string> | undefined
  readonly policy: SpaceCallableAdmissionPolicy
  readonly advertised: ReadonlyArray<AdvertisedCallable>
  readonly now: string
  readonly nextRevision: string
}) {
  return Effect.gen(function* () {
    const sources = new Map<string, CallableSourceRef>()
    for (const source of input.policy.seededSources) {
      if (
        (input.sourceGroups === undefined ||
          input.sourceGroups.includes(source.group)) &&
        input.unread?.(source) !== true
      )
        sources.set(`${source.group}:${source.sourceId}`, source)
    }
    for (const source of input.sources ?? [])
      sources.set(`${source.group}:${source.sourceId}`, source)
    for (const callable of input.advertised)
      sources.set(
        `${callable.source.group}:${callable.source.sourceId}`,
        callable.source,
      )
    let policy = input.policy
    const offeredHere = new Map<string, ReadonlySet<string>>()
    for (const source of sources.values()) {
      const advertised = input.advertised.filter(
        (callable) =>
          callable.source.group === source.group &&
          callable.source.sourceId === source.sourceId,
      )
      const reconciled = yield* reconcileCallableAdmission({
        policy,
        source,
        sourceMetadata: input.sourceMetadata?.get(
          `${source.group}:${source.sourceId}`,
        ),
        advertised,
        now: input.now,
        nextRevision: input.nextRevision,
      })
      const offered = new Set(advertised.map((callable) => callable.address))
      offeredHere.set(`${source.group}:${source.sourceId}`, offered)
      policy =
        settleComputerSourceAdmission({
          policy,
          reconciled: reconciled.policy,
          source,
          offeredHere: offered,
          offeredBefore: input.offeredBefore(source),
        }) ?? policy
    }
    return { policy, offeredHere }
  })
}
