import { RECORDS_CHANGED_VM_SETUP_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import { shownChangeAnnouncer } from "#outer/journal/records-admitted"
import { SpacePlaceAttachments } from "#outer/execution-host/space-place-attachments"
import type { RuntimePackGuestTarget } from "@outer/gate/contracts/runtime-pack-supply-target"
import {
  VM_SETUP_LOG_MAX_BYTES,
  VmSetupFailedSchema,
  VmSetupStatusSchema,
  vmSetupSectionLabel,
  type VmSetupFailed,
  type VmSetupFailedSection,
  type SpaceVmPlaceSetup,
  type SpaceVmSetupPluginSection,
  type VmSetupStatus,
} from "@outer/gate/contracts/vm-setup"
import {
  assembleVmSetupPlan,
  PlaceError,
  type PlaceVmSetup,
  type VmSetupArtifactIdentity,
  type VmSetupEgressReceipt,
  type VmSetupOutcome,
  type VmSetupPlan,
  type VmSetupPluginSectionInput,
  vmSetupOutputTail,
} from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Ref,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { RuntimePackService } from "#outer/runtime-packs/service"
import {
  emptyVmSetupStatusRecord,
  VmSetupRepository,
  type SpaceVmSetupStatusRecord,
  type VmSetupKey,
  type VmSetupLaunchContext,
} from "#outer/vm-setup/repository"
import {
  VmSetupPluginSources,
  pluginVmSetupRunsOn,
  vmSetupPluginSourcesFor,
  vmSetupPluginSections,
} from "#outer/vm-setup/plugin-sources"
import { survivingARound } from "#outer/effect/surviving-round"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

const VM_SETUP_ARTIFACT_RESOLUTION_TTL_MS = 600_000
const VM_SETUP_SNAPSHOT_SWEEP_INTERVAL = "15 minutes"
const VM_SETUP_PREBUILD_RETRY_BACKOFF_MS = 3_600_000
const VM_SETUP_MAX_EGRESS_RECEIPTS = 64
const VM_SETUP_PREBUILD_TRIES = 3
const VM_SETUP_PROGRESSING_STATES: ReadonlyArray<string> = [
  "none",
  "building",
  "expired",
]
const VM_SETUP_PREBUILD_RETRY_SPACING = "15 seconds"
const VM_SETUP_SECTION_RETRY_SPACINGS = ["1 minute", "5 minutes"] as const
const VM_SETUP_FAILURE_MAX_CHARACTERS = 2_048

export class VmSetupFailedError extends Data.TaggedError("VmSetupFailedError")<{
  readonly refusal: VmSetupFailed
  readonly message: string
}> {}

export class VmSetupUnavailableError extends Data.TaggedError(
  "VmSetupUnavailableError",
)<{
  readonly message: string
  readonly cause?: unknown
}> {}

type VmSetupPrebuildInput = {
  readonly spaceId: string
  readonly placeId: string
  readonly plan: VmSetupPlan
  readonly context: VmSetupLaunchContext
  readonly report: (input: {
    readonly outcome: VmSetupOutcome
    readonly receipts: ReadonlyArray<VmSetupEgressReceipt>
  }) => Effect.Effect<void>
  readonly joinBuild: PlaceVmSetup["joinBuild"]
}

type VmSetupPrebuilderApi = {
  readonly prebuild: (
    input: VmSetupPrebuildInput,
  ) => Effect.Effect<void, Error, Scope.Scope>
  readonly snapshot: (input: {
    readonly context: VmSetupLaunchContext
    readonly snapshotRef: string
    readonly fit?: { readonly spaceId: string; readonly plan: VmSetupPlan }
  }) => Effect.Effect<
    { readonly snapshotRef: string; readonly incomplete?: true } | null,
    Error
  >
}

export class VmSetupPrebuilder extends Context.Service<
  VmSetupPrebuilder,
  VmSetupPrebuilderApi
>()("@outer/distro/VmSetupPrebuilder") {}

type VmSetupReadiness = {
  readonly setup: SpaceVmPlaceSetup | null
  readonly waits: boolean
}

type VmSetupWait =
  | { readonly kind: "none" }
  | { readonly kind: "waits"; readonly reason: string | null }
  | { readonly kind: "failed"; readonly failure: string }

type VmSetupServiceApi = {
  readonly plan: (
    input: VmSetupKey & {
      readonly guestTarget: RuntimePackGuestTarget | null
    },
  ) => Effect.Effect<VmSetupPlan | null, VmSetupUnavailableError>
  readonly admit: (
    input: VmSetupKey & {
      readonly plan: VmSetupPlan
    },
  ) => Effect.Effect<void, VmSetupFailedError | VmSetupUnavailableError>
  readonly report: (input: {
    readonly key: VmSetupKey
    readonly plan: VmSetupPlan
    readonly outcome: VmSetupOutcome
    readonly receipts: ReadonlyArray<VmSetupEgressReceipt>
  }) => Effect.Effect<void>
  readonly rememberLaunchContext: (input: {
    readonly spaceId: string
    readonly context: VmSetupLaunchContext
  }) => Effect.Effect<void>
  readonly joinBuild: PlaceVmSetup["joinBuild"]
  readonly expire: (key: VmSetupKey) => Effect.Effect<boolean>
  readonly status: (
    key: VmSetupKey,
  ) => Effect.Effect<VmSetupStatus, VmSetupUnavailableError>
  readonly pluginSections: (
    spaceId: string,
  ) => Effect.Effect<ReadonlyArray<SpaceVmSetupPluginSection>>
  readonly retry: (
    key: VmSetupKey,
  ) => Effect.Effect<VmSetupStatus, VmSetupUnavailableError>
  readonly inputsChanged: (input: {
    readonly spaceId?: string
    readonly baseChanged?: true
  }) => Effect.Effect<void>
  readonly waitFor: (
    input: VmSetupKey & { readonly attemptId: string },
  ) => Effect.Effect<VmSetupWait, VmSetupUnavailableError>
  readonly callWait: (
    key: VmSetupKey,
  ) => Effect.Effect<VmSetupWait, VmSetupUnavailableError>
  readonly changes: Stream.Stream<{ readonly spaceId?: string }>
  readonly snapshotSweep: Effect.Effect<void>
  readonly readiness: (
    key: VmSetupKey,
  ) => Effect.Effect<VmSetupReadiness, VmSetupUnavailableError>
  readonly readinessChanges: Stream.Stream<VmSetupKey>
  readonly outdates: (input: {
    readonly spaceId: string
    readonly placeId: string
    readonly since: string
  }) => Effect.Effect<boolean, VmSetupUnavailableError>
}

export class VmSetupService extends Context.Service<
  VmSetupService,
  VmSetupServiceApi
>()("@outer/distro/VmSetupService") {}

const unavailable = (message: string) => (cause: unknown) =>
  new VmSetupUnavailableError({ message, cause })

const foundNoRoom = <E>(cause: Cause.Cause<E>) => {
  const error = Cause.findErrorOption(cause)
  return (
    Option.isSome(error) &&
    error.value instanceof PlaceError &&
    error.value.code === "resource_exhausted"
  )
}

const retryable = <E>(cause: Cause.Cause<E>) => {
  const error = Cause.findErrorOption(cause)
  return (
    Option.isSome(error) &&
    error.value instanceof PlaceError &&
    (error.value.retryable || error.value.code === "resource_exhausted")
  )
}

const isoAt = (epochMs: number) => new Date(epochMs).toISOString()

const causeMessage = <E>(cause: Cause.Cause<E>) => {
  const error = Cause.findErrorOption(cause)
  return Option.isSome(error) && error.value instanceof Error
    ? error.value.message
    : (Cause.pretty(cause).split("\n")[0] ?? "it stopped")
}

const lastLogLine = (log: string) =>
  log
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .at(-1) ?? null

const sectionOutcome = (section: VmSetupFailedSection) =>
  `section ${vmSetupSectionLabel(section)} ${section.timedOut ? "timed out" : `exited with ${section.exitCode === null ? "no exit code" : String(section.exitCode)}`}`

const sectionRefs = (plan: VmSetupPlan) =>
  [...plan.setupSections, ...plan.bootSections].map((section) => ({
    phase: section.phase,
    source: section.source,
    sectionId: section.sectionId,
    digest: section.digest,
  }))

const receiptSummaries = (receipts: ReadonlyArray<VmSetupEgressReceipt>) =>
  receipts.slice(-VM_SETUP_MAX_EGRESS_RECEIPTS).map((receipt) => ({
    method: receipt.method,
    host: receipt.host,
    outcome: receipt.outcome,
    httpStatus: receipt.httpStatus,
  }))

const vmSetupFailureMessage = (
  code: "vm_setup_failed" | "vm_boot_failed",
  spaceId: string,
  section: VmSetupFailedSection,
  log: string,
) =>
  `${code}: ${section.phase} section ${vmSetupSectionLabel(section)} ${section.timedOut ? "timed out" : `exited with ${section.exitCode === null ? "no exit code" : String(section.exitCode)}`} in Space ${spaceId}.${vmSetupOutputTail(log)}`

const vmSetupFailedError = (
  spaceId: string,
  section: VmSetupFailedSection,
  log: string,
) =>
  new VmSetupFailedError({
    refusal: Schema.decodeUnknownSync(VmSetupFailedSchema)({
      code: "vm_setup_failed",
      spaceId,
      section,
    }),
    message: vmSetupFailureMessage("vm_setup_failed", spaceId, section, log),
  })

export const projectVmSetupStatus = (input: {
  readonly key: VmSetupKey
  readonly record: SpaceVmSetupStatusRecord | null
  readonly snapshotEvicted?: boolean
}): VmSetupStatus => {
  const record = input.record
  if (record === null)
    return Schema.decodeUnknownSync(VmSetupStatusSchema)({
      ...statusFields(
        emptyVmSetupStatusRecord({ ...input.key, updatedAt: "" }),
      ),
      updatedAt: null,
    })
  const expired =
    record.state === "ready" &&
    (input.snapshotEvicted === true || record.snapshotRef === null)
  return Schema.decodeUnknownSync(VmSetupStatusSchema)({
    ...statusFields(record),
    state: expired ? "expired" : record.state,
  })
}

const statusFields = (record: SpaceVmSetupStatusRecord) => ({
  spaceId: record.spaceId,
  placeId: record.placeId,
  state: record.state,
  builtAt: record.builtAt,
  expiresAt: null,
  assembledDigest: record.assembledDigest,
  bootDigest: record.bootDigest,
  sections: record.sections,
  failedSection: record.failedSection,
  log: record.log,
  logTruncated: record.logTruncated,
  egressReceipts: record.egressReceipts,
  updatedAt: record.updatedAt,
})

const boundedLog = (log: string, trailer: string) => {
  const trailerBytes = new TextEncoder().encode(trailer).byteLength
  const budget = VM_SETUP_LOG_MAX_BYTES - trailerBytes
  const bytes = new TextEncoder().encode(log)
  if (bytes.byteLength <= budget)
    return { log: `${log}${trailer}`, logTruncated: false }
  const tail = new TextDecoder("utf-8", { fatal: false }).decode(
    bytes.subarray(bytes.byteLength - budget + 8),
  )
  return { log: `${tail}${trailer}`, logTruncated: true }
}

const nextVmSetupStatusRecord = (input: {
  readonly current: SpaceVmSetupStatusRecord | null
  readonly key: VmSetupKey
  readonly plan: VmSetupPlan
  readonly outcome: VmSetupOutcome
  readonly receipts: ReadonlyArray<VmSetupEgressReceipt>
  readonly nowEpochMs: number
}): SpaceVmSetupStatusRecord => {
  const base =
    input.current ??
    emptyVmSetupStatusRecord({
      ...input.key,
      updatedAt: isoAt(input.nowEpochMs),
    })
  const planned = {
    ...base,
    planDigest: input.plan.planDigest,
    assembledDigest: input.plan.assembledDigest,
    bootDigest: input.plan.bootDigest,
    sections: sectionRefs(input.plan),
    updatedAt: isoAt(input.nowEpochMs),
  }
  const outcome = input.outcome
  switch (outcome._tag) {
    case "building":
      return {
        ...planned,
        state: "building",
        snapshotRef: null,
        failedSection: null,
        log: "",
        logTruncated: false,
        egressReceipts: [],
      }
    case "ready":
      return outcome.reused &&
        base.state === "ready" &&
        base.planDigest === input.plan.planDigest
        ? {
            ...planned,
            failedSection: null,
            builtAt: isoAt(outcome.builtAtEpochMs),
            snapshotRef: outcome.snapshotRef,
          }
        : {
            ...planned,
            state: "ready",
            snapshotRef: outcome.snapshotRef,
            failedSection: null,
            log: outcome.log,
            logTruncated: outcome.logTruncated,
            egressReceipts: outcome.reused
              ? base.egressReceipts
              : receiptSummaries(input.receipts),
            builtAt: isoAt(outcome.builtAtEpochMs),
          }
    case "failed":
      return {
        ...planned,
        state: "failed",
        failedSection: outcome.section,
        log: outcome.log,
        logTruncated: outcome.logTruncated,
        egressReceipts: receiptSummaries(input.receipts),
        builtAt: null,
        snapshotRef: null,
      }
    case "boot_failed":
      return {
        ...planned,
        failedSection: outcome.section,
        log: outcome.log,
        logTruncated: outcome.logTruncated,
      }
    case "aborted": {
      const message = `VM setup stopped before it saved a snapshot: ${outcome.message.slice(0, 4_096)}\n`
      const log = boundedLog(outcome.log ?? "", message)
      return {
        ...planned,
        state: base.state === "building" ? "none" : base.state,
        log: log.log,
        logTruncated: log.logTruncated || outcome.logTruncated === true,
        egressReceipts: receiptSummaries(input.receipts),
      }
    }
    case "unavailable":
      return {
        ...planned,
        state: base.state === "building" ? "none" : base.state,
        failedSection: null,
        log: `${outcome.message.slice(0, 4_096)}\n`,
        logTruncated: false,
      }
  }
  return outcome satisfies never
}

const vmSetupPrebuildDue = (input: {
  readonly record: SpaceVmSetupStatusRecord
  readonly plan: {
    readonly planDigest: string
    readonly setupSectionCount: number
  }
  readonly nowEpochMs: number
  readonly force: boolean
  readonly snapshotEvicted: boolean
  readonly lastFailedAttempt: {
    readonly planDigest: string
    readonly atEpochMs: number
  } | null
}) => {
  const { record, plan } = input
  if (plan.setupSectionCount === 0) return false
  const fresh =
    record.state === "ready" &&
    record.planDigest === plan.planDigest &&
    record.snapshotRef !== null &&
    !input.snapshotEvicted
  if (fresh) return false
  if (input.force) return true
  if (
    record.state === "failed" &&
    record.planDigest === plan.planDigest &&
    record.failedSection?.source.kind === "space"
  )
    return false
  return !(
    input.lastFailedAttempt?.planDigest === plan.planDigest &&
    input.nowEpochMs - input.lastFailedAttempt.atEpochMs <
      VM_SETUP_PREBUILD_RETRY_BACKOFF_MS
  )
}

const readinessOf = (record: SpaceVmSetupStatusRecord | null) =>
  record === null
    ? null
    : canonicalJson({
        state: record.state,
        built: record.builtAt !== null,
        launchable: record.launchContext !== null,
      })

const vmSetupReadiness = (input: {
  readonly record: SpaceVmSetupStatusRecord | null
  readonly sources: ReadonlyArray<SpaceVmSetupPluginSection>
  readonly spaceScript: string
}): VmSetupReadiness => {
  const setupSections = input.sources.filter(
    (section) => section.phase === "setup",
  )
  if (setupSections.length === 0 && input.spaceScript.trim() === "")
    return { setup: null, waits: false }
  const record = input.record
  return {
    setup: {
      state: record?.state ?? "none",
      rebuild:
        record !== null && record.builtAt !== null && record.state !== "failed",
    },
    waits: record?.state !== "ready",
  }
}

export const vmSetupLayer = Layer.effect(
  VmSetupService,
  Effect.gen(function* () {
    const repository = yield* VmSetupRepository
    const attachments = yield* SpacePlaceAttachments
    const sources = yield* VmSetupPluginSources
    const store = yield* RuntimePackService
    const prebuilder = yield* Effect.serviceOption(VmSetupPrebuilder)
    const changed = yield* PubSub.unbounded<{ readonly spaceId?: string }>()
    const readinessChanged = yield* PubSub.unbounded<VmSetupKey>()
    const announceShown = yield* shownChangeAnnouncer
    const crypto = yield* Crypto.Crypto
    const scope = yield* Scope.Scope
    const layerContext = yield* Effect.context()
    const resolutions = yield* Ref.make(
      new Map<
        string,
        {
          readonly resolvedAtEpochMs: number
          readonly artifact: VmSetupArtifactIdentity
        }
      >(),
    )
    const running = yield* Ref.make(
      new Map<
        string,
        {
          readonly again: boolean
          readonly againForced: boolean
          readonly building: {
            readonly planDigest: string | null
            readonly superseded: Deferred.Deferred<void>
          } | null
        }
      >(),
    )
    const builds = yield* Ref.make(
      new Map<string, Deferred.Deferred<void, PlaceError>>(),
    )
    const sharedFailures = yield* Ref.make(
      new Map<
        string,
        {
          readonly outcome: Extract<
            VmSetupOutcome,
            { readonly _tag: "boot_failed" | "failed" }
          >
          readonly receipts: ReadonlyArray<VmSetupEgressReceipt>
        }
      >(),
    )
    const attempts = yield* Ref.make(
      new Map<
        string,
        {
          readonly planDigest: string
          readonly atEpochMs: number
          readonly baseGeneration: number
        }
      >(),
    )
    const failing = yield* Ref.make(
      new Map<
        string,
        {
          readonly planDigest: string | null
          readonly tries: number
          readonly message: string
        }
      >(),
    )
    const sectionRetries = yield* Ref.make(
      new Map<
        string,
        { readonly planDigest: string; readonly tries: number }
      >(),
    )
    const baseGeneration = yield* Ref.make(0)
    const retriedForAttempts = yield* Ref.make(new Set<string>())
    const failedOnThisBase = (key: VmSetupKey) =>
      Effect.gen(function* () {
        const attempt = (yield* Ref.get(attempts)).get(keyOf(key))
        return attempt?.baseGeneration === (yield* Ref.get(baseGeneration))
          ? attempt
          : null
      })
    const now = Clock.currentTimeMillis

    const resolveArtifact = (input: {
      readonly pluginId: string
      readonly packId: string
      readonly entrypoint: string
      readonly guestTarget: RuntimePackGuestTarget | null
      readonly provisions: ReadonlyArray<
        Parameters<typeof store.resolveRecipeArtifact>[0]["provision"]
      >
      readonly sectionId: string
    }) =>
      Effect.gen(function* () {
        const provision = input.provisions.find(
          (candidate) => candidate.packId === input.packId,
        )
        if (
          provision === undefined ||
          provision.revoked ||
          input.guestTarget === null
        )
          return yield* Effect.fail(
            new VmSetupUnavailableError({
              message: `VM setup section ${input.pluginId}/${input.sectionId} needs runtime pack ${input.packId}, which ${provision === undefined ? "its plugin does not provision" : provision.revoked ? "its plugin revoked" : "has no guest target on this VM provider"}.`,
            }),
          )
        const key = canonicalJson({
          pluginId: input.pluginId,
          entrypoint: input.entrypoint,
          target: input.guestTarget,
          provision,
        })
        const cached = (yield* Ref.get(resolutions)).get(key)
        const at = yield* now
        if (
          cached !== undefined &&
          at - cached.resolvedAtEpochMs < VM_SETUP_ARTIFACT_RESOLUTION_TTL_MS
        )
          return cached.artifact
        const resolutionKey = yield* crypto
          .digest("SHA-256", new TextEncoder().encode(key))
          .pipe(
            Effect.map((bytes) => `sha256:${Hex.encode(bytes)}`),
            Effect.mapError(
              unavailable("VM setup artifact resolution key failed."),
            ),
          )
        const recalled = Effect.suspend(() =>
          cached === undefined
            ? repository
                .artifactResolution(resolutionKey)
                .pipe(
                  Effect.catch((error) =>
                    Effect.logWarning(
                      "VM setup could not read the last recorded runtime pack identity.",
                      { packId: input.packId, error: error.message },
                    ).pipe(Effect.as(null)),
                  ),
                )
            : Effect.succeed(cached.artifact),
        )
        const resolved = yield* store
          .resolveRecipeArtifact({
            provision,
            target: input.guestTarget,
            entrypoint: input.entrypoint,
          })
          .pipe(
            Effect.map(
              (artifact): VmSetupArtifactIdentity => ({
                packId: input.packId,
                entrypoint: input.entrypoint,
                ...artifact,
              }),
            ),
            Effect.tap((artifact) =>
              Ref.update(resolutions, (current) =>
                new Map(current).set(key, {
                  resolvedAtEpochMs: at,
                  artifact,
                }),
              ).pipe(
                Effect.andThen(
                  cached !== undefined &&
                    canonicalJson(cached.artifact) === canonicalJson(artifact)
                    ? Effect.void
                    : repository
                        .recordArtifactResolution({
                          resolutionKey,
                          artifact,
                          resolvedAt: isoAt(at),
                        })
                        .pipe(
                          Effect.catch((error) =>
                            Effect.logWarning(
                              "VM setup could not record the resolved runtime pack identity.",
                              { packId: input.packId, error: error.message },
                            ),
                          ),
                        ),
                ),
              ),
            ),
            Effect.catch((error) =>
              recalled.pipe(
                Effect.flatMap((last) =>
                  last === null
                    ? Effect.fail(
                        new VmSetupUnavailableError({
                          message: `VM setup section ${input.pluginId}/${input.sectionId} could not resolve runtime pack ${input.packId}: ${error.message}`,
                          cause: error,
                        }),
                      )
                    : Effect.logWarning(
                        "VM setup reuses the last resolved runtime pack identity because its recipe could not be resolved again.",
                        { packId: input.packId, error: error.message },
                      ).pipe(Effect.as(last)),
                ),
              ),
            ),
          )
        return resolved
      })

    const declaredFor = (key: VmSetupKey) =>
      attachments.declarations.pipe(
        Effect.map((offered) =>
          [...offered.values()].find((place) => place.placeId === key.placeId),
        ),
        Effect.orElseSucceed(() => undefined),
      )

    const sourcesFor = (key: VmSetupKey) =>
      Effect.gen(function* () {
        const declared = yield* declaredFor(key)
        return declared?.joined === undefined &&
          pluginVmSetupRunsOn(declared?.target)
          ? vmSetupPluginSourcesFor(
              yield* sources.list(key.spaceId),
              declared?.pluginId,
            )
          : []
      })

    const plan: VmSetupServiceApi["plan"] = (input) =>
      Effect.gen(function* () {
        const plugins = yield* sourcesFor(input)
        const script = yield* attachments
          .attachment({
            spaceId: input.spaceId,
            placeId: input.placeId,
          })
          .pipe(
            Effect.mapError(
              unavailable("Space VM setup script is unreadable."),
            ),
          )
        const spaceScript = script?.setupScript ?? ""
        const pluginSections: Array<VmSetupPluginSectionInput> = []
        for (const plugin of plugins)
          for (const section of plugin.vmSetup.sections ?? [])
            pluginSections.push({
              pluginId: plugin.pluginId,
              sectionId: section.sectionId,
              script: section.script,
              artifacts: yield* Effect.forEach(
                section.artifacts ?? [],
                (artifact) =>
                  resolveArtifact({
                    pluginId: plugin.pluginId,
                    sectionId: section.sectionId,
                    packId: artifact.packId,
                    entrypoint: artifact.entrypoint,
                    guestTarget: input.guestTarget,
                    provisions: plugin.provisions,
                  }),
              ),
            })
        const pluginBootSections = plugins.flatMap((plugin) =>
          (plugin.vmSetup.bootSections ?? []).map((section) => ({
            pluginId: plugin.pluginId,
            sectionId: section.sectionId,
            script: section.script,
          })),
        )
        if (
          pluginSections.length === 0 &&
          pluginBootSections.length === 0 &&
          spaceScript.trim() === ""
        )
          return null
        return yield* assembleVmSetupPlan({
          spaceId: input.spaceId,
          pluginSections,
          pluginBootSections,
          spaceScript,
        }).pipe(
          Effect.provideService(Crypto.Crypto, crypto),
          Effect.mapError(unavailable("VM setup plan could not be assembled.")),
        )
      })

    const MAX_TRACKED_VM_SETUP_ENTRIES = 512
    const capMap = <K, V>(map: Map<K, V>, max: number) => {
      while (map.size > max) {
        const oldest = map.keys().next().value
        if (oldest === undefined) break
        map.delete(oldest)
      }
      return map
    }
    const capSet = <T>(set: Set<T>, max: number) => {
      while (set.size > max) {
        const oldest = set.values().next().value
        if (oldest === undefined) break
        set.delete(oldest)
      }
      return set
    }
    const clearSharedFailure = (assembledDigest: string) =>
      Ref.update(sharedFailures, (existing) => {
        if (!existing.has(assembledDigest)) return existing
        const next = new Map(existing)
        next.delete(assembledDigest)
        return next
      })
    const keyOf = (key: VmSetupKey) =>
      canonicalJson({
        spaceId: key.spaceId,
        placeId: key.placeId,
      })

    const forgetFailures = (key: VmSetupKey) =>
      Ref.update(failing, (current) => {
        if (!current.has(keyOf(key))) return current
        const next = new Map(current)
        next.delete(keyOf(key))
        return next
      })

    const readStatus = (key: VmSetupKey) =>
      repository
        .status(key)
        .pipe(Effect.mapError(unavailable("VM setup status is unreadable.")))

    const writeStatus = (
      record: SpaceVmSetupStatusRecord,
      before: SpaceVmSetupStatusRecord | null,
    ) =>
      repository.putStatus(record).pipe(
        Effect.andThen(
          readinessOf(before) === readinessOf(record)
            ? Effect.void
            : PubSub.publish(readinessChanged, {
                spaceId: record.spaceId,
                placeId: record.placeId,
              }),
        ),
        Effect.andThen(
          before !== null && canonicalJson(before) === canonicalJson(record)
            ? Effect.void
            : announceShown({
                scope: "space",
                id: record.spaceId,
                subject: RECORDS_CHANGED_VM_SETUP_SUBJECT,
              }),
        ),
        Effect.asVoid,
        Effect.catch((error) =>
          Effect.logWarning("VM setup status could not be recorded.", {
            spaceId: record.spaceId,
            placeId: record.placeId,
            error: error.message,
          }),
        ),
      )

    const admit: VmSetupServiceApi["admit"] = (input) =>
      Effect.gen(function* () {
        const record = yield* readStatus(input)
        if (
          record?.state === "failed" &&
          record.planDigest === input.plan.planDigest &&
          record.failedSection?.phase === "setup"
        )
          return yield* Effect.fail(
            vmSetupFailedError(input.spaceId, record.failedSection, record.log),
          )
        return yield* Effect.void
      })

    const recording = yield* Semaphore.make(1)

    const replacedPlan = (input: {
      readonly key: VmSetupKey
      readonly record: SpaceVmSetupStatusRecord | null
      readonly plan: VmSetupPlan
    }) =>
      Effect.gen(function* () {
        const { record } = input
        const context = record?.launchContext
        if (record === null || context === null || context === undefined)
          return false
        if (
          record.planDigest === input.plan.planDigest &&
          record.state !== "expired"
        )
          return false
        const latest = yield* plan({
          ...input.key,
          guestTarget: context.guestTarget,
        }).pipe(Effect.option)
        return (
          Option.isSome(latest) &&
          (latest.value?.planDigest ?? null) !== input.plan.planDigest
        )
      })

    const report: VmSetupServiceApi["report"] = (input) =>
      recording.withPermits(1)(
        Effect.gen(function* () {
          const current = yield* repository
            .status(input.key)
            .pipe(Effect.orElseSucceed(() => null))
          if (
            yield* replacedPlan({
              key: input.key,
              record: current,
              plan: input.plan,
            })
          )
            return yield* Effect.logInfo(
              "A VM setup build reported on a plan the Space has since replaced, so the newer setup's state is kept.",
              {
                ...input.key,
                outcome: input.outcome._tag,
                reportedPlan: input.plan.planDigest,
                keptPlan: current?.planDigest ?? null,
                keptState: current?.state ?? null,
              },
            )
          yield* writeStatus(
            nextVmSetupStatusRecord({
              current,
              key: input.key,
              plan: input.plan,
              outcome: input.outcome,
              receipts: input.receipts,
              nowEpochMs: yield* now,
            }),
            current,
          )
          if (input.outcome._tag === "ready" || input.outcome._tag === "failed")
            yield* forgetFailures(input.key)
          return yield* Effect.void
        }),
      )

    const rememberLaunchContext: VmSetupServiceApi["rememberLaunchContext"] = (
      input,
    ) =>
      recording.withPermits(1)(
        Effect.gen(function* () {
          const key = {
            spaceId: input.spaceId,
            placeId: input.context.placeId,
          }
          const current = yield* repository
            .status(key)
            .pipe(Effect.orElseSucceed(() => null))
          if (
            current !== null &&
            canonicalJson(current.launchContext) ===
              canonicalJson(input.context)
          )
            return
          const at = yield* now
          yield* writeStatus(
            {
              ...(current ??
                emptyVmSetupStatusRecord({
                  ...key,
                  updatedAt: isoAt(at),
                })),
              launchContext: input.context,
              updatedAt: isoAt(at),
            },
            current,
          )
        }),
      )

    const joinBuild = <A, R>(
      key: string,
      build: Effect.Effect<A, PlaceError, R>,
    ): Effect.Effect<A, PlaceError, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const own = yield* Deferred.make<void, PlaceError>()
          const running = yield* Ref.modify(builds, (current) => {
            const found = current.get(key)
            return found === undefined
              ? ([undefined, new Map(current).set(key, own)] as const)
              : ([found, current] as const)
          })
          if (running === undefined)
            return yield* restore(build).pipe(
              Effect.onExit((exit) =>
                Ref.update(builds, (current) => {
                  if (current.get(key) !== own) return current
                  const next = new Map(current)
                  next.delete(key)
                  return next
                }).pipe(Effect.andThen(Deferred.done(own, Exit.asVoid(exit)))),
              ),
            )
          const joined = yield* restore(Deferred.await(running)).pipe(
            Effect.exit,
          )
          if (
            Exit.isFailure(joined) &&
            !Cause.hasInterruptsOnly(joined.cause) &&
            !retryable(joined.cause)
          )
            return yield* Effect.failCause(joined.cause)
          return yield* restore(joinBuild(key, build))
        }),
      )

    const snapshotEvicted = (
      record: SpaceVmSetupStatusRecord | null,
      fit?: { readonly spaceId: string; readonly plan: VmSetupPlan },
    ) =>
      Effect.gen(function* () {
        if (
          record?.state !== "ready" ||
          record.snapshotRef === null ||
          record.launchContext === null ||
          Option.isNone(prebuilder)
        )
          return false
        const snapshot = yield* prebuilder.value
          .snapshot({
            context: record.launchContext,
            snapshotRef: record.snapshotRef,
            ...(fit === undefined ? {} : { fit }),
          })
          .pipe(
            Effect.map(Option.some),
            Effect.catch((error) =>
              Effect.logWarning(
                "VM setup could not check whether its snapshot is still cached.",
                {
                  spaceId: record.spaceId,
                  placeId: record.placeId,
                  error: error.message,
                },
              ).pipe(Effect.as(Option.none())),
            ),
          )
        return Option.isSome(snapshot) && snapshot.value === null
      })

    const snapshotIncomplete = (
      record: SpaceVmSetupStatusRecord,
      fit: { readonly spaceId: string; readonly plan: VmSetupPlan },
    ) =>
      Effect.gen(function* () {
        if (
          record.state !== "ready" ||
          record.snapshotRef === null ||
          record.launchContext === null ||
          Option.isNone(prebuilder)
        )
          return false
        const snapshot = yield* prebuilder.value
          .snapshot({
            context: record.launchContext,
            snapshotRef: record.snapshotRef,
            fit,
          })
          .pipe(Effect.orElseSucceed(() => null))
        return snapshot?.incomplete === true
      })

    const currentPlan = (key: VmSetupKey) =>
      Effect.gen(function* () {
        const record = yield* readStatus(key)
        const context = record?.launchContext
        if (record === null || context === null || context === undefined)
          return null
        return {
          record,
          context,
          plan: yield* plan({ ...key, guestTarget: context.guestTarget }),
        }
      })

    const supersede = (key: VmSetupKey) =>
      Effect.gen(function* () {
        const building = (yield* Ref.get(running)).get(keyOf(key))?.building
        if (building === undefined || building === null) return
        const next = yield* currentPlan(key)
        if ((next?.plan?.planDigest ?? null) !== building.planDigest)
          yield* Deferred.succeed(building.superseded, undefined)
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "VM setup could not read the changed plan, so a running prebuild goes on.",
            { ...key, error: error.message },
          ),
        ),
      )

    const prebuildOnce = (key: VmSetupKey, force: boolean) =>
      Effect.gen(function* () {
        const found = yield* currentPlan(key)
        if (found === null) return yield* Effect.void
        const { record, context, plan: current } = found
        const superseded = yield* Deferred.make<void>()
        const raced = yield* Ref.modify(running, (existing) => {
          const entry = existing.get(keyOf(key))
          return entry === undefined
            ? ([false, existing] as const)
            : ([
                entry.again,
                new Map(existing).set(keyOf(key), {
                  ...entry,
                  building: {
                    planDigest: current?.planDigest ?? null,
                    superseded,
                  },
                }),
              ] as const)
        })
        if (raced) yield* supersede(key)
        const at = yield* now
        const stale =
          current === null
            ? false
            : yield* snapshotEvicted(record, {
                spaceId: key.spaceId,
                plan: current,
              })
        if (
          record.state === "ready" &&
          (record.planDigest !== (current?.planDigest ?? null) || stale)
        )
          yield* recording.withPermits(1)(
            Effect.gen(function* () {
              const latest = yield* repository
                .status(key)
                .pipe(Effect.orElseSucceed(() => null))
              if (
                latest?.state === "ready" &&
                (latest.planDigest !== (current?.planDigest ?? null) || stale)
              )
                yield* writeStatus(
                  {
                    ...latest,
                    state: "expired",
                    updatedAt: isoAt(at),
                  },
                  latest,
                )
            }),
          )
        if (current === null || Option.isNone(prebuilder))
          return yield* Effect.void
        if (
          !vmSetupPrebuildDue({
            record,
            plan: {
              planDigest: current.planDigest,
              setupSectionCount: current.setupSections.length,
            },
            nowEpochMs: at,
            force,
            snapshotEvicted:
              stale ||
              (yield* snapshotIncomplete(record, {
                spaceId: key.spaceId,
                plan: current,
              })),
            lastFailedAttempt: yield* failedOnThisBase(key),
          })
        )
          return yield* Effect.void
        const baseAtStart = yield* Ref.get(baseGeneration)
        yield* clearSharedFailure(current.assembledDigest)
        const built = yield* Effect.raceFirst(
          Effect.scoped(
            prebuilder.value.prebuild({
              ...key,
              plan: current,
              context,
              report: ({ outcome, receipts }) =>
                report({ key, plan: current, outcome, receipts }).pipe(
                  Effect.tap(() =>
                    outcome._tag === "failed"
                      ? Ref.update(sharedFailures, (existing) => {
                          const next = new Map(existing)
                          next.set(current.assembledDigest, {
                            outcome,
                            receipts,
                          })
                          return capMap(next, MAX_TRACKED_VM_SETUP_ENTRIES)
                        })
                      : outcome._tag === "ready"
                        ? clearSharedFailure(current.assembledDigest)
                        : Effect.void,
                  ),
                ),
              joinBuild,
            }),
          ).pipe(Effect.exit),
          Deferred.await(superseded).pipe(Effect.as(null)),
        )
        const after = yield* readStatus(key).pipe(
          Effect.orElseSucceed(() => null),
        )
        if (built === null) {
          if (
            after?.state === "building" &&
            after.planDigest === current.planDigest
          )
            yield* report({
              key,
              plan: current,
              outcome: {
                _tag: "aborted",
                planDigest: current.planDigest,
                message:
                  "The Space's VM setup changed while this prebuild ran, so it was stopped and the changed setup is prebuilt next.",
              },
              receipts: [],
            })
          return yield* Effect.void
        }
        if (Exit.isFailure(built) && Cause.hasInterruptsOnly(built.cause))
          return yield* Effect.interrupt
        const ready =
          Exit.isSuccess(built) &&
          after?.state === "ready" &&
          after.planDigest === current.planDigest &&
          after.snapshotRef !== null
        if (ready) {
          yield* clearSharedFailure(current.assembledDigest)
          yield* Ref.update(sectionRetries, (existing) => {
            if (!existing.has(keyOf(key))) return existing
            const next = new Map(existing)
            next.delete(keyOf(key))
            return next
          })
        }
        yield* Ref.update(attempts, (existing) => {
          const next = new Map(existing)
          if (ready || (Exit.isFailure(built) && foundNoRoom(built.cause)))
            next.delete(keyOf(key))
          else
            next.set(keyOf(key), {
              planDigest: current.planDigest,
              atEpochMs: at,
              baseGeneration: baseAtStart,
            })
          return next
        })
        if (Exit.isFailure(built)) {
          const noRoom = foundNoRoom(built.cause)
          const shared = noRoom
            ? undefined
            : (yield* Ref.get(sharedFailures)).get(current.assembledDigest)
          if (after?.state !== "failed" && shared !== undefined)
            yield* report({
              key,
              plan: current,
              outcome: { ...shared.outcome, planDigest: current.planDigest },
              receipts: shared.receipts,
            })
          else if (after !== null && after.log === record.log && !noRoom)
            yield* report({
              key,
              plan: current,
              outcome: {
                _tag: "unavailable",
                planDigest: current.planDigest,
                message: `VM setup could not start: ${causeMessage(built.cause)}`,
              },
              receipts: [],
            })
          return yield* Effect.failCause(built.cause)
        }
        return yield* Effect.void
      })

    const failedTry = (key: VmSetupKey, error: Error): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (error instanceof PlaceError && error.code === "resource_exhausted")
          return yield* Effect.logWarning(
            "VM setup prebuild found no room; it is built at the next change or snapshot sweep.",
            { ...key, error: error.message },
          )
        const record = yield* repository
          .status(key)
          .pipe(Effect.orElseSucceed(() => null))
        if (record?.state === "failed" && record.failedSection !== null)
          return yield* failedSectionTry(key, record, error)
        const message = error.message.slice(0, VM_SETUP_FAILURE_MAX_CHARACTERS)
        const planDigest = record?.planDigest ?? null
        const tries = yield* Ref.modify(failing, (current) => {
          const last = current.get(keyOf(key))
          const counted = last?.planDigest === planDigest ? last.tries + 1 : 1
          return [
            counted,
            new Map(current).set(keyOf(key), {
              planDigest,
              tries: counted,
              message,
            }),
          ] as const
        })
        yield* Effect.logWarning(
          tries < VM_SETUP_PREBUILD_TRIES
            ? "VM setup prebuild did not complete; it is tried again."
            : "VM setup prebuild failed each try; a Task waiting on this place is told why.",
          { ...key, tries, error: message },
        )
        if (tries < VM_SETUP_PREBUILD_TRIES)
          return yield* Effect.forkIn(
            Effect.sleep(VM_SETUP_PREBUILD_RETRY_SPACING).pipe(
              Effect.andThen(schedulePrebuild(key, true)),
            ),
            scope,
          ).pipe(Effect.asVoid)
        if (record === null) return yield* Effect.void
        return yield* recording.withPermits(1)(
          Effect.gen(function* () {
            const latest = yield* repository
              .status(key)
              .pipe(Effect.orElseSucceed(() => null))
            if (latest === null || latest.state === "ready") return
            yield* writeStatus(
              {
                ...latest,
                state: "failed",
                failedSection: null,
                builtAt: null,
                snapshotRef: null,
                ...boundedLog(
                  latest.log,
                  `VM setup stopped after ${tries} failed tries in a row; the last: ${message}\n`,
                ),
                updatedAt: isoAt(yield* now),
              },
              latest,
            )
          }),
        )
      })

    const failedSectionTry = (
      key: VmSetupKey,
      record: SpaceVmSetupStatusRecord,
      error: Error,
    ) =>
      Effect.gen(function* () {
        const planDigest = record.planDigest
        if (
          record.failedSection?.source.kind === "space" ||
          planDigest === null
        )
          return yield* Effect.logWarning(
            "VM setup prebuild stopped at a failed section.",
            { ...key, error: error.message },
          )
        const tries = yield* Ref.modify(sectionRetries, (current) => {
          const last = current.get(keyOf(key))
          const counted = last?.planDigest === planDigest ? last.tries + 1 : 1
          return [
            counted,
            new Map(current).set(keyOf(key), { planDigest, tries: counted }),
          ] as const
        })
        const spacing = VM_SETUP_SECTION_RETRY_SPACINGS[tries - 1]
        if (spacing === undefined)
          return yield* Effect.logWarning(
            "VM setup prebuild stopped at a failed plugin section again; it is built again when a Task waits on this VM or the VM's image changes.",
            { ...key, builds: tries, error: error.message },
          )
        yield* Effect.logWarning(
          "VM setup prebuild stopped at a failed plugin section; it is built again after a pause, since a section that fetches from the network can fail for a while.",
          {
            ...key,
            code: "vm_setup_section_retry",
            build: tries,
            of: VM_SETUP_SECTION_RETRY_SPACINGS.length + 1,
            after: spacing,
            error: error.message,
          },
        )
        yield* recording.withPermits(1)(
          Effect.gen(function* () {
            const latest = yield* repository
              .status(key)
              .pipe(Effect.orElseSucceed(() => null))
            if (latest?.state !== "failed" || latest.planDigest !== planDigest)
              return
            yield* writeStatus(
              {
                ...latest,
                ...boundedLog(
                  latest.log,
                  `VM setup is built again in ${spacing} (build ${tries + 1} of ${VM_SETUP_SECTION_RETRY_SPACINGS.length + 1}), since a plugin's section failed.\n`,
                ),
                updatedAt: isoAt(yield* now),
              },
              latest,
            )
          }),
        )
        return yield* Effect.forkIn(
          Effect.sleep(spacing).pipe(
            Effect.andThen(
              Effect.gen(function* () {
                const latest = (yield* Ref.get(sectionRetries)).get(keyOf(key))
                const current = yield* readStatus(key).pipe(
                  Effect.orElseSucceed(() => null),
                )
                if (
                  latest?.planDigest !== planDigest ||
                  latest.tries !== tries ||
                  current?.state !== "failed" ||
                  current.planDigest !== planDigest ||
                  current.failedSection === null ||
                  current.failedSection.source.kind === "space" ||
                  (yield* Ref.get(running)).has(keyOf(key))
                )
                  return
                yield* retryBuild(key)
              }),
            ),
          ),
          scope,
        ).pipe(Effect.asVoid)
      })

    const attachedHere = (key: VmSetupKey) =>
      Effect.gen(function* () {
        const here = yield* attachments.localComputerId
        const space = yield* attachments.forSpace(key.spaceId)
        return (space.places?.attached ?? []).some(
          (attached) =>
            attached.placeId === key.placeId &&
            attached.computer.computerId === here,
        )
      }).pipe(Effect.orElseSucceed(() => false))

    const schedulePrebuild = (
      key: VmSetupKey,
      force: boolean,
    ): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (
          (yield* attachments.managedDenial({
            spaceId: key.spaceId,
            placeId: key.placeId,
          })) !== undefined ||
          !(yield* attachedHere(key))
        )
          return
        const id = keyOf(key)
        const started = yield* Ref.modify(running, (current) => {
          const entry = current.get(id)
          return entry === undefined
            ? ([
                true,
                new Map(current).set(id, {
                  again: false,
                  againForced: false,
                  building: null,
                }),
              ] as const)
            : ([
                false,
                new Map(current).set(id, {
                  ...entry,
                  again: true,
                  againForced: entry.againForced || force,
                }),
              ] as const)
        })
        if (!started) {
          yield* supersede(key)
          return
        }
        const loop = (forced: boolean): Effect.Effect<void> =>
          Effect.gen(function* () {
            const failed = yield* prebuildOnce(key, forced).pipe(
              Effect.withSpan("vm-setup.prebuild", {
                attributes: {
                  spaceId: key.spaceId,
                  placeId: key.placeId,
                  force: forced,
                },
              }),
              Effect.as(false),
              Effect.catch((error) =>
                failedTry(key, error).pipe(Effect.as(true)),
              ),
            )
            const again = yield* Ref.modify(running, (current) => {
              const pending = current.get(id)
              const next = new Map(current)
              if (pending?.again === true)
                next.set(id, {
                  again: false,
                  againForced: false,
                  building: null,
                })
              else next.delete(id)
              return [
                pending?.again === true ? pending.againForced : null,
                next,
              ] as const
            })
            if (failed) yield* PubSub.publish(readinessChanged, key)
            if (again !== null) yield* loop(again)
          })
        yield* Effect.forkIn(
          loop(force).pipe(
            Effect.onExit((exit) =>
              Exit.isSuccess(exit)
                ? Effect.void
                : Ref.update(running, (current) => {
                    if (!current.has(id)) return current
                    const next = new Map(current)
                    next.delete(id)
                    return next
                  }),
            ),
            Effect.updateContext((_: Context.Context<never>) => layerContext),
          ),
          scope,
        )
      })

    const inputsChanged: VmSetupServiceApi["inputsChanged"] = (input) =>
      Effect.gen(function* () {
        if (input.baseChanged === true) {
          yield* Ref.update(baseGeneration, (generation) => generation + 1)
          yield* Ref.set(failing, new Map())
          yield* Ref.set(sharedFailures, new Map())
        }
        yield* PubSub.publish(
          changed,
          input.spaceId === undefined ? {} : { spaceId: input.spaceId },
        )
        const records = (yield* repository.statusesWithLaunchContext).filter(
          (record) =>
            input.spaceId === undefined || record.spaceId === input.spaceId,
        )
        for (const record of records) yield* schedulePrebuild(record, false)
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "VM setup inputs changed but the affected Spaces could not be read.",
            { error: error.message },
          ),
        ),
      )

    const snapshotSweep: VmSetupServiceApi["snapshotSweep"] = Effect.gen(
      function* () {
        for (const record of yield* repository.statusesWithLaunchContext)
          yield* schedulePrebuild(record, false)
      },
    ).pipe(
      Effect.catch((error) =>
        Effect.logWarning("VM setup snapshot sweep could not read statuses.", {
          error: error.message,
        }),
      ),
    )

    const retryBuild = (key: VmSetupKey) =>
      Effect.gen(function* () {
        yield* forgetFailures(key)
        const current = yield* currentPlan(key).pipe(
          Effect.orElseSucceed(() => null),
        )
        if (current?.plan !== null && current?.plan !== undefined)
          yield* clearSharedFailure(current.plan.assembledDigest)
        yield* recording.withPermits(1)(
          Effect.gen(function* () {
            const record = yield* repository
              .status(key)
              .pipe(Effect.orElseSucceed(() => null))
            const at = yield* now
            if (record?.state === "failed")
              yield* writeStatus(
                {
                  ...record,
                  state: "none",
                  failedSection: null,
                  updatedAt: isoAt(at),
                },
                record,
              )
          }),
        )
        yield* schedulePrebuild(key, true)
      })

    const expire: VmSetupServiceApi["expire"] = (key) =>
      Effect.gen(function* () {
        const expired = yield* recording.withPermits(1)(
          Effect.gen(function* () {
            const record = yield* readStatus(key)
            if (record?.state !== "ready" || record.snapshotRef === null)
              return false
            yield* writeStatus(
              { ...record, state: "expired", updatedAt: isoAt(yield* now) },
              record,
            )
            return true
          }),
        )
        if (!expired) return false
        yield* schedulePrebuild(key, false)
        return true
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning(
            "A Space's VM setup that no longer fits its VM could not be marked for a rebuild.",
            { ...key, error: error.message },
          ).pipe(Effect.as(false)),
        ),
      )

    const readinessFor = (key: VmSetupKey) =>
      Effect.gen(function* () {
        if ((yield* declaredFor(key))?.joined !== undefined)
          return { setup: null, waits: false } satisfies VmSetupReadiness
        const script = yield* attachments
          .attachment(key)
          .pipe(
            Effect.mapError(
              unavailable("Space VM setup script is unreadable."),
            ),
          )
        return vmSetupReadiness({
          record: yield* readStatus(key),
          sources: vmSetupPluginSections(yield* sourcesFor(key)),
          spaceScript: script?.setupScript ?? "",
        })
      })

    const waitFor: VmSetupServiceApi["waitFor"] = ({ attemptId, ...key }) =>
      Effect.gen(function* () {
        if (!(yield* readinessFor(key)).waits) return { kind: "none" } as const
        const record = yield* readStatus(key)
        if (record === null) return { kind: "waits", reason: null } as const
        const inFlight = (yield* Ref.get(running)).has(keyOf(key))
        const streak = (yield* Ref.get(failing)).get(keyOf(key))
        const section = record.state === "failed" ? record.failedSection : null
        if (section?.source.kind === "space")
          return {
            kind: "waits",
            reason: `its setup script's ${sectionOutcome(section)}, and it runs once the script is fixed and the setup is rebuilt`,
          } as const
        const failure =
          section !== null
            ? sectionOutcome(section)
            : (streak?.message ??
              (record.state === "failed" ? lastLogLine(record.log) : null))
        if (failure === null) return { kind: "waits", reason: null } as const
        const tries =
          section === null
            ? (streak?.tries ?? VM_SETUP_PREBUILD_TRIES)
            : VM_SETUP_PREBUILD_TRIES
        if (inFlight || tries < VM_SETUP_PREBUILD_TRIES)
          return {
            kind: "waits",
            reason: `its VM setup failed ${section === null ? `try ${tries} of ${VM_SETUP_PREBUILD_TRIES}` : "its last build"} and is built again: ${failure}`,
          } as const
        const first = yield* Ref.modify(retriedForAttempts, (current) => {
          const asked = `${keyOf(key)}:${attemptId}`
          if (current.has(asked)) return [false, current] as const
          const next = new Set(current)
          next.add(asked)
          return [true, capSet(next, MAX_TRACKED_VM_SETUP_ENTRIES)] as const
        })
        if (first) {
          yield* retryBuild(key)
          return {
            kind: "waits",
            reason: `its VM setup failed and is built again for this Task: ${failure}`,
          } as const
        }
        return {
          kind: "failed",
          failure: `This Space's VM setup for ${key.placeId} failed: ${section === null ? failure : vmSetupFailureMessage("vm_setup_failed", key.spaceId, section, record.log)}`,
        } as const
      })

    const callWait: VmSetupServiceApi["callWait"] = (key) =>
      Effect.gen(function* () {
        if (!(yield* readinessFor(key)).waits) return { kind: "none" } as const
        const record = yield* readStatus(key)
        if (
          record === null ||
          VM_SETUP_PROGRESSING_STATES.includes(record.state) ||
          (yield* Ref.get(running)).has(keyOf(key))
        )
          return { kind: "waits", reason: null } as const
        const section = record.state === "failed" ? record.failedSection : null
        const streak = (yield* Ref.get(failing)).get(keyOf(key))
        if (
          record.state === "failed" &&
          section === null &&
          (streak?.tries ?? VM_SETUP_PREBUILD_TRIES) < VM_SETUP_PREBUILD_TRIES
        )
          return { kind: "waits", reason: null } as const
        const failure =
          section !== null
            ? vmSetupFailureMessage(
                "vm_setup_failed",
                key.spaceId,
                section,
                record.log,
              )
            : (streak?.message ??
              lastLogLine(record.log) ??
              `its setup reads ${record.state}`)
        return {
          kind: "failed",
          failure: `This Space's VM setup for ${key.placeId} failed: ${failure}`,
        } as const
      })

    return VmSetupService.of({
      plan,
      admit,
      report,
      rememberLaunchContext,
      joinBuild,
      expire,
      status: (key) =>
        Effect.gen(function* () {
          const record = yield* readStatus(key)
          return projectVmSetupStatus({
            key,
            record,
            snapshotEvicted: yield* snapshotEvicted(record),
          })
        }),
      pluginSections: (spaceId) =>
        sources.list(spaceId).pipe(Effect.map(vmSetupPluginSections)),
      waitFor,
      callWait,
      retry: (key) =>
        Effect.gen(function* () {
          yield* retryBuild(key)
          return projectVmSetupStatus({
            key,
            record: yield* readStatus(key),
          })
        }),
      inputsChanged,
      changes: Stream.fromPubSub(changed),
      snapshotSweep,
      readiness: readinessFor,
      readinessChanges: Stream.fromPubSub(readinessChanged),
      outdates: (input) =>
        repository.spaceStates(input.spaceId).pipe(
          Effect.map((states) =>
            states.some((setup) =>
              setup.state === "ready"
                ? setup.builtAt !== null && setup.builtAt > input.since
                : setup.placeId === input.placeId,
            ),
          ),
          Effect.mapError(unavailable("The Space's VM setups are unreadable.")),
        ),
    })
  }),
)

