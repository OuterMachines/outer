import { wakeWaitingAttempts } from "#outer/execution-host/attempt-wakes"
import { outerProcessorModelDiscoveries } from "#outer/database/processor-model-discovery-schema"
import { publishRuntimeConfigurationUpdated } from "#outer/runtime/configuration-events"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Option,
  Schema,
} from "effect"
import {
  type ProcessorModelDiscoveryResult,
  ProcessorModelDiscoveryResultSchema,
} from "@outer/services/processor"
import type { GatewayRuntimePlan } from "@outer/gate"
import type { RuntimePackRequirement } from "@outer/services/runtime-executable"
import { ProviderCredentialCatalog } from "#outer/credentials/provider-credential-catalog"
import { asWriterSqliteWork } from "#outer/database/sqlite-transaction"
import { ProviderCredentialFreshness } from "#outer/credentials/provider-credential-freshness"
import {
  attemptHarnessEgressRoutes,
  selectHarnessEgressRoute,
  HarnessEgressCredentialMissingError,
} from "#outer/model-egress/harness-egress-routes"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import { PluginArtifactHost } from "#outer/runtime/services/plugin-runtime/artifact-host"
import {
  RuntimePackAcquisitionPatience,
  RuntimePackAcquisitionService,
} from "#outer/runtime-packs/acquisition"
import {
  RuntimePackOperationAuthority,
  currentRuntimePackTarget,
  runtimePackHostEnvironment,
} from "#outer/runtime-packs/operation-authority"
import { harnessInstallFailed } from "#outer/task/invocation/start-refusal"
import {
  buildArtifactServiceContext,
  callProviderOperation,
} from "#outer/runtime/services/plugin-runtime/artifact-service-proxies"
import {
  metadataString,
  providerCapabilities,
} from "#outer/spaces/services/space-projection/metadata"

export type ProcessorModelDiscovery =
  | ({ readonly kind: "discovered" } & ProcessorModelDiscoveryResult)
  | { readonly kind: "unavailable"; readonly installing: boolean }

export type DiscoveredProcessorModels = ReadonlyMap<
  string,
  ProcessorModelDiscovery
>

const discovered = (
  result: ProcessorModelDiscoveryResult,
): ProcessorModelDiscovery => ({ kind: "discovered", ...result })

const nothingDiscovered = discovered({ models: [], unavailableRoutes: [] })

export const someDiscoveryFailed = (
  catalogs: DiscoveredProcessorModels | undefined,
) =>
  [...(catalogs?.values() ?? [])].some(
    (discovery) =>
      discovery.kind === "unavailable" ||
      discovery.unavailableRoutes.some(
        (route) => route.reason === "discovery_unavailable",
      ),
  )

export const ProcessorModelDiscoveryPatience = Context.Reference<
  "wait" | "none"
>("@outer/distro/ProcessorModelDiscoveryPatience", {
  defaultValue: () => "none",
})

const DISCOVERY_REUSE_MS = 30_000
const DISCOVERY_WAIT = "25 seconds"

const runtimePacksAcquiring = (
  requirements: ReadonlyArray<RuntimePackRequirement>,
) =>
  Effect.gen(function* () {
    const acquisitions = yield* Effect.serviceOption(
      RuntimePackAcquisitionService,
    )
    if (Option.isNone(acquisitions)) return Option.none<boolean>()
    const target = yield* currentRuntimePackTarget()
    for (const { packId } of requirements)
      if (yield* acquisitions.value.acquiring({ packId, target }))
        return Option.some(true)
    return Option.some(false)
  }).pipe(Effect.orElseSucceed(() => Option.none<boolean>()))

const runtimePacksInstalling = (
  requirements: ReadonlyArray<RuntimePackRequirement>,
) =>
  requirements.length === 0
    ? Effect.succeed(false)
    : runtimePacksAcquiring(requirements).pipe(
        Effect.map(Option.getOrElse(() => false)),
      )

export function processorRuntimePacksLanded(input: {
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
  readonly processorIds: ReadonlyArray<string>
}) {
  return Effect.forEach(input.processorIds, (processorId) =>
    runtimePacksAcquiring(
      processorSource(input.sources, processorId)?.runtimePacks ?? [],
    ).pipe(
      Effect.map((acquiring) => Option.isSome(acquiring) && !acquiring.value),
    ),
  ).pipe(Effect.map((landed) => landed.includes(true)))
}

