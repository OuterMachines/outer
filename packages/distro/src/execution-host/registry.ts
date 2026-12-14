import type { PlaceGpusSchema } from "@outer/gate/contracts/place-requirements"
import type { ExecutionWorkspaceLease } from "@outer/gate/contracts/execution-host"
import type { WorkspaceIsolationOwner } from "@outer/gate/contracts/place"
import type { OfferedJoinedPlace } from "@outer/gate/contracts/space-places"
import {
  decodePlaceCapabilityReport,
  type PlaceCapabilityReport,
  PlaceError,
  type PlaceProfile,
  type PlaceProviderApi,
} from "@outer/services/place"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Data,
  Deferred,
  Duration,
  Effect,
  Context as EffectContext,
  Exit,
  Layer,
  PubSub,
  Ref,
  Stream,
  SubscriptionRef,
} from "effect"

const PlaceDiscoveryInFlight = EffectContext.Reference<ReadonlySet<string>>(
  "@outer/distro/PlaceDiscoveryInFlight",
  {
    defaultValue: () => new Set<string>(),
  },
)

const FIRST_REPORT_GRACE = Duration.millis(100)

export type JobGpuDiscovery = {
  readonly inventory: Effect.Effect<typeof PlaceGpusSchema.Type | undefined>
  readonly available: (
    device: string,
    minimumMemoryBytes?: number,
  ) => Effect.Effect<boolean>
}

export type RegisteredPlace = {
  readonly jobGpus?: (profile: PlaceProfile) => JobGpuDiscovery | undefined
  readonly registrationId: string
  readonly pluginId?: string
  readonly displayName?: string
  readonly scopeKey?: string
  readonly executionScope?: "control_plane"
  readonly hostProcess?: boolean
  readonly provider: PlaceProviderApi
  readonly offerPermitted: boolean
  readonly presenceLive: boolean
  readonly capacityAvailable: boolean
  readonly unavailableReason?: string
  readonly joined?: OfferedJoinedPlace
}

export type UnofferedPlace = {
  readonly registration: RegisteredPlace
  readonly reason?: string
}

export type ExecutionHostCandidate = {
  readonly candidateId: string
  readonly capabilities: PlaceCapabilityReport
  readonly profile: PlaceProfile
}

export type ResolvedPlace = {
  readonly registration: RegisteredPlace
  readonly candidate: ExecutionHostCandidate
}

export class PlaceRegistryError extends Data.TaggedError("PlaceRegistryError")<{
  readonly code:
    | "duplicate_registration"
    | "registration_missing"
    | "invalid_capabilities"
  readonly message: string
  readonly cause?: unknown
}> {}

export type PlaceRegistryApi = {
  readonly register: (
    registration: RegisteredPlace,
  ) => Effect.Effect<void, PlaceRegistryError>
  readonly unregister: (
    registrationId: string,
  ) => Effect.Effect<void, PlaceRegistryError>
  readonly list: Effect.Effect<ReadonlyArray<RegisteredPlace>>
  readonly read: (
    registration: RegisteredPlace,
  ) => PlaceProviderApi["capabilities"]
  readonly offeredCapabilities: (
    registration: RegisteredPlace,
  ) => PlaceProviderApi["capabilities"]
  readonly reported: (
    registrationId: string,
  ) => Effect.Effect<void, PlaceRegistryError>
  readonly changes: Stream.Stream<ReadonlyArray<RegisteredPlace>>
  readonly offersChanged: Stream.Stream<void>
  readonly unoffered: Effect.Effect<ReadonlyArray<UnofferedPlace>>
  readonly resolve: (input: {
    readonly executionScope?: "control_plane"
    readonly exactBinding: {
      readonly providerId: string
      readonly profileId: string
      readonly selectedComputerId: string
    }
  }) => Effect.Effect<ResolvedPlace, Error>
  readonly validatePreparedWorkspace: (input: {
    readonly resolved: ResolvedPlace
    readonly workspaceLease: ExecutionWorkspaceLease
    readonly workspaceIsolationOwner: WorkspaceIsolationOwner
  }) => Effect.Effect<void, Error>
}

export class PlaceRegistry extends EffectContext.Service<
  PlaceRegistry,
  PlaceRegistryApi
>()("@outer/distro/PlaceRegistry") {}

