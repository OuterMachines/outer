import { withProductMarketplace } from "#outer/distribution/marketplace-feeds"
import {
  issueFirstAccountSetupCode,
  retireFirstAccountSetupCode,
} from "#outer/gateway/http/first-account-setup-code"
import { openGatewayRequests } from "#outer/gateway/http/open-requests"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  EVENT_LOOP_STALL_BOUND,
  watchEventLoop,
} from "#outer/runtime-executable/event-loop-watchdog"
import {
  QUIET_BEFORE_CODE_RELEASE,
  releaseCodeWhenQuiet,
} from "#outer/runtime-executable/quiet-code-release"
import { JournalAuthor } from "#outer/journal/author"
import { type RunGatewayOptions, runGateway } from "@outer/gate/bun"
import { markLocalPlacesStopping } from "@outer/services/host-process"
import { UsersAuthService } from "@outer/gate"
import { FleetFactRepository } from "#outer/fleet/fact-repository"
import { reconcileLocalFleetRoster } from "#outer/fleet/local-fleet-roster"
import {
  markGatewayStarted,
  markGatewayStopping,
} from "#outer/runtime/gateway-started"
import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  FLEET_ROSTER_CLOCK_SKEW_MS,
  FLEET_ROSTER_MAXIMUM_LIFETIME_MS,
  FLEET_ROSTER_REFRESH_LEAD_MS,
} from "@outer/gate/contracts/fleet-roster"
import type { GatewayPointerDocument } from "@outer/gate/host"
import { SubstrateLeaseService } from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import {
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Exit,
  Option,
  Predicate,
  Ref,
  Schema,
  Scope,
  Semaphore,
} from "effect"
import { Path } from "effect/Path"
import {
  configuredProductDistribution,
  validateRequiredSchedulerProvider,
} from "#outer/distribution/product-distribution"
import { currentRuntimeExecutableIdentity } from "#outer/runtime-executable/identity"
import { ContextIdentityPersistenceRepository } from "#outer/database/context-identity-repository"
import * as EffectLogger from "../effect/logger.js"
import { FleetRosterRepository } from "../fleet/roster-repository.js"
import { FleetRosterService } from "../fleet/roster-service.js"
import { OuterGatewayPointerExchangeService } from "../computers/pointer-exchange.js"
import {
  ComputerAddresses,
  feedConfiguredComputerAddresses,
} from "#outer/computers/computer-addresses"
import type { GatewayHostServices } from "#outer/gateway/gateway-services"
import { outerGatewayFleetCryptoLayer } from "../runtime/service.js"
import { outerRuntimeRoots } from "../runtime/services/plugin-runtime/runtime-paths.js"
import { validateOuterGatewayBootEnv } from "./boot-env.js"
import { outerGateway } from "./gateway.js"
import type { OuterGatewayBoundaries } from "#outer/gateway/gateway"
import { requiredSchedulerProviderLayer } from "#outer/task/triggers/schedule-provider"
import { survivingARound } from "#outer/effect/surviving-round"
import { watchRuntimeRoot } from "#outer/gateway/runtime-root-watch"
import {
  type FleetRound,
  openFleetChanges,
  roundsOnChange,
} from "#outer/fleet/fleet-changes"
import type { OuterGatewayPointerExchangeResult } from "#outer/computers/pointer-exchange"
import { PeerDial } from "#outer/fleet/peer-dial"
import { makePeerRetries } from "#outer/fleet/peer-retry"
import { endPlacesBeforeGoingAway } from "#outer/local-places/quit"
import { handOverSeatsBeforeGoingAway } from "#outer/fleet/seat-hand-over"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"

export type RunOuterGatewayOptions = Omit<
  RunGatewayOptions,
  "gatewayHostRegistration"
> & { readonly boundaries?: OuterGatewayBoundaries }

const FLEET_ROSTER_REFRESH_INTERVAL_MS = Math.min(
  FLEET_ROSTER_REFRESH_LEAD_MS,
  FLEET_ROSTER_MAXIMUM_LIFETIME_MS - FLEET_ROSTER_CLOCK_SKEW_MS,
)

