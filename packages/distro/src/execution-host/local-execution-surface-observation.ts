import { statfs } from "node:fs/promises"
import { cpus, freemem, totalmem } from "node:os"
import { observeHostAvailableMemoryBytes } from "@outer/services/host-process"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  PlaceCapabilityReportSchema,
  type PlaceCapabilityReport,
} from "@outer/services/place"
import {
  Clock,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Schema,
} from "effect"
import { FileSystem } from "effect/FileSystem"
import { ProductDistributionService } from "#outer/distribution/product-distribution"
import { type ExecutionSurfaceOfferObservation } from "#outer/execution-host/execution-surface-offer-producer"
import { executionSurfacePlacementContentAddress } from "#outer/execution-host/capability-placement"
import {
  PlaceRegistry,
  type PlaceRegistryApi,
  HOST_PROCESS_MEMORY_SHARE,
} from "#outer/execution-host/registry"
import { RuntimePackSurfaceAvailability } from "#outer/runtime-packs/surface-availability"
import {
  observePlaceRuntimePackAvailability,
  runtimePackSupplyFieldsForProfile,
} from "#outer/execution-host/runtime-pack-surface-observation"
import { LOCAL_EXECUTION_SURFACE_OFFER_ID_SCHEMA_VERSION } from "@outer/services/execution-host"
import * as Crypto from "@outer/utils/crypto"

type StorageObservation = {
  readonly totalBytes: number
  readonly availableBytes: number
}

type ObservedLocalExecutionSurface = {
  readonly offerId: string
  readonly targetComputerId: string
  readonly observation: Omit<
    ExecutionSurfaceOfferObservation,
    "generation" | "offerId"
  >
  readonly observationExpiresAt: string
  readonly presenceExpiresAt: string
}

type ObservedLocalExecutionSurfaces = {
  readonly observedAt: string
  readonly observationExpiresAt: string
  readonly under: (
    lawFrontierDigest: string,
  ) => Effect.Effect<
    ReadonlyArray<ObservedLocalExecutionSurface>,
    LocalExecutionSurfaceObservationError
  >
}

type LocalExecutionSurfaceObservationApi = {
  readonly observe: (input: {
    readonly gatewayGeneration: number
    readonly observedAt: string
  }) => Effect.Effect<
    ObservedLocalExecutionSurfaces,
    LocalExecutionSurfaceObservationError
  >
}

export class LocalExecutionSurfaceObservation extends EffectContext.Service<
  LocalExecutionSurfaceObservation,
  LocalExecutionSurfaceObservationApi
>()("@outer/distro/LocalExecutionSurfaceObservation") {}

export class LocalExecutionSurfaceObservationError extends Data.TaggedError(
  "LocalExecutionSurfaceObservationError",
)<{
  readonly code:
    | "authority_unavailable"
    | "capacity_unavailable"
    | "durability_unavailable"
    | "provider_unavailable"
  readonly message: string
  readonly cause?: unknown
}> {}

