import { currentDynamicEntries } from "#outer/apps/dynamic-tool-identity"
import {
  formatOuterAddress,
  parseOuterAddress,
} from "@outer/gate/contracts/addresses"
import type {
  AdvertisedCallable,
  CallableSourceRef,
  SpaceCallableAdmissionPolicy,
} from "@outer/gate/contracts/callable-admission"
import { executionSelectionContentDigest } from "@outer/services/effort/execution-selection"
import {
  type PublishedCallable,
  publishedCallableAnnotations,
} from "@outer/services/tool"
import type { AttemptWithheldCallable } from "@outer/gate/contracts/invocation"
import { Data, Effect, Result, Schema, type Types } from "effect"

export class PublishedCallableAdmissionError extends Data.TaggedError(
  "PublishedCallableAdmissionError",
)<{ readonly message: string }> {}

function replaceLocalIdentity(input: {
  readonly address: string
  readonly fromIdentity: string
  readonly toIdentity: string
  readonly spaceSlug: string
}) {
  const parsed = parseOuterAddress(input.address)
  if (
    Result.isFailure(parsed) ||
    parsed.success.identity !== input.fromIdentity ||
    parsed.success.space !== input.spaceSlug
  )
    return input.address
  return formatOuterAddress({
    ...parsed.success,
    identity: input.toIdentity,
  })
}

export function canonicalCallableAdmissionAddress(input: {
  readonly address: string
  readonly personId: string
  readonly spaceSlug: string
}) {
  return replaceLocalIdentity({
    ...input,
    fromIdentity: input.personId,
    toIdentity: "local",
  })
}

export function instantiateCallableAdmissionPolicy(input: {
  readonly policy: SpaceCallableAdmissionPolicy
  readonly personId: string
  readonly spaceSlug: string
}): SpaceCallableAdmissionPolicy {
  return {
    ...input.policy,
    entries: currentDynamicEntries(input.policy.entries).map((entry) => ({
      ...entry,
      address: replaceLocalIdentity({
        address: entry.address,
        fromIdentity: "local",
        toIdentity: input.personId,
        spaceSlug: input.spaceSlug,
      }),
    })),
  }
}

export function advertisePublishedCallable(input: {
  readonly callable: PublishedCallable
  readonly personId: string
  readonly spaceSlug: string
  readonly packageRevisions: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const canonicalAddress = (address: string) =>
      replaceLocalIdentity({
        address,
        fromIdentity: input.personId,
        toIdentity: "local",
        spaceSlug: input.spaceSlug,
      })
    const publisher = input.callable.provenance.publisher
    const canonicalPublisher =
      publisher.kind === "dynamic_source"
        ? {
            ...publisher,
            sourceAddress: canonicalAddress(publisher.sourceAddress),
          }
        : {
            ...publisher,
            spaceAddress: canonicalAddress(publisher.spaceAddress),
          }
    const fingerprintPublisher =
      canonicalPublisher.kind === "dynamic_source"
        ? (({ sourceRevision: _sourceRevision, ...publisher }) => publisher)(
            canonicalPublisher,
          )
        : canonicalPublisher
    const content = yield* Schema.decodeUnknownEffect(Schema.Json)({
      ...input.callable,
      address: canonicalAddress(input.callable.address),
      provenance: { publisher: fingerprintPublisher },
    })
    const fingerprint = yield* executionSelectionContentDigest(content)
    let source: CallableSourceRef
    if (publisher.kind === "bundle") {
      const revision = input.packageRevisions.get(publisher.bundleId)
      if (revision === undefined)
        return yield* new PublishedCallableAdmissionError({
          message: `Published callable ${input.callable.address} has no exact prepared package revision.`,
        })
      source = {
        group:
          publisher.processorId === undefined
            ? "package"
            : "processor_authored",
        sourceId: publisher.processorId ?? publisher.bundleId,
        revision,
      }
    } else if (publisher.kind === "dynamic_source") {
      source = {
        group:
          publisher.sourceKind === "mcp_server"
            ? "mcp"
            : publisher.sourceKind === "app_socket_provider"
              ? "app"
              : "api",
        sourceId: publisher.sourceId,
        revision: publisher.sourceRevision ?? input.callable.protocol.version,
      }
    } else {
      source = {
        group: "api",
        sourceId: canonicalAddress(publisher.spaceAddress),
        revision: input.callable.protocol.version,
      }
    }
    const advertised: Types.Mutable<AdvertisedCallable> = {
      address: input.callable.address,
      displayName: input.callable.displayName ?? input.callable.name,
      source,
      fingerprint,
      required: false,
      annotations: publishedCallableAnnotations(input.callable),
    }
    if (input.callable.web === true) advertised.web = true
    if (input.callable.transcription === true) advertised.transcription = true
    if (input.callable.image === true) advertised.image = true
    return advertised
  })
}

export function partitionPublishedCallablesForAdmission(input: {
  readonly callables: ReadonlyArray<PublishedCallable>
  readonly policy: SpaceCallableAdmissionPolicy
  readonly personId: string
  readonly spaceSlug: string
  readonly packageRevisions: ReadonlyMap<string, string>
}) {
  return Effect.gen(function* () {
    const policy = instantiateCallableAdmissionPolicy(input)
    const visible: Array<PublishedCallable> = []
    const withheld: Array<AttemptWithheldCallable> = []
    for (const callable of input.callables) {
      const entry = policy.entries.find(
        (candidate) => candidate.address === callable.address,
      )
      const publisher = callable.provenance.publisher
      const admitted =
        entry?.exposure !== "off" &&
        !(
          publisher.kind === "bundle" &&
          !input.packageRevisions.has(publisher.bundleId)
        )
      if (admitted) {
        visible.push(callable)
      } else {
        withheld.push({
          name: callable.name,
          address: callable.address,
          reason: "authority",
          policyRef: `space.callableAdmission:${policy.revision}`,
        })
      }
    }
    return { visible, withheld }
  })
}