const processorSource = (
  sources: ReadonlyArray<GatewayPluginRuntimeSource>,
  processorId: string,
) =>
  sources.find((source) =>
    source.providers.some((provider) =>
      providerCapabilities(provider, "processor").some(
        (capability) => capability.processorId === processorId,
      ),
    ),
  )

const processorDisplayName = (
  source: GatewayPluginRuntimeSource,
  processorId: string,
) =>
  metadataString(
    source.providers
      .flatMap((provider) => providerCapabilities(provider, "processor"))
      .find((capability) => capability.processorId === processorId)
      ?.displayName,
  )

export function awaitProcessorRuntimePacks(input: {
  readonly personId: string
  readonly processorIds: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const authority = yield* Effect.serviceOption(RuntimePackOperationAuthority)
    const localComputer = yield* Effect.serviceOption(LocalComputerIdentity)
    if (Option.isNone(authority) || Option.isNone(localComputer)) return
    const acquire = authority.value.acquire
    if (acquire === undefined || input.processorIds.length === 0) return
    const sources = yield* listActiveGatewayPluginRuntimeSourcesForUser(
      input.personId,
    )
    const selectedComputerId = (yield* localComputer.value.current()).computerId
    const environment = yield* runtimePackHostEnvironment
    for (const processorId of new Set(input.processorIds)) {
      const source = processorSource(sources, processorId)
      if (source === undefined) continue
      const displayName = processorDisplayName(source, processorId)
      for (const requirement of source.runtimePacks ?? []) {
        const available = yield* authority.value
          .project({
            capability: { kind: "plugin", pluginId: source.pluginId },
            capabilityLabel: processorId,
            selectedComputerId,
            requirement,
            environment,
            action: "inspect",
          })
          .pipe(
            Effect.map((status) => status.state === "available"),
            Effect.catchTag("RuntimePackOperationAuthorityError", () =>
              Effect.succeed(true),
            ),
          )
        if (available) continue
        const tickets = yield* acquire({
          selectedComputerId,
          requirement,
          environment,
          trigger: "user-selection",
        }).pipe(
          Effect.mapError((error) =>
            harnessInstallFailed({
              processorId,
              displayName,
              reason: error.message,
            }),
          ),
        )
        for (const ticket of tickets) {
          const outcome = yield* ticket.outcome
          if (outcome.state === "failed")
            yield* Effect.fail(
              harnessInstallFailed({
                processorId,
                displayName,
                reason:
                  outcome.failure?.message ??
                  `Runtime pack ${ticket.packId} stopped before it was installed.`,
              }),
            )
        }
        yield* forgiveDiscoveryFailures(processorId)
      }
    }
  })
}

type SettledDiscovery = {
  readonly result: ProcessorModelDiscoveryResult
  readonly checkedAtMs: number
}

type DiscoveryAttempt = {
  readonly done: Deferred.Deferred<ProcessorModelDiscoveryResult, unknown>
  readonly startsAtMs: number
}

type RememberedDiscovery = {
  readonly personId: string
  readonly processorId: string
  readonly settled: SettledDiscovery | null
  readonly attempt: DiscoveryAttempt | null
  readonly failures: number
  readonly retryAtMs: number
  readonly endedAtMs: number
  readonly readAtMs: number
}

const RememberedProcessorModelDiscoveries = Context.Reference<
  Map<string, RememberedDiscovery>
>("@outer/distro/RememberedProcessorModelDiscoveries", {
  defaultValue: () => new Map(),
})

const DISCOVERY_KEPT_MS = 60 * 60 * 1000
const DISCOVERY_FIRST_RETRY_MS = 1_000
const DISCOVERY_LONGEST_RETRY_MS = 15_000

class ProcessorModelDiscoveryRetrying extends Data.TaggedError(
  "ProcessorModelDiscoveryRetrying",
)<{ readonly message: string }> {}

const StoredDiscoveryResult = Schema.fromJsonString(
  ProcessorModelDiscoveryResultSchema,
)