function placeMatchesExactBinding(input: {
  readonly candidate: ExecutionHostCandidate
  readonly binding: {
    readonly providerId: string
    readonly profileId: string
    readonly selectedComputerId: string
  }
}) {
  return (
    input.candidate.capabilities.provider.providerId ===
      input.binding.providerId &&
    input.candidate.profile.profileId === input.binding.profileId &&
    input.candidate.capabilities.provider.locus.computer.computerId ===
      input.binding.selectedComputerId
  )
}

type OfferedReport = {
  readonly provider: PlaceProviderApi
  readonly report: PlaceCapabilityReport
  readonly offer: string
  readonly text: string
  readonly refreshedAt: number
}

const offerOf = (report: PlaceCapabilityReport) =>
  canonicalJson({
    computer: report.provider.locus.computer.computerId,
    profiles: report.profiles.map((profile) => ({
      place: profile.place ?? null,
      confinement: profile.confinementClass,
      fingerprint: profile.profileFingerprint,
    })),
  })

const makePlaceRegistry = Effect.gen(function* () {
  const registrations = yield* SubscriptionRef.make(
    new Map<string, RegisteredPlace>(),
  )
  const offered = yield* Ref.make(new Map<string, OfferedReport>())
  const refusals = yield* Ref.make(new Map<string, string>())
  const refused = (registrationId: string, reason: string | undefined) =>
    Ref.update(refusals, (current) => {
      const next = new Map(current)
      if (reason === undefined) next.delete(registrationId)
      else next.set(registrationId, reason)
      return next
    })
  const refreshing = yield* Ref.make(new Map<string, PlaceProviderApi>())
  const isCurrent = (registration: RegisteredPlace) =>
    SubscriptionRef.get(registrations).pipe(
      Effect.map(
        (current) =>
          current.get(registration.registrationId)?.provider ===
          registration.provider,
      ),
    )
  const offerChanges = yield* PubSub.unbounded<void>()
  const announceWhen = (changed: boolean) =>
    changed ? PubSub.publish(offerChanges, undefined) : Effect.void
  const forget = (registrationId: string) =>
    Ref.modify(offered, (current) => {
      if (!current.has(registrationId)) return [false, current] as const
      const next = new Map(current)
      next.delete(registrationId)
      return [true, next] as const
    }).pipe(Effect.flatMap(announceWhen))
  const OFFERED_REFRESH_COOLDOWN_MS = 15_000
  const reread = (registration: RegisteredPlace) =>
    registration.provider.capabilities.pipe(
      Effect.flatMap((fresh) =>
        isCurrent(registration).pipe(
          Effect.flatMap((currentRegistration) =>
            !currentRegistration
              ? Effect.succeed(fresh)
              : Ref.modify(offered, (current) => {
                  const known = current.get(registration.registrationId)
                  const text = JSON.stringify(fresh)
                  const refreshedAt = Date.now()
                  if (
                    known !== undefined &&
                    known.provider === registration.provider &&
                    known.text === text
                  )
                    return [
                      { report: known.report, changed: false },
                      new Map(current).set(registration.registrationId, {
                        ...known,
                        refreshedAt,
                      }),
                    ] as const
                  const offer = offerOf(fresh)
                  return [
                    { report: fresh, changed: known?.offer !== offer },
                    new Map(current).set(registration.registrationId, {
                      provider: registration.provider,
                      report: fresh,
                      offer,
                      text,
                      refreshedAt,
                    }),
                  ] as const
                }).pipe(
                  Effect.tap(({ changed }) => announceWhen(changed)),
                  Effect.tap(() =>
                    refused(registration.registrationId, undefined),
                  ),
                  Effect.map(({ report }) => report),
                ),
          ),
        ),
      ),
      Effect.tapError((error) =>
        isCurrent(registration).pipe(
          Effect.flatMap((currentRegistration) =>
            !currentRegistration
              ? Effect.void
              : refused(registration.registrationId, error.message).pipe(
                  Effect.andThen(forget(registration.registrationId)),
                ),
          ),
        ),
      ),
    )
  type FirstRead = {
    readonly provider: PlaceProviderApi
    readonly report: Deferred.Deferred<PlaceCapabilityReport, PlaceError>
  }
  const firstReads = yield* Ref.make(new Map<string, FirstRead>())
  const startFirstRead = (registration: RegisteredPlace) =>
    Effect.gen(function* () {
      const id = registration.registrationId
      const fresh = yield* Deferred.make<PlaceCapabilityReport, PlaceError>()
      const reading = yield* Ref.modify(
        firstReads,
        (
          current,
        ): readonly [
          { readonly report: FirstRead["report"]; readonly started: boolean },
          Map<string, FirstRead>,
        ] => {
          const held = current.get(id)
          if (held !== undefined && held.provider === registration.provider)
            return [{ report: held.report, started: false }, current]
          return [
            { report: fresh, started: true },
            new Map(current).set(id, {
              provider: registration.provider,
              report: fresh,
            }),
          ]
        },
      )
      if (reading.started)
        yield* reread(registration).pipe(
          Effect.exit,
          Effect.flatMap((exit) => Deferred.done(fresh, exit)),
          Effect.ensuring(
            Ref.update(firstReads, (current) => {
              if (current.get(id)?.report !== fresh) return current
              const next = new Map(current)
              next.delete(id)
              return next
            }),
          ),
          Effect.forkDetach,
        )
      return reading.report
    })
  const firstRead = (registration: RegisteredPlace) =>
    startFirstRead(registration).pipe(
      Effect.flatMap((report) =>
        Deferred.await(report).pipe(
          Effect.timeoutOrElse({
            duration: FIRST_REPORT_GRACE,
            orElse: () =>
              Effect.fail(
                new PlaceError({
                  code: "provider_unavailable",
                  message: `${registration.displayName ?? registration.registrationId} has not said yet what it offers.`,
                  retryable: true,
                }),
              ),
          }),
        ),
      ),
    )
  const offeredCapabilities: PlaceRegistryApi["offeredCapabilities"] = (
    registration,
  ) =>
    Effect.gen(function* () {
      const id = registration.registrationId
      const known = (yield* Ref.get(offered)).get(id)
      if (known === undefined) return yield* firstRead(registration)
      if (known.provider !== registration.provider) {
        yield* startFirstRead(registration)
        return known.report
      }
      if (Date.now() - known.refreshedAt < OFFERED_REFRESH_COOLDOWN_MS)
        return known.report
      const started = yield* Ref.modify(refreshing, (current) =>
        current.get(id) === registration.provider
          ? ([false, current] as const)
          : ([true, new Map(current).set(id, registration.provider)] as const),
      )
      if (started)
        yield* reread(registration).pipe(
          Effect.ignore,
          Effect.ensuring(
            Ref.update(refreshing, (current) => {
              if (current.get(id) !== registration.provider) return current
              const next = new Map(current)
              next.delete(id)
              return next
            }),
          ),
          Effect.forkDetach,
        )
      return known.report
    })
  return PlaceRegistry.of({
    register: (registration) =>
      SubscriptionRef.modify(registrations, (current) => {
        if (current.has(registration.registrationId)) {
          return [false, current] as const
        }
        const next = new Map(current)
        next.set(registration.registrationId, registration)
        return [true, next] as const
      }).pipe(
        Effect.flatMap((registered) =>
          !registered
            ? Effect.fail(
                new PlaceRegistryError({
                  code: "duplicate_registration",
                  message: `Execution-cell host registration ${registration.registrationId} already exists.`,
                }),
              )
            : registration.executionScope === "control_plane"
              ? Effect.void
              : startFirstRead(registration).pipe(Effect.asVoid),
        ),
      ),
    unregister: (registrationId) =>
      SubscriptionRef.modify(registrations, (current) => {
        if (!current.has(registrationId)) {
          return [false, current] as const
        }
        const next = new Map(current)
        next.delete(registrationId)
        return [true, next] as const
      }).pipe(
        Effect.flatMap((unregistered) =>
          unregistered
            ? refused(registrationId, undefined).pipe(
                Effect.andThen(forget(registrationId)),
              )
            : Effect.fail(
                new PlaceRegistryError({
                  code: "registration_missing",
                  message: `Execution-cell host registration ${registrationId} does not exist.`,
                }),
              ),
        ),
      ),
    list: SubscriptionRef.get(registrations).pipe(
      Effect.map((current) =>
        [...current.values()].sort((left, right) =>
          left.registrationId.localeCompare(right.registrationId),
        ),
      ),
    ),
    read: reread,
    offeredCapabilities,
    reported: (registrationId) =>
      SubscriptionRef.modify(registrations, (current) => {
        const registration = current.get(registrationId)
        return registration === undefined
          ? ([false, current] as const)
          : ([
              true,
              new Map(current).set(registrationId, { ...registration }),
            ] as const)
      }).pipe(
        Effect.flatMap((known) =>
          known
            ? Effect.void
            : Effect.fail(
                new PlaceRegistryError({
                  code: "registration_missing",
                  message: `Execution-cell host registration ${registrationId} does not exist.`,
                }),
              ),
        ),
      ),
    changes: SubscriptionRef.changes(registrations).pipe(
      Stream.mapAccum(
        () => new Map<string, RegisteredPlace>(),
        (previous, current) =>
          [
            current,
            [
              [...current.values()].filter(
                (registration) =>
                  previous.get(registration.registrationId) !== registration,
              ),
            ],
          ] as const,
      ),
    ),
    offersChanged: Stream.fromPubSub(offerChanges),
    unoffered: Effect.gen(function* () {
      const current = yield* SubscriptionRef.get(registrations)
      const reported = yield* Ref.get(offered)
      const reasons = yield* Ref.get(refusals)
      return [...current.values()]
        .filter(
          (registration) =>
            registration.executionScope !== "control_plane" &&
            !reported.has(registration.registrationId),
        )
        .sort((left, right) =>
          left.registrationId.localeCompare(right.registrationId),
        )
        .map((registration) => {
          const reason = reasons.get(registration.registrationId)
          return reason === undefined
            ? { registration }
            : { registration, reason }
        })
    }),
    resolve: (input) =>
      Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(registrations)
        const binding = input.exactBinding
        const discoveryInFlight = yield* PlaceDiscoveryInFlight
        const found: Array<ResolvedPlace> = []
        const unavailable: Array<string> = []
        for (const registration of current.values()) {
          if (registration.executionScope !== input.executionScope) continue
          if (discoveryInFlight.has(registration.registrationId)) continue
          const discovered = yield* Effect.exit(
            registration.provider.capabilities.pipe(
              Effect.provideService(
                PlaceDiscoveryInFlight,
                new Set([...discoveryInFlight, registration.registrationId]),
              ),
            ),
          )
          if (Exit.isFailure(discovered)) continue
          const capabilities = yield* Effect.try({
            try: () => decodePlaceCapabilityReport(discovered.value),
            catch: (cause) =>
              new PlaceRegistryError({
                code: "invalid_capabilities",
                message: `Execution-host registration ${registration.registrationId} returned malformed capabilities.`,
                cause,
              }),
          })
          for (const profile of capabilities.profiles) {
            const candidate = {
              candidateId: `${registration.registrationId}:${profile.profileId}`,
              capabilities,
              profile,
            }
            if (!placeMatchesExactBinding({ candidate, binding })) continue
            if (
              registration.unavailableReason !== undefined ||
              !registration.offerPermitted ||
              !registration.presenceLive ||
              !registration.capacityAvailable
            ) {
              unavailable.push(
                registration.unavailableReason ??
                  `${registration.registrationId} is not taking Tasks right now.`,
              )
              continue
            }
            found.push({ registration, candidate })
          }
        }
        const [resolved] = found
        if (
          resolved === undefined ||
          new Set(
            found.map(
              ({ registration }) =>
                registration.pluginId ?? registration.registrationId,
            ),
          ).size !== 1
        )
          return yield* Effect.fail(
            new PlaceRegistryError({
              code: "registration_missing",
              message: [
                `Exact place binding ${binding.providerId}/${binding.profileId}/${binding.selectedComputerId} is unavailable or ambiguous.`,
                ...unavailable,
              ].join(" "),
            }),
          )
        return resolved
      }),
    validatePreparedWorkspace: (input) => {
      const profile = input.resolved.candidate.profile
      const lease = input.workspaceLease
      return profile.supportedWorkspaceIsolationOwners.includes(
        input.workspaceIsolationOwner,
      ) &&
        profile.supportedWorkspaceKinds.includes(lease.workspaceKind) &&
        lease.compatibleConfinementClasses.includes(profile.confinementClass) &&
        (lease.locusAffinity.kind === "any_compatible" ||
          canonicalJson(lease.locusAffinity.locus) ===
            canonicalJson(input.resolved.candidate.capabilities.provider.locus))
        ? Effect.void
        : Effect.fail(
            new PlaceRegistryError({
              code: "invalid_capabilities",
              message:
                "Prepared workspace substituted the admitted place owner, kind, confinement, or locus.",
            }),
          )
    },
  })
})

export const placeRegistryLayer = Layer.effect(PlaceRegistry, makePlaceRegistry)