export const keptOutdatedBySetup = (input: {
  readonly spaceId: string
  readonly placeId: string
  readonly since: string
}) =>
  Effect.serviceOption(VmSetupService).pipe(
    Effect.flatMap((service) =>
      Option.isNone(service)
        ? Effect.succeed(false)
        : service.value.outdates(input),
    ),
    Effect.catch((error) =>
      Effect.logWarning(
        "Whether a VM setup changed since a Task's place was kept could not be read, so the kept place takes the turn.",
        { ...input, error: error.message },
      ).pipe(Effect.as(false)),
    ),
  )

export const setupWaitFor = (
  input: VmSetupKey & { readonly attemptId: string },
) =>
  Effect.serviceOption(VmSetupService).pipe(
    Effect.flatMap(
      (service): Effect.Effect<VmSetupWait, VmSetupUnavailableError> =>
        Option.isNone(service)
          ? Effect.succeed({ kind: "none" })
          : service.value.waitFor(input),
    ),
    Effect.catch((error) =>
      Effect.logWarning(
        "Whether a Space's VM setup holds a Task up could not be read, so the Task is placed as if it did not.",
        {
          spaceId: input.spaceId,
          placeId: input.placeId,
          error: error.message,
        },
      ).pipe(Effect.as<VmSetupWait>({ kind: "none" })),
    ),
  )

export function startVmSetupSnapshotSweep() {
  return Effect.gen(function* () {
    const service = yield* Effect.serviceOption(VmSetupService)
    if (Option.isNone(service)) return
    yield* Effect.forkScoped(
      service.value.snapshotSweep.pipe(
        survivingARound(
          "vm_setup_snapshot_sweep_died",
          "A VM setup snapshot sweep died; the next sweep runs after its interval.",
        ),
        Effect.andThen(Effect.sleep(VM_SETUP_SNAPSHOT_SWEEP_INTERVAL)),
        Effect.forever,
      ),
    )
  })
}