const storedDiscovery = (input: {
  readonly personId: string
  readonly processorId: string
  readonly accounts: string
}) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return null
    const row = yield* database.value.db
      .select()
      .from(outerProcessorModelDiscoveries)
      .where(
        and(
          eq(outerProcessorModelDiscoveries.personId, input.personId),
          eq(outerProcessorModelDiscoveries.processorId, input.processorId),
        ),
      )
      .get()
    if (row === undefined || row.accounts !== input.accounts) return null
    const result = yield* Schema.decodeUnknownEffect(StoredDiscoveryResult)(
      row.resultJson,
    )
    return {
      result,
      checkedAtMs: row.checkedAtMillis,
    } satisfies SettledDiscovery
  }).pipe(Effect.orElseSucceed(() => null))

const storeDiscovery = (input: {
  readonly personId: string
  readonly processorId: string
  readonly accounts: string
  readonly settled: SettledDiscovery
}) =>
  Effect.gen(function* () {
    const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
    if (Option.isNone(database)) return
    const values = {
      accounts: input.accounts,
      resultJson: yield* Schema.encodeEffect(StoredDiscoveryResult)(
        input.settled.result,
      ),
      checkedAtMillis: input.settled.checkedAtMs,
    }
    yield* database.value.db
      .insert(outerProcessorModelDiscoveries)
      .values({
        personId: input.personId,
        processorId: input.processorId,
        ...values,
      })
      .onConflictDoUpdate({
        target: [
          outerProcessorModelDiscoveries.personId,
          outerProcessorModelDiscoveries.processorId,
        ],
        set: values,
      })
  }).pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            `The models discovered for ${input.processorId} could not be kept for the next start: ${Cause.pretty(cause)}`,
          ),
    ),
  )

const announceChangedDiscovery = (personId: string) =>
  wakeWaitingAttempts(["model"]).pipe(
    Effect.andThen(reviseProjectionData("account")),
    Effect.andThen(
      publishRuntimeConfigurationUpdated({
        areas: ["capabilities"],
        reason: "processor_models_changed",
        scope: "user",
        source: "processor_model_discovery",
        personId,
      }),
    ),
  )

const sameResult = (
  left: ProcessorModelDiscoveryResult,
  right: ProcessorModelDiscoveryResult,
) => JSON.stringify(left) === JSON.stringify(right)

const complete = (result: ProcessorModelDiscoveryResult) =>
  !result.unavailableRoutes.some(
    (route) => route.reason === "discovery_unavailable",
  )

const retryDelayMs = (failures: number) =>
  Math.min(
    DISCOVERY_FIRST_RETRY_MS * 2 ** Math.max(failures - 1, 0),
    DISCOVERY_LONGEST_RETRY_MS,
  )

const forgotten = (input: {
  readonly personId: string
  readonly processorId: string
  readonly nowMs: number
}): RememberedDiscovery => ({
  ...input,
  settled: null,
  attempt: null,
  failures: 0,
  retryAtMs: 0,
  endedAtMs: 0,
  readAtMs: input.nowMs,
})

export const processorModelDiscoveryMoved = Effect.gen(function* () {
  const remembered = yield* RememberedProcessorModelDiscoveries
  const nowMs = yield* Clock.currentTimeMillis
  return (personId: string, sinceMs: number) => {
    for (const entry of remembered.values())
      if (
        entry.personId === personId &&
        (entry.endedAtMs > sinceMs ||
          (entry.attempt === null &&
            entry.failures > 0 &&
            entry.retryAtMs > sinceMs &&
            entry.retryAtMs <= nowMs))
      )
        return true
    return false
  }
})

function forgiveDiscoveryFailures(processorId: string) {
  return Effect.gen(function* () {
    const remembered = yield* RememberedProcessorModelDiscoveries
    for (const [key, entry] of remembered)
      if (entry.processorId === processorId)
        remembered.set(key, { ...entry, failures: 0, retryAtMs: 0 })
  })
}