export class FleetRosterRefreshDriverError extends Data.TaggedError(
  "FleetRosterRefreshDriverError",
)<{
  readonly code:
    | "fleet_roster_refresh_dependencies_unavailable"
    | "fleet_roster_refresh_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

type FleetRosterRefreshDriver = {
  readonly observe: (
    pointer: GatewayPointerDocument,
  ) => Effect.Effect<void, FleetRosterRefreshDriverError>
  readonly refreshNow: Effect.Effect<void, FleetRosterRefreshDriverError>
}

const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const

type ShutdownSignal = (typeof SHUTDOWN_SIGNALS)[number]

type ShutdownSignalSource = {
  exitCode?: number | string | null
  once(event: ShutdownSignal, listener: () => void): void
  off(event: ShutdownSignal, listener: () => void): void
}

const removeProcessShutdownSignalListener = Schema.decodeUnknownSync(
  Schema.declare((input: unknown): input is ShutdownSignalSource["off"] =>
    Predicate.isFunction(input),
  ),
)(process.removeListener.bind(process))

function bunProcessShutdownSignalSource(): ShutdownSignalSource {
  return {
    get exitCode() {
      return process.exitCode
    },
    set exitCode(exitCode) {
      process.exitCode = exitCode
    },
    once(event, listener) {
      if (event === "SIGINT") {
        process.once("SIGINT", listener)
      } else {
        process.once("SIGTERM", listener)
      }
    },
    off(event, listener) {
      removeProcessShutdownSignalListener(event, listener)
    },
  }
}

function exitCodeForSignal(signal: ShutdownSignal): number {
  return signal === "SIGINT" ? 130 : 143
}

export function createOuterGatewayShutdownController(input?: {
  readonly signalSource?: ShutdownSignalSource
}) {
  const signalSource = input?.signalSource ?? bunProcessShutdownSignalSource()
  const controller = new AbortController()
  const handlers = new Map<ShutdownSignal, () => void>()

  const dispose = () => {
    for (const [signal, handler] of handlers) {
      signalSource.off(signal, handler)
    }
    handlers.clear()
  }

  const request = (reason: string, exitCode = 0) => {
    if (controller.signal.aborted) return
    signalSource.exitCode = exitCode
    controller.abort(reason)
    dispose()
  }

  for (const signal of SHUTDOWN_SIGNALS) {
    const handler = () => {
      request(signal, exitCodeForSignal(signal))
    }
    handlers.set(signal, handler)
    signalSource.once(signal, handler)
  }

  return {
    signal: controller.signal,
    request,
    dispose,
  }
}

function startParentExitShutdownMonitor(input: {
  readonly parentPid: number
  readonly requestShutdown: (reason: string) => void
}) {
  const interval = setInterval(() => {
    try {
      process.kill(input.parentPid, 0)
    } catch {
      clearInterval(interval)
      input.requestShutdown("parent_exit")
    }
  }, 250)
  interval.unref?.()
  return () => clearInterval(interval)
}

const GATEWAY_STOP_DEADLINE = "25 seconds"

function exitWhenStopOutlastsItsDeadline(signal: AbortSignal) {
  return Effect.callback<void>((resume) => {
    const onAbort = () => resume(Effect.void)
    if (signal.aborted) onAbort()
    else signal.addEventListener("abort", onAbort, { once: true })
    return Effect.sync(() => signal.removeEventListener("abort", onAbort))
  }).pipe(
    Effect.andThen(Effect.sleep(GATEWAY_STOP_DEADLINE)),
    Effect.andThen(openGatewayRequests),
    Effect.flatMap((openRequests) =>
      Effect.logError(
        `The Gateway did not stop within ${GATEWAY_STOP_DEADLINE} of being asked, so it exits now without finishing its shutdown.`,
        { openRequests },
      ),
    ),
    Effect.andThen(
      Effect.sync(() => {
        process.exit(Number(process.exitCode ?? 0))
      }),
    ),
    Effect.provide(EffectLogger.layer),
  )
}

function parentPidFromEnv(): number | null {
  const parsed = Number.parseInt(
    process.env.OUTER_GATEWAY_PARENT_PID?.trim() ?? "",
    10,
  )
  return Number.isFinite(parsed) && parsed > 1 ? parsed : null
}

function makeOuterGatewayHostRegistration(
  executableIdentity: ReturnType<typeof currentRuntimeExecutableIdentity>,
  env: NodeJS.ProcessEnv = process.env,
  instanceId: string = crypto.randomUUID(),
): NonNullable<RunGatewayOptions["gatewayHostRegistration"]> {
  const lifetimeKind =
    env.OUTER_GATEWAY_HOST_LIFETIME?.trim() === "service"
      ? "service"
      : "foreground"
  return {
    identity: {
      releaseVersion: executableIdentity.releaseVersion,
      sourceRevision: executableIdentity.sourceRevision,
      gatewayContractVersion: executableIdentity.gatewayContractVersion,
      executableSha256: executableIdentity.sha256,
    },
    instanceId,
    lifetime: {
      kind: lifetimeKind,
      relationship: "owned",
      label:
        lifetimeKind === "service"
          ? "outer-gateway-service"
          : "outer-gateway-foreground",
    },
  }
}

function envFlagEnabled(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase()
  return (
    normalized === "1" ||
    normalized === "true" ||
    normalized === "yes" ||
    normalized === "on"
  )
}

function applyOuterProcessIdentity() {
  const processName = process.env.OUTER_PROCESS_NAME?.trim() || "Outer"
  process.title = processName
}

function logPointerExchange(
  results: ReadonlyArray<OuterGatewayPointerExchangeResult>,
) {
  if (results.every((result) => result.status === "skipped")) return Effect.void
  const count = (status: OuterGatewayPointerExchangeResult["status"]) =>
    results.filter((result) => result.status === status).length
  return Effect.logInfo(
    `Gateway pointer exchange complete: ${count("published")} published, ${count("stale")} stale, ${count("failed")} failed, ${count("skipped")} skipped.`,
  )
}

function publishPointerToPairedComputers(pointer: GatewayPointerDocument) {
  return Effect.gen(function* () {
    const exchange = yield* Effect.serviceOption(
      OuterGatewayPointerExchangeService,
    )
    if (Option.isNone(exchange)) return
    yield* logPointerExchange(
      yield* exchange.value.publishLocalPointerToPeers(pointer),
    )
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(`Gateway pointer exchange failed: ${String(error)}`),
    ),
  )
}

type GatewayPointerDelivery = {
  readonly observe: (
    pointer: GatewayPointerDocument,
  ) => Effect.Effect<void, GatewayUnknownValue>
}

function makeGatewayPointerDelivery(input: {
  readonly scope: Scope.Scope
}): Effect.Effect<GatewayPointerDelivery> {
  return Effect.gen(function* () {
    const latest = yield* Ref.make(Option.none<GatewayPointerDocument>())
    const delivered = yield* Ref.make<ReadonlySet<string>>(new Set())
    const startGate = yield* Semaphore.make(1)
    const retries = makePeerRetries()
    let started = false
    const round = Effect.gen(function* () {
      const pointer = yield* Ref.get(latest)
      const exchange = yield* Effect.serviceOption(
        OuterGatewayPointerExchangeService,
      )
      if (Option.isNone(pointer) || Option.isNone(exchange))
        return { unsettled: false, dueAt: null } satisfies FleetRound
      const peerDial = yield* PeerDial
      const now = yield* Clock.currentTimeMillis
      const waiting = retries.waiting(
        now,
        (pairId) => peerDial.standing(pairId).answeredAt,
      )
      const results = yield* exchange.value.publishLocalPointerToPeers(
        pointer.value,
        new Set([...(yield* Ref.get(delivered)), ...waiting]),
      )
      for (const result of results) {
        if (result.status === "published" || result.status === "stale")
          retries.succeeded(result.pairId)
        if (result.status !== "failed") continue
        const held = retries.failed(result.pairId, now)
        if (held.widened)
          yield* Effect.logWarning(
            `The computer ${result.peerComputerId} did not take this computer's pointer${result.statusCode === undefined ? "" : ` (HTTP ${result.statusCode})`}: ${(result.message ?? "").slice(0, 256)} It is offered again in ${Math.round(held.gap / 1_000)} s, or as soon as that computer answers this one.`,
          ).pipe(
            Effect.annotateLogs({
              event: "computers.pointer_not_taken",
              pairId: result.pairId,
              retryInMs: held.gap,
            }),
          )
      }
      yield* Ref.update(
        delivered,
        (prior) =>
          new Set([
            ...prior,
            ...results
              .filter(
                (result) =>
                  result.status === "published" || result.status === "stale",
              )
              .map((result) => result.pairId),
          ]),
      )
      yield* logPointerExchange(results)
      return {
        unsettled: results.some((result) => result.status === "skipped"),
        dueAt: retries.dueAt(),
      } satisfies FleetRound
    })
    const observe: GatewayPointerDelivery["observe"] = (pointer) =>
      Semaphore.withPermit(
        startGate,
        Effect.gen(function* () {
          if (pointer.readiness !== "ready") {
            yield* Ref.set(latest, Option.none())
            yield* publishPointerToPairedComputers(pointer)
            return
          }
          yield* Ref.set(latest, Option.some(pointer))
          yield* Ref.set(delivered, new Set())
          if (started) return
          const database = yield* Effect.serviceOption(SqliteGatewayDatabase)
          if (Option.isNone(database)) {
            yield* publishPointerToPairedComputers(pointer)
            return
          }
          const hub = yield* openFleetChanges(database.value)
          yield* roundsOnChange({
            hub,
            settleMillis: {},
            atOnce: ["paired", "reachability"],
            localWakes: Effect.succeed(false),
            name: "gateway.pointer-delivery",
            round: round.pipe(
              Effect.catch((error) =>
                Effect.logWarning(
                  `Gateway pointer exchange failed: ${String(error)}`,
                ).pipe(Effect.as<FleetRound>({ unsettled: true, dueAt: null })),
              ),
            ),
          }).pipe(Effect.forkIn(input.scope))
          started = true
        }),
      )
    return { observe }
  })
}

let announcedFirstAccountSetupCode: string | null = null

function announceFirstAccountSetupCode(pointer: GatewayPointerDocument) {
  return Effect.gen(function* () {
    const users = yield* Effect.serviceOption(UsersAuthService)
    if (Option.isNone(users)) return
    const setupStatus = yield* closeGatewayServicePlace(
      users.value.getSetupStatus(),
    )
    if (!setupStatus.setupRequired) {
      yield* retireFirstAccountSetupCode
      return
    }
    const code = yield* issueFirstAccountSetupCode
    if (announcedFirstAccountSetupCode === code) return
    announcedFirstAccountSetupCode = code
    yield* Effect.logInfo(
      `No account yet. Open ${pointer.url} and enter setup code ${code} to create the first account.`,
    )
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning(
        `The first-account setup code could not be issued: ${String(error)}`,
      ),
    ),
  )
}

function fleetRosterRefreshError(
  cause: unknown,
): FleetRosterRefreshDriverError {
  return cause instanceof FleetRosterRefreshDriverError
    ? cause
    : new FleetRosterRefreshDriverError({
        code: "fleet_roster_refresh_failed",
        message: "The signed fleet roster could not be reconciled.",
        cause,
      })
}

function closeGatewayServicePlace<A>(
  effect: Effect.Effect<A, GatewayUnknownValue, GatewayUnknownValue>,
): Effect.Effect<A, GatewayUnknownValue> {
  return Effect.contextWith((context: Context.Context<never>) =>
    Effect.provideContext(
      effect,
      Context.makeUnsafe<GatewayUnknownValue>(context.mapUnsafe),
    ),
  )
}

function reconcileFleetRoster(
  pointer: GatewayPointerDocument,
): Effect.Effect<string | null, FleetRosterRefreshDriverError> {
  return Effect.gen(function* () {
    const users = yield* Effect.serviceOption(UsersAuthService)
    const identities = yield* Effect.serviceOption(
      ContextIdentityPersistenceRepository,
    )
    const authority = yield* Effect.all([
      Effect.serviceOption(FleetRosterService),
      Effect.serviceOption(FleetRosterRepository),
      Effect.serviceOption(FleetFactRepository),
      Effect.serviceOption(SubstrateLeaseService),
      Effect.serviceOption(JournalAuthor),
    ])
    if (
      Option.isNone(users) ||
      Option.isNone(identities) ||
      authority.some((option) => option._tag === "None")
    ) {
      return yield* Effect.fail(
        new FleetRosterRefreshDriverError({
          code: "fleet_roster_refresh_dependencies_unavailable",
          message:
            "The Gateway runtime does not provide the complete fleet roster refresh authority.",
        }),
      )
    }
    const setupStatus = yield* closeGatewayServicePlace(
      users.value.getSetupStatus(),
    )
    if (setupStatus.setupRequired) return null
    const personId = yield* closeGatewayServicePlace(
      users.value.currentPersonId(),
    )
    const result = yield* closeGatewayServicePlace(
      reconcileLocalFleetRoster({
        context: personRef(personId),
        localPointer: pointer,
        now: new Date().toISOString(),
      }),
    )
    if (result.kind === "signed_elsewhere") return null
    if (result.kind === "issued")
      yield* Effect.logInfo(
        `Fleet roster ${result.roster.payload.revision} recorded on the person's Context stream.`,
      )
    return result.roster.payload.expiresAt
  }).pipe(Effect.mapError(fleetRosterRefreshError))
}

const FLEET_ROSTER_REFRESH_RETRY_MS = 30_000

const FLEET_ROSTER_WAITS_FOR = new Set(["member_origin_shared"])

function fleetRosterRefreshCauseCode(failure: FleetRosterRefreshDriverError) {
  const cause = failure.cause
  return Predicate.hasProperty(cause, "code") && Predicate.isString(cause.code)
    ? cause.code
    : ""
}

function fleetRosterRefreshReason(failure: FleetRosterRefreshDriverError) {
  const cause = failure.cause
  const causeCode = fleetRosterRefreshCauseCode(failure)
  const causeMessage =
    Predicate.hasProperty(cause, "message") && Predicate.isString(cause.message)
      ? cause.message
      : ""
  return [failure.code, failure.message, causeCode, causeMessage].join("\n")
}
const FLEET_ROSTER_REFRESH_RETRY_LAST_MS = 240_000
const FLEET_ROSTER_REFRESH_DUE_MARGIN_MS = 1_000

function fleetRosterRefreshDelay(input: {
  readonly expiresAt: string | null
  readonly now: number
  readonly intervalMs: number
}) {
  if (input.expiresAt === null) return input.intervalMs
  const due =
    Date.parse(input.expiresAt) -
    FLEET_ROSTER_REFRESH_LEAD_MS -
    input.now +
    FLEET_ROSTER_REFRESH_DUE_MARGIN_MS
  return Math.min(
    input.intervalMs,
    Math.max(FLEET_ROSTER_REFRESH_DUE_MARGIN_MS, due),
  )
}

function makeFleetRosterRefreshDriver(input: {
  readonly scope: Scope.Scope
  readonly interval?: Duration.Input
  readonly refresh?: (
    pointer: GatewayPointerDocument,
  ) => Effect.Effect<string | null, GatewayUnknownValue>
  readonly onFailure?: (
    failure: FleetRosterRefreshDriverError,
  ) => Effect.Effect<void>
}): Effect.Effect<FleetRosterRefreshDriver> {
  return Effect.gen(function* () {
    const latestPointer = yield* Ref.make(Option.none<GatewayPointerDocument>())
    const startGate = yield* Semaphore.make(1)
    const refreshGate = yield* Semaphore.make(1)
    const intervalMs = Duration.toMillis(
      input.interval ?? `${FLEET_ROSTER_REFRESH_INTERVAL_MS} millis`,
    )
    const nextDelay = yield* Ref.make(intervalMs)
    const failedInARow = yield* Ref.make(0)
    const reasonLogged = yield* Ref.make(Option.none<string>())
    const refresh = input.refresh ?? reconcileFleetRoster
    let started = false

    const refreshNow = Semaphore.withPermit(
      refreshGate,
      Effect.gen(function* () {
        const pointer = yield* Ref.get(latestPointer)
        if (Option.isNone(pointer)) return
        const failed = yield* Ref.get(failedInARow)
        yield* Ref.set(
          nextDelay,
          Math.min(
            FLEET_ROSTER_REFRESH_RETRY_MS * 2 ** failed,
            FLEET_ROSTER_REFRESH_RETRY_LAST_MS,
          ),
        )
        const expiresAt = yield* refresh(pointer.value).pipe(
          Effect.mapError(fleetRosterRefreshError),
          Effect.tapError(() => Ref.set(failedInARow, failed + 1)),
        )
        yield* Ref.set(failedInARow, 0)
        if (Option.isSome(yield* Ref.getAndSet(reasonLogged, Option.none())))
          yield* Effect.logInfo(
            `Fleet roster refresh succeeded again after ${failed} failed ${failed === 1 ? "try" : "tries"}.`,
          )
        yield* Ref.set(
          nextDelay,
          fleetRosterRefreshDelay({
            expiresAt,
            now: yield* Clock.currentTimeMillis,
            intervalMs,
          }),
        )
      }),
    )
    const reportFailure = (failure: FleetRosterRefreshDriverError) =>
      Effect.gen(function* () {
        const retryInMs = yield* Ref.get(nextDelay)
        const reason = fleetRosterRefreshReason(failure)
        const said = yield* Ref.getAndSet(reasonLogged, Option.some(reason))
        const causeCode = fleetRosterRefreshCauseCode(failure)
        const line = FLEET_ROSTER_WAITS_FOR.has(causeCode)
          ? `The fleet roster waits (${causeCode}): ${Predicate.hasProperty(failure.cause, "message") && Predicate.isString(failure.cause.message) ? failure.cause.message : failure.message} It is tried again in ${Math.round(retryInMs / 1_000)} s.`
          : `Fleet roster refresh failed (${failure.code}): ${failure.message} It is tried again in ${Math.round(retryInMs / 1_000)} s.`
        if (Option.contains(said, reason))
          yield* Effect.logDebug(`${line} The reason is unchanged.`)
        else if (FLEET_ROSTER_WAITS_FOR.has(causeCode))
          yield* Effect.logInfo(line)
        else yield* Effect.logError(line, { cause: failure.cause })
      }).pipe(
        Effect.andThen(
          input.onFailure ? input.onFailure(failure) : Effect.void,
        ),
      )
    const loop = Effect.forever(
      Ref.get(nextDelay).pipe(
        Effect.flatMap((delay) => Effect.sleep(`${delay} millis`)),
        Effect.andThen(refreshNow),
        Effect.catch((failure) => reportFailure(failure)),
        survivingARound(
          "fleet_roster_refresh_died",
          "A fleet roster refresh died; the next refresh runs after its interval.",
        ),
      ),
    )
    const observe: FleetRosterRefreshDriver["observe"] = (pointer) =>
      Semaphore.withPermit(
        startGate,
        Effect.gen(function* () {
          if (pointer.readiness !== "ready") {
            yield* Ref.set(latestPointer, Option.none())
            return
          }
          yield* Ref.set(latestPointer, Option.some(pointer))
          yield* refreshNow.pipe(Effect.catch(reportFailure))
          if (started) return
          yield* Effect.forkIn(loop, input.scope)
          started = true
        }),
      )

    return { observe, refreshNow }
  })
}

function onGatewayPointerPublished(
  options: RunOuterGatewayOptions,
  rosterRefresh: FleetRosterRefreshDriver,
  pointerDelivery: GatewayPointerDelivery,
): RunGatewayOptions["onGatewayPointerPublished"] {
  return (pointer) =>
    Effect.gen(function* () {
      if (options.onGatewayPointerPublished) {
        yield* options.onGatewayPointerPublished(pointer)
      }
      yield* announceFirstAccountSetupCode(pointer)
      yield* pointerDelivery.observe(pointer)
      yield* rosterRefresh.observe(pointer)
      if (pointer.readiness === "ready") yield* markGatewayStarted
    })
}

function resolveOuterGatewayOptions(
  options: RunOuterGatewayOptions,
): RunOuterGatewayOptions {
  return {
    ...options,
    webhookPort:
      options.webhookPort ??
      (process.env.OUTER_GATEWAY_WEBHOOK_PORT === undefined
        ? undefined
        : Number(process.env.OUTER_GATEWAY_WEBHOOK_PORT)),
    httpLogs:
      options.httpLogs ?? envFlagEnabled(process.env.OUTER_GATEWAY_HTTP_LOGS),
  }
}

export function runOuterGateway(
  options: RunOuterGatewayOptions = {},
): ReturnType<typeof runGateway> {
  return Effect.gen(function* () {
    yield* Effect.sync(applyOuterProcessIdentity)
    yield* validateOuterGatewayBootEnv()
    const configured = yield* configuredProductDistribution()
    const distribution = yield* withProductMarketplace(configured)
    yield* validateRequiredSchedulerProvider(distribution)
    const path = yield* Path
    const executableIdentity = yield* Effect.sync(
      currentRuntimeExecutableIdentity,
    )
    yield* Effect.context<GatewayHostServices>()
    const rosterRefreshScope = yield* Scope.make("sequential")
    const rosterRefresh = yield* makeFleetRosterRefreshDriver({
      scope: rosterRefreshScope,
    })
    const pointerDelivery = yield* makeGatewayPointerDelivery({
      scope: rosterRefreshScope,
    })
    const computerAddresses = yield* ComputerAddresses
    yield* Scope.provide(rosterRefreshScope)(feedConfiguredComputerAddresses)
    yield* runGateway(
      outerGateway(
        distribution,
        {},
        {
          ...options.boundaries,
          runtimeSchedulerProviderLayer:
            options.boundaries?.runtimeSchedulerProviderLayer ??
            requiredSchedulerProviderLayer,
        },
      ),
      {
        ...resolveOuterGatewayOptions(options),
        addresses: () =>
          computerAddresses.snapshot().map(({ url }) => ({ origin: url })),
        onGatewayPointerPublished: onGatewayPointerPublished(
          options,
          rosterRefresh,
          pointerDelivery,
        ),
        shutdownStarted: markLocalPlacesStopping("silent"),
        beforeShutdown: markGatewayStopping.pipe(
          Effect.andThen(
            Effect.all(
              [
                handOverSeatsBeforeGoingAway("this computer stops"),
                endPlacesBeforeGoingAway(options.shutdownSignal),
              ],
              { concurrency: "unbounded", discard: true },
            ),
          ),
          Effect.asVoid,
        ),
        openRequests: openGatewayRequests,
        // Client discovery (target §13): the Outer gateway publishes its
        // pointer at the substrate root (the runtime root) it holds the
        // lease for, so shells and app clients follow it across relocation.
        substrateRoot: options.substrateRoot ?? outerRuntimeRoots(path).root,
        gatewayHostRegistration:
          makeOuterGatewayHostRegistration(executableIdentity),
      },
    ).pipe(Effect.ensuring(Scope.close(rosterRefreshScope, Exit.void)))
  }).pipe(
    Effect.provide(outerGatewayFleetCryptoLayer),
    Effect.provide(BunCrypto.layer),
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
    Effect.provide(EffectLogger.layer),
  )
}

export function runOuterGatewayCli(options: RunOuterGatewayOptions = {}) {
  return Effect.gen(function* () {
    yield* watchEventLoop(EVENT_LOOP_STALL_BOUND)
    yield* releaseCodeWhenQuiet(QUIET_BEFORE_CODE_RELEASE)
    const shutdown = yield* Effect.sync(() =>
      createOuterGatewayShutdownController(),
    )
    yield* exitWhenStopOutlastsItsDeadline(shutdown.signal).pipe(
      Effect.forkScoped,
    )
    const disposeParentMonitor = yield* Effect.sync(() => {
      const parentPid = parentPidFromEnv()
      return parentPid
        ? startParentExitShutdownMonitor({
            parentPid,
            requestShutdown: shutdown.request,
          })
        : () => undefined
    })
    const runtimeRoot =
      options.substrateRoot ?? outerRuntimeRoots(yield* Path).root
    const rootWatch = yield* watchRuntimeRoot(runtimeRoot).pipe(
      Effect.tapError((removed) =>
        Effect.sync(() => shutdown.request(removed.message)),
      ),
      Effect.forkScoped,
    )
    const served = yield* runOuterGateway({
      ...options,
      shutdownSignal: shutdown.signal,
      shutdown: {
        request: shutdown.request,
      },
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          disposeParentMonitor()
          shutdown.dispose()
        }),
      ),
      Effect.exit,
    )
    const watched = rootWatch.pollUnsafe()
    return yield* watched !== undefined && Exit.isFailure(watched)
      ? Effect.failCause(watched.cause)
      : served
  }).pipe(Effect.scoped, Effect.provide(BunPath.layer))
}