function observationError(
  code: LocalExecutionSurfaceObservationError["code"],
  message: string,
  cause?: unknown,
) {
  return new LocalExecutionSurfaceObservationError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function addMilliseconds(instant: string, durationMs: number) {
  return new Date(Date.parse(instant) + durationMs).toISOString()
}

function observeStorage(databasePath: string) {
  return Effect.tryPromise({
    try: async (): Promise<StorageObservation> => {
      const observed = await statfs(databasePath)
      const totalBytes = observed.blocks * observed.bsize
      const availableBytes = observed.bavail * observed.bsize
      if (
        !Number.isSafeInteger(totalBytes) ||
        totalBytes <= 0 ||
        !Number.isSafeInteger(availableBytes) ||
        availableBytes < 0 ||
        availableBytes > totalBytes
      )
        throw new Error("The local durable filesystem is not observable.")
      return { totalBytes, availableBytes }
    },
    catch: (cause) =>
      observationError(
        "durability_unavailable",
        "The local execution-surface durable sink could not be observed.",
        cause,
      ),
  })
}

function observeAvailableMemoryBytes(totalMemoryBytes: number) {
  return observeHostAvailableMemoryBytes.pipe(
    Effect.map((observed) =>
      observed === null
        ? freemem()
        : Math.max(0, Math.min(totalMemoryBytes, observed)),
    ),
  )
}

function localOfferId(input: {
  readonly authorityId: string
  readonly lawFrontierDigest: string
  readonly computerId: string
  readonly providerFingerprint: string
  readonly profileFingerprint: string
}) {
  return executionSurfacePlacementContentAddress(
    LOCAL_EXECUTION_SURFACE_OFFER_ID_SCHEMA_VERSION,
    input,
  ).pipe(Effect.map((digest) => `local-surface-offer:${digest}`))
}

type ReadRegistration = {
  readonly pluginId: string | undefined
  readonly report: PlaceCapabilityReport
  readonly hostProcess: boolean
}

const profileIdsOf = (report: PlaceCapabilityReport) =>
  report.profiles
    .map((profile) => profile.profileId)
    .sort()
    .join("\n")

const sharesProfiles = (
  left: PlaceCapabilityReport,
  right: PlaceCapabilityReport,
) =>
  left.provider.providerId === right.provider.providerId &&
  left.profiles.some((profile) =>
    right.profiles.some((other) => other.profileId === profile.profileId),
  )

const liveRegistrations = (read: ReadonlyArray<ReadRegistration>) =>
  read.reduce<ReadonlyArray<ReadRegistration>>(
    (kept, entry) => [
      ...kept.filter((earlier) =>
        entry.pluginId === undefined
          ? earlier.pluginId !== undefined ||
            !sharesProfiles(earlier.report, entry.report)
          : earlier.pluginId !== entry.pluginId ||
            earlier.report.provider.providerId !==
              entry.report.provider.providerId,
      ),
      entry,
    ],
    [],
  )

const providersAmbiguous = (reports: ReadonlyArray<ReadRegistration>) =>
  reports.some((entry, index) =>
    reports.some(
      (other, otherIndex) =>
        otherIndex !== index &&
        other.report.provider.providerId === entry.report.provider.providerId &&
        (entry.pluginId !== undefined || other.pluginId !== undefined),
    ),
  )

function observeLocalProviders(
  registry: Pick<PlaceRegistryApi, "list" | "read">,
) {
  return Effect.gen(function* () {
    const read = (yield* Effect.forEach(
      (yield* registry.list).filter(
        (entry) =>
          entry.executionScope !== "control_plane" &&
          entry.offerPermitted &&
          entry.presenceLive &&
          entry.capacityAvailable &&
          entry.unavailableReason === undefined,
      ),
      (entry) =>
        registry.read(entry).pipe(
          Effect.flatMap(
            Schema.decodeUnknownEffect(PlaceCapabilityReportSchema, {
              onExcessProperty: "error",
            }),
          ),
          Effect.map((report) => [
            {
              pluginId: entry.pluginId,
              report,
              hostProcess: entry.hostProcess === true,
            },
          ]),
          Effect.catch(() => Effect.succeed(Array<ReadRegistration>())),
        ),
      { concurrency: 1 },
    )).flat()
    const reports = liveRegistrations(read)
    if (providersAmbiguous(reports))
      return yield* Effect.fail(
        observationError(
          "provider_unavailable",
          "A local place provider has ambiguous live registrations.",
        ),
      )
    return reports
      .map(({ report, hostProcess }) => ({ report, hostProcess }))
      .sort(
        (left, right) =>
          left.report.provider.providerId.localeCompare(
            right.report.provider.providerId,
          ) ||
          profileIdsOf(left.report).localeCompare(profileIdsOf(right.report)),
      )
  })
}

export const localExecutionSurfaceObservationLayer = Layer.effect(
  LocalExecutionSurfaceObservation,
  Effect.gen(function* () {
    const distribution = yield* ProductDistributionService
    const registry = yield* PlaceRegistry
    const database = yield* SqliteGatewayDatabase
    const crypto = yield* Crypto.Crypto
    const fileSystem = yield* FileSystem
    const runtimePacks = yield* RuntimePackSurfaceAvailability
    const completed = <A, E>(effect: Effect.Effect<A, E, Crypto.Crypto>) =>
      effect.pipe(
        Effect.provideService(Crypto.Crypto, crypto),
        Effect.mapError((cause) =>
          cause instanceof LocalExecutionSurfaceObservationError
            ? cause
            : observationError(
                "capacity_unavailable",
                "The local execution-surface observation could not be completed.",
                cause,
              ),
        ),
      )

    return LocalExecutionSurfaceObservation.of({
      observe: ({ gatewayGeneration, observedAt: requestedAt }) =>
        Effect.gen(function* () {
          const authority =
            distribution.executionHostPolicy.rules.surfaceOfferAuthority
          if (!authority) {
            return yield* Effect.fail(
              observationError(
                "authority_unavailable",
                "The Product has no ratified local execution-surface offer authority.",
              ),
            )
          }
          const requestedAtEpoch = Date.parse(requestedAt)
          if (
            !Number.isSafeInteger(gatewayGeneration) ||
            gatewayGeneration < 1 ||
            !Number.isFinite(requestedAtEpoch) ||
            new Date(requestedAtEpoch).toISOString() !== requestedAt
          ) {
            return yield* Effect.fail(
              observationError(
                "authority_unavailable",
                "Local offer observation requires an exact Gateway generation and canonical instant.",
              ),
            )
          }
          if (
            database.path === ":memory:" ||
            !(yield* fileSystem.exists(database.path))
          ) {
            return yield* Effect.fail(
              observationError(
                "durability_unavailable",
                "A file-backed current sink is required before a local offer can advertise durable continuation.",
              ),
            )
          }
          const reports = yield* observeLocalProviders(registry)
          const fullComputerAvailability = new Map<
            string,
            Effect.Success<ReturnType<typeof runtimePacks.observe>>
          >()
          const profiles = yield* Effect.forEach(
            reports.flatMap(({ report, hostProcess }) =>
              [...report.profiles]
                .sort((left, right) =>
                  left.profileId.localeCompare(right.profileId),
                )
                .flatMap((profile) =>
                  profile.place === undefined
                    ? []
                    : [
                        {
                          report,
                          hostProcess,
                          profile,
                          place: profile.place,
                        },
                      ],
                ),
            ),
            ({ report, hostProcess, profile, place }) =>
              Effect.gen(function* () {
                const runtimePackAvailability =
                  yield* observePlaceRuntimePackAvailability({
                    profile,
                    fullComputer: () =>
                      Effect.gen(function* () {
                        const request = {
                          selectedComputerId:
                            report.provider.locus.computer.computerId,
                        }
                        const key = JSON.stringify(request)
                        const retained = fullComputerAvailability.get(key)
                        if (retained !== undefined) return retained
                        const available = yield* runtimePacks.observe(request)
                        fullComputerAvailability.set(key, available)
                        return available
                      }),
                  })
                return {
                  report,
                  hostProcess,
                  profile,
                  place,
                  runtimePackAvailability,
                }
              }),
            { concurrency: 1 },
          )
          const observedAt = new Date(
            Math.max(requestedAtEpoch, yield* Clock.currentTimeMillis),
          ).toISOString()
          const storage = yield* observeStorage(database.path)
          const cpuCount = cpus().length
          const memoryTotal = totalmem()
          const memoryAvailable =
            yield* observeAvailableMemoryBytes(memoryTotal)
          if (cpuCount < 1 || memoryTotal < 1 || memoryAvailable < 0) {
            return yield* Effect.fail(
              observationError(
                "capacity_unavailable",
                "The local platform did not return a valid live capacity observation.",
              ),
            )
          }
          const observationExpiresAt = addMilliseconds(
            observedAt,
            authority.timing.observationFreshnessMs,
          )
          const presenceExpiresAt = addMilliseconds(
            observedAt,
            authority.timing.presenceLeaseMs,
          )
          const expiresAt = addMilliseconds(
            observedAt,
            authority.timing.offerLifetimeMs,
          )
          const surfaces = yield* Effect.forEach(
            profiles,
            ({
              report,
              hostProcess,
              profile,
              place,
              runtimePackAvailability,
            }) =>
              Effect.gen(function* () {
                const sized = profile.placeCapabilities?.defaultAttemptCapacity
                const attemptSize = {
                  cpuMillis: sized?.cpuMillis ?? 1_000,
                  memoryBytes:
                    sized?.memoryBytes ??
                    Math.max(1, Math.floor(memoryAvailable / cpuCount)),
                  storageBytes:
                    sized?.storageBytes ??
                    Math.max(1, Math.floor(storage.availableBytes / cpuCount)),
                }
                const attempts =
                  profile.availableConcurrentAttempts ??
                  (hostProcess
                    ? Math.max(
                        1,
                        Math.floor(
                          (memoryTotal * HOST_PROCESS_MEMORY_SHARE) /
                            attemptSize.memoryBytes,
                        ),
                      )
                    : null)
                const capacityObservation = {
                  gatewayGeneration,
                  providerReportFingerprint:
                    yield* executionSurfacePlacementContentAddress(
                      "outer.local-execution-surface-capability-report.v1",
                      report,
                    ),
                  profileFingerprint: profile.profileFingerprint,
                  attempts,
                  attemptSize,
                  observedAt,
                }
                return {
                  identity: {
                    authorityId: authority.authorityId,
                    computerId: report.provider.locus.computer.computerId,
                    providerFingerprint: report.provider.providerFingerprint,
                    profileFingerprint: profile.profileFingerprint,
                  },
                  described: {
                    profile: {
                      ...(profile.placeCapabilities === undefined
                        ? {}
                        : {
                            placeCapabilities: profile.placeCapabilities,
                          }),
                      providerId: report.provider.providerId,
                      providerFingerprint: report.provider.providerFingerprint,
                      declaredProviderFingerprint:
                        report.provider.declaredProviderFingerprint,
                      profileId: profile.profileId,
                      profileFingerprint: profile.profileFingerprint,
                      place,
                      confinementClass: profile.confinementClass,
                      claims: profile.claims,
                      supportedCustodies: [...report.supportedCustodies],
                      workspaceKinds: [
                        ...profile.supportedWorkspaceKinds,
                      ].sort(),
                      supportedWorkspaceIsolationOwners: [
                        ...profile.supportedWorkspaceIsolationOwners,
                      ].sort(),
                      ...runtimePackSupplyFieldsForProfile(profile),
                      runtimePackAvailability,
                    },
                    capacity: {
                      maximumAttemptDurationMs:
                        authority.timing.maximumAttemptDurationMs,
                      attempts,
                      attemptSize,
                      observationContentAddress:
                        yield* executionSurfacePlacementContentAddress(
                          "outer.local-execution-surface-capacity-observation.v1",
                          capacityObservation,
                        ),
                      observedAt,
                    },
                    cost: {
                      costClass: authority.commercialReceipt.costClass,
                      currency: authority.commercialReceipt.currency,
                      priceMicrosPerHour:
                        authority.commercialReceipt.priceMicrosPerHour,
                    },
                    ownerPresence: {
                      kind: "present" as const,
                      leaseRef: `local-surface-presence:${authority.authorityId}:${gatewayGeneration}`,
                      expiresAt: presenceExpiresAt,
                    },
                  },
                }
              }),
            { concurrency: 1 },
          )
          return {
            observedAt,
            observationExpiresAt,
            under: (lawFrontierDigest: string) =>
              Effect.forEach(
                surfaces,
                ({ identity, described }) =>
                  localOfferId({ ...identity, lawFrontierDigest }).pipe(
                    Effect.map((offerId) => ({
                      offerId,
                      targetComputerId: identity.computerId,
                      observationExpiresAt,
                      presenceExpiresAt,
                      observation: {
                        ...described,
                        lawFrontierDigest,
                        issuedAt: observedAt,
                        expiresAt,
                      },
                    })),
                  ),
                { concurrency: 1 },
              ).pipe(completed),
          }
        }).pipe(completed),
    })
  }),
)