function recordDiscoveryOutcome(input: {
  readonly key: string
  readonly personId: string
  readonly processorId: string
  readonly failed: boolean
}) {
  return Effect.gen(function* () {
    const remembered = yield* RememberedProcessorModelDiscoveries
    const nowMs = yield* Clock.currentTimeMillis
    const held = remembered.get(input.key)
    if (!input.failed) {
      if (held !== undefined) remembered.delete(input.key)
      if (held !== undefined && held.failures > 0)
        yield* wakeWaitingAttempts(["model"])
      return
    }
    const failures = (held?.failures ?? 0) + 1
    remembered.set(input.key, {
      ...(held ?? forgotten({ ...input, nowMs })),
      failures,
      retryAtMs: nowMs + retryDelayMs(failures),
      endedAtMs: nowMs,
      readAtMs: nowMs,
    })
    yield* wakeWhenRetryIsDue(retryDelayMs(failures))
  })
}

const wakeWhenRetryIsDue = (delayMs: number) =>
  wakeWaitingAttempts(["model"]).pipe(
    Effect.delay(Duration.millis(delayMs)),
    Effect.forkDetach,
    Effect.asVoid,
  )

function rememberedDiscovery<E, R>(input: {
  readonly key: string
  readonly personId: string
  readonly processorId: string
  readonly accounts: string
  readonly patience: "wait" | "none"
  readonly runtimePacks: ReadonlyArray<RuntimePackRequirement>
  readonly discover: Effect.Effect<ProcessorModelDiscoveryResult, E, R>
}) {
  return Effect.gen(function* () {
    const { key } = input
    const remembered = yield* RememberedProcessorModelDiscoveries
    const nowMs = yield* Clock.currentTimeMillis
    for (const [heldKey, entry] of remembered)
      if (
        heldKey !== key &&
        entry.attempt === null &&
        nowMs - entry.readAtMs >= DISCOVERY_KEPT_MS
      )
        remembered.delete(heldKey)
    const rememberedHere = remembered.get(key)
    const held = rememberedHere ?? {
      ...forgotten({ ...input, nowMs }),
      settled: yield* storedDiscovery(input),
    }
    if (rememberedHere === undefined && held.settled !== null)
      yield* Effect.logInfo(
        `The models of ${input.processorId} are read from its last discovery, kept from ${new Date(held.settled.checkedAtMs).toISOString()}, while a new discovery runs.`,
      )
    const settled = held.settled
    const kept = settled !== null && complete(settled.result)
    if (
      held.attempt === null &&
      kept &&
      nowMs - settled.checkedAtMs < DISCOVERY_REUSE_MS
    ) {
      remembered.set(key, { ...held, readAtMs: nowMs })
      return settled.result
    }
    const attempt =
      held.attempt ??
      (yield* Effect.gen(function* () {
        const started: DiscoveryAttempt = {
          done: yield* Deferred.make<ProcessorModelDiscoveryResult, unknown>(),
          startsAtMs: Math.max(nowMs, held.retryAtMs),
        }
        remembered.set(key, { ...held, attempt: started, readAtMs: nowMs })
        yield* Effect.sleep(Duration.millis(started.startsAtMs - nowMs)).pipe(
          Effect.andThen(Effect.exit(input.discover)),
          Effect.flatMap((exit) =>
            Effect.gen(function* () {
              const endedAtMs = yield* Clock.currentTimeMillis
              const installing =
                Exit.isFailure(exit) &&
                (yield* runtimePacksInstalling(input.runtimePacks))
              const current = remembered.get(key)
              if (current?.attempt === started) {
                const failures =
                  Exit.isSuccess(exit) && complete(exit.value)
                    ? 0
                    : current.failures + (installing ? 0 : 1)
                const changed =
                  Exit.isSuccess(exit) &&
                  complete(exit.value) &&
                  current.settled !== null &&
                  !sameResult(current.settled.result, exit.value)
                if (Exit.isSuccess(exit) && complete(exit.value))
                  yield* storeDiscovery({
                    ...input,
                    settled: { result: exit.value, checkedAtMs: endedAtMs },
                  })
                remembered.set(key, {
                  ...current,
                  settled: Exit.isSuccess(exit)
                    ? { result: exit.value, checkedAtMs: endedAtMs }
                    : current.settled,
                  attempt: null,
                  failures,
                  retryAtMs:
                    failures === 0 || installing
                      ? 0
                      : endedAtMs + retryDelayMs(failures),
                  endedAtMs,
                })
                if (changed) yield* announceChangedDiscovery(input.personId)
                else if (failures === 0 && current.failures > 0)
                  yield* wakeWaitingAttempts(["model"])
                else if (failures > 0 && !installing)
                  yield* wakeWhenRetryIsDue(retryDelayMs(failures))
              }
              yield* Deferred.done(started.done, exit)
            }),
          ),
          asWriterSqliteWork,
          Effect.forkDetach,
        )
        return started
      }))
    const current = remembered.get(key)
    if (current !== undefined)
      remembered.set(key, { ...current, readAtMs: nowMs })
    if (kept) return settled.result
    if (input.patience === "none" && attempt.startsAtMs > nowMs)
      return (
        settled?.result ??
        (yield* new ProcessorModelDiscoveryRetrying({
          message: `Model discovery for ${input.processorId} failed and is tried again in ${Math.ceil((attempt.startsAtMs - nowMs) / 1000)} s.`,
        }))
      )
    return yield* Deferred.await(attempt.done)
  })
}

export function discoverProcessorModels(input: {
  readonly personId: string
  readonly plan: GatewayRuntimePlan
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}) {
  return Effect.gen(function* () {
    const processorIds = input.plan.capabilityModules.providers
      .filter((provider) => provider.enabled !== false)
      .flatMap((provider) =>
        providerCapabilities(provider, "processor").flatMap((capability) =>
          capability.modelDiscovery === true &&
          typeof capability.processorId === "string"
            ? [capability.processorId]
            : [],
        ),
      )
    if (processorIds.length === 0)
      return new Map<string, ProcessorModelDiscovery>()
    const host = yield* PluginArtifactHost
    const credentials = yield* ProviderCredentialCatalog
    const freshness = yield* ProviderCredentialFreshness
    const freshProfile = (request: {
      readonly providerId: string
      readonly connectionId: string
    }) =>
      credentials
        .get({ personId: input.personId, ...request })
        .pipe(
          Effect.flatMap((profile) =>
            profile.credentialType !== "oauth"
              ? Effect.succeed(profile)
              : freshness
                  .ensureFresh({ personId: input.personId, ...request })
                  .pipe(
                    Effect.ignore,
                    Effect.andThen(
                      credentials.get({ personId: input.personId, ...request }),
                    ),
                  ),
          ),
        )
    const patience = yield* ProcessorModelDiscoveryPatience
    const results = yield* Effect.forEach(
      [...new Set(processorIds)],
      (processorId) => {
        const source = input.sources.find((source) =>
          source.providers.some((provider) =>
            providerCapabilities(provider, "processor").some(
              (capability) =>
                capability.processorId === processorId &&
                capability.modelDiscovery === true,
            ),
          ),
        )
        return Effect.gen(function* () {
          if (!source) return [processorId, nothingDiscovered] as const
          const resolution = Effect.gen(function* () {
            const frozen = yield* attemptHarnessEgressRoutes({
              sources: [source],
              processorId,
            })
            const capability = source.providers
              .flatMap((provider) =>
                providerCapabilities(provider, "processor"),
              )
              .find((capability) => capability.processorId === processorId)
            const providerIds = Schema.decodeUnknownOption(
              Schema.Array(Schema.NonEmptyString),
            )(capability?.modelDiscoveryCredentialProviderIds)
            const profiles = Option.isSome(providerIds)
              ? (yield* credentials
                  .resolverFor({ personId: input.personId, processorId })
                  .pipe(
                    Effect.flatMap((resolveProvider) =>
                      Effect.forEach(
                        [...new Set(providerIds.value)],
                        (providerId) =>
                          resolveProvider(providerId).pipe(
                            Effect.flatMap((selection) =>
                              freshProfile({
                                providerId,
                                connectionId: selection.connectionId,
                              }),
                            ),
                            Effect.map((profile) =>
                              profile.connected &&
                              (!frozen ||
                                frozen.routes.some(
                                  (route) =>
                                    route.credentialProviderId === providerId &&
                                    profile.credentialType !== null &&
                                    route.credentialKinds.includes(
                                      profile.credentialType,
                                    ),
                                ))
                                ? [profile]
                                : [],
                            ),
                            Effect.catchIf(
                              (error) => error.reason === "unavailable",
                              () => Effect.succeed([]),
                            ),
                          ),
                        { concurrency: 4 },
                      ),
                    ),
                  )).flat()
              : yield* selectHarnessEgressRoute({
                  processorId,
                  frozen,
                  personId: input.personId,
                  actingPersonId: input.personId,
                  credentials,
                }).pipe(
                  Effect.flatMap((selection) =>
                    freshProfile({
                      providerId: selection.route.credentialProviderId,
                      connectionId: selection.connectionId,
                    }),
                  ),
                  Effect.map((profile) => [profile]),
                  Effect.catchIf(
                    (error) =>
                      error instanceof HarnessEgressCredentialMissingError,
                    () => Effect.succeed([]),
                  ),
                )
            return profiles
          })
          const profiles = yield* resolution.pipe(
            Effect.onExit((exit) =>
              recordDiscoveryOutcome({
                key: JSON.stringify([input.personId, processorId]),
                personId: input.personId,
                processorId,
                failed:
                  Exit.isFailure(exit) &&
                  !Cause.findErrorOption(exit.cause).pipe(
                    Option.exists(
                      (error) =>
                        error instanceof HarnessEgressCredentialMissingError,
                    ),
                  ),
              }),
            ),
          )
          const result = yield* rememberedDiscovery({
            key: JSON.stringify([
              input.personId,
              processorId,
              source,
              profiles,
            ]),
            personId: input.personId,
            processorId,
            accounts: JSON.stringify(
              profiles
                .map((profile) => [
                  profile.providerId,
                  profile.credentialType,
                  profile.credentialRef?.credentialRefId ?? null,
                ])
                .toSorted((left, right) =>
                  JSON.stringify(left).localeCompare(JSON.stringify(right)),
                ),
            ),
            patience,
            runtimePacks: source.runtimePacks ?? [],
            discover: Effect.gen(function* () {
              const context = yield* buildArtifactServiceContext({
                source,
                personId: input.personId,
                profiles: [],
                additionalProviderIds: profiles.map(
                  (profile) => profile.providerId,
                ),
              })
              const response = yield* callProviderOperation({
                source,
                scope: { scope: "user", personId: input.personId },
                target: { kind: "processor", providerId: processorId },
                operation: "discoverModels",
                context: {
                  ...context,
                  credentialProfiles: profiles,
                  executionHostControlPlane: true,
                },
              }).pipe(
                Effect.provideService(PluginArtifactHost, host),
                Effect.provideService(RuntimePackAcquisitionPatience, "none"),
              )
              if (!response.ok)
                return yield* Effect.fail(new Error(response.error.message))
              return yield* Schema.decodeUnknownEffect(
                ProcessorModelDiscoveryResultSchema,
              )(response.result)
            }),
          })
          return [processorId, discovered(result)] as const
        }).pipe(
          Effect.timeout(DISCOVERY_WAIT),
          Effect.catchIf(
            (error) => error instanceof HarnessEgressCredentialMissingError,
            () => Effect.succeed([processorId, nothingDiscovered] as const),
          ),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : runtimePacksInstalling(source?.runtimePacks ?? []).pipe(
                  Effect.flatMap((installing) =>
                    (installing
                      ? Effect.void
                      : Effect.logWarning(
                          Option.exists(
                            Cause.findErrorOption(cause),
                            Cause.isTimeoutError,
                          )
                            ? `Processor model discovery for ${processorId} did not answer within ${DISCOVERY_WAIT}, so this read lists none of its models. The discovery keeps running, and a later read uses its answer.`
                            : `Processor model discovery unavailable for ${processorId}: ${Cause.pretty(cause)}`,
                        )
                    ).pipe(
                      Effect.as([
                        processorId,
                        {
                          kind: "unavailable",
                          installing,
                        } satisfies ProcessorModelDiscovery,
                      ] as const),
                    ),
                  ),
                ),
          ),
        )
      },
      { concurrency: 2 },
    )
    return new Map<string, ProcessorModelDiscovery>(results)
  })
}
