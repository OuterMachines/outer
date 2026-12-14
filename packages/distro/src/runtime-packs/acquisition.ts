import type { RuntimePackAcquisitionProgress } from "@outer/gate/contracts/runtime-packs"
import {
  type AdmittedRuntimePackProvision,
  type RuntimePackPolicy,
  type RuntimePackProvisionTarget,
} from "@outer/services/runtime-executable"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  PubSub,
  Ref,
  Scope,
  Semaphore,
  Stream,
} from "effect"
import { RuntimePackRepository } from "#outer/runtime-packs/repository"
import {
  collectReleasedRuntimePackGenerations,
  collectSupersededRuntimePackGenerations,
} from "#outer/runtime-packs/superseded-generations"
import {
  holdsRuntimePackSupplyMutation,
  type RuntimePackSupplyMutation,
} from "#outer/runtime-packs/supply-lifecycle"
import {
  RuntimePackService,
  type RuntimePackError,
  type RuntimePackManagedProgress,
  type RuntimePackManagedRealization,
} from "#outer/runtime-packs/service"

export type RuntimePackAcquisitionTrigger = "user-selection" | "update-check"

export type RuntimePackAcquisitionRunTrigger =
  | RuntimePackAcquisitionTrigger
  | "convergence"

type RuntimePackAcquisitionKey = {
  readonly packId: string
  readonly target: RuntimePackProvisionTarget
}

type RuntimePackAcquisitionRequest = RuntimePackAcquisitionKey & {
  readonly selectedComputerId: string
  readonly provision: AdmittedRuntimePackProvision
  readonly policy: RuntimePackPolicy
  readonly trigger: RuntimePackAcquisitionRunTrigger
}

export type RuntimePackAcquisitionFailure = {
  readonly code: RuntimePackError["code"] | "storage_failed" | "interrupted"
  readonly message: string
}

export type RuntimePackAcquisitionOutcome = {
  readonly state: "activated" | "retained" | "failed"
  readonly trigger: RuntimePackAcquisitionRunTrigger
  readonly realization: RuntimePackManagedRealization | null
  readonly failure: RuntimePackAcquisitionFailure | null
}

export type RuntimePackAcquisitionTicket = {
  readonly started: boolean
  readonly retrying: Effect.Effect<void>
  readonly outcome: Effect.Effect<RuntimePackAcquisitionOutcome>
}

type RuntimePackAcquisitionServiceApi = {
  readonly acquire: (
    request: RuntimePackAcquisitionRequest,
  ) => Effect.Effect<RuntimePackAcquisitionTicket>
  readonly acquiring: (key: RuntimePackAcquisitionKey) => Effect.Effect<boolean>
  readonly cancel: (key: RuntimePackAcquisitionKey) => Effect.Effect<boolean>
  readonly progress: (
    key: RuntimePackAcquisitionKey,
  ) => Effect.Effect<RuntimePackAcquisitionProgress | null>
  readonly lastOutcome: (
    key: RuntimePackAcquisitionKey,
  ) => Effect.Effect<RuntimePackAcquisitionOutcome | null>
  readonly ended: Stream.Stream<RuntimePackAcquisitionKey>
}

export class RuntimePackAcquisitionService extends Context.Service<
  RuntimePackAcquisitionService,
  RuntimePackAcquisitionServiceApi
>()("@outer/distro/RuntimePackAcquisitionService") {}

export function runtimePackTargetKey(target: RuntimePackProvisionTarget) {
  return `${target.platform}/${target.architecture}/${target.compatibilityTier}`
}

type RuntimePackAcquisitionSettlement = {
  readonly started: Ref.Ref<
    ReadonlyArray<RuntimePackAcquisitionKey & RuntimePackAcquisitionTicket>
  >
  readonly settled: ReadonlyMap<string, RuntimePackAcquisitionOutcome>
}

const RuntimePackAcquisitionSettlementContext = Context.Reference<
  Option.Option<RuntimePackAcquisitionSettlement>
>("@outer/distro/RuntimePackAcquisitionSettlementContext", {
  defaultValue: () => Option.none(),
})

export const runtimePackAcquisitionSettlement = Effect.gen(function* () {
  const settlement = yield* RuntimePackAcquisitionSettlementContext
  if (Option.isNone(settlement)) return Option.none()
  return Option.some({
    settled: (key: RuntimePackAcquisitionKey) =>
      settlement.value.settled.get(acquisitionKey(key)) ?? null,
    started: (
      ticket: RuntimePackAcquisitionKey & RuntimePackAcquisitionTicket,
    ) => Ref.update(settlement.value.started, (all) => [...all, ticket]),
  })
})

const settlementRounds = 3

type AcquisitionPatience = "wait" | "none" | "until-retry"
type RuntimePackAcquisitionSettling = AcquisitionPatience | "background"

export const RuntimePackAcquisitionPatience =
  Context.Reference<AcquisitionPatience>(
    "@outer/distro/RuntimePackAcquisitionPatience",
    {
      defaultValue: () => "wait",
    },
  )

export function withRuntimePackAcquisitionsOutsideSupplyMutation(input: {
  readonly withSupplyMutation: RuntimePackSupplyMutation
  readonly settling: RuntimePackAcquisitionSettling
}) {
  return <A, E, R>(attempt: Effect.Effect<A, E, R>) => {
    const settleRound = (
      settling: RuntimePackAcquisitionSettling,
      round: number,
      settled: ReadonlyMap<string, RuntimePackAcquisitionOutcome>,
    ): Effect.Effect<Exit.Exit<A, E>, never, R> =>
      Effect.gen(function* () {
        const started = yield* Ref.make<
          ReadonlyArray<
            RuntimePackAcquisitionKey & RuntimePackAcquisitionTicket
          >
        >([])
        const exit = yield* input
          .withSupplyMutation(attempt)
          .pipe(
            Effect.provideService(
              RuntimePackAcquisitionSettlementContext,
              Option.some({ started, settled }),
            ),
            Effect.exit,
          )
        const tickets = yield* Ref.get(started)
        if (
          settling === "none" ||
          tickets.length === 0 ||
          round === settlementRounds
        )
          return exit
        const settleNext = Effect.gen(function* () {
          const next = new Map(settled)
          for (const ticket of tickets) {
            const outcome = yield* settling === "until-retry"
              ? Effect.raceFirst(
                  ticket.outcome,
                  Effect.as(ticket.retrying, null),
                )
              : ticket.outcome
            if (outcome === null) return exit
            next.set(acquisitionKey(ticket), outcome)
          }
          return yield* settleRound(settling, round + 1, next)
        })
        if (settling !== "background") return yield* settleNext
        yield* settleNext.pipe(
          Effect.flatMap((next) =>
            Exit.isFailure(next)
              ? Effect.logWarning("runtime_packs.settle_failed", {
                  cause: next.cause,
                })
              : Effect.void,
          ),
          Effect.forkDetach({ startImmediately: true }),
        )
        return exit
      })
    return Effect.gen(function* () {
      if (yield* holdsRuntimePackSupplyMutation)
        return yield* input.withSupplyMutation(attempt)
      const settling =
        input.settling === "wait"
          ? yield* RuntimePackAcquisitionPatience
          : input.settling
      return yield* yield* settleRound(settling, 1, new Map())
    })
  }
}

function recordedTrigger(
  trigger: RuntimePackAcquisitionRunTrigger,
): RuntimePackAcquisitionTrigger | null {
  return trigger === "convergence" ? null : trigger
}

type RunningAcquisition = {
  readonly done: Deferred.Deferred<RuntimePackAcquisitionOutcome>
  readonly retrying: Deferred.Deferred<void>
}

function ticketFor(
  running: RunningAcquisition,
  started: boolean,
): RuntimePackAcquisitionTicket {
  return {
    started,
    outcome: Deferred.await(running.done),
    retrying: Deferred.await(running.retrying),
  }
}

type AcquisitionEntry = {
  readonly running: RunningAcquisition | null
  readonly recordedAs: RuntimePackAcquisitionTrigger | null
  readonly fiber: Fiber.Fiber<unknown, unknown> | null
  readonly progress: RuntimePackAcquisitionProgress | null
  readonly outcome: RuntimePackAcquisitionOutcome | null
}

const stableVersionPattern = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u

function acquisitionKey(key: RuntimePackAcquisitionKey) {
  return `${key.packId}\0${runtimePackTargetKey(key.target)}`
}

function advanceProgress(
  current: RuntimePackAcquisitionProgress,
  event: RuntimePackManagedProgress,
  updatedAt: string,
): RuntimePackAcquisitionProgress {
  switch (event.phase) {
    case "resolving":
    case "verifying":
    case "extracting":
    case "publishing":
      return { ...current, phase: event.phase, updatedAt }
    case "resolved":
      return {
        ...current,
        resolvedVersion: stableVersionPattern.test(event.version)
          ? event.version
          : null,
        updatedAt,
      }
    case "downloading":
      return {
        target: current.target,
        phase: "downloading",
        resolvedVersion: current.resolvedVersion,
        receivedBytes: event.receivedBytes,
        expectedBytes:
          event.totalBytes !== null && event.totalBytes >= event.receivedBytes
            ? event.totalBytes
            : null,
        startedAt: current.startedAt,
        updatedAt,
        ...(event.interruption === undefined
          ? {}
          : { interruption: event.interruption }),
      }
    case "retained":
      return { ...current, phase: "failed", updatedAt }
    case "activated":
      return { ...current, updatedAt }
  }
  return event satisfies never
}

function failureOf(error: RuntimePackError): RuntimePackAcquisitionFailure {
  return { code: error.code, message: error.message }
}

export const runtimePackAcquisitionServiceLayer = Layer.effect(
  RuntimePackAcquisitionService,
  Effect.gen(function* () {
    const store = yield* RuntimePackService
    const repository = yield* RuntimePackRepository
    const scope = yield* Scope.Scope
    const layerContext = yield* Effect.context()
    yield* repository.holdsReleased.pipe(
      Effect.andThen(repository.generationsAwaitingRelease),
      Effect.flatMap((awaiting) =>
        awaiting.length === 0
          ? Effect.void
          : repository.withSupplyMutation(
              collectReleasedRuntimePackGenerations({ store, repository }),
            ),
      ),
      Effect.forever,
      Effect.forkIn(scope),
    )
    const entries = yield* Ref.make(new Map<string, AcquisitionEntry>())
    const endings = yield* PubSub.unbounded<RuntimePackAcquisitionKey>()
    const starting = yield* Semaphore.make(1)
    const unpacking = yield* Semaphore.make(1)
    const nowIso = Clock.currentTimeMillis.pipe(
      Effect.map((millis) => new Date(millis).toISOString()),
    )

    const updateEntry = (
      key: string,
      update: (entry: AcquisitionEntry) => AcquisitionEntry,
    ) =>
      Ref.update(entries, (current) => {
        const entry = current.get(key)
        if (!entry) return current
        const next = new Map(current)
        next.set(key, update(entry))
        return next
      })

    const observe = (key: string, event: RuntimePackManagedProgress) =>
      nowIso.pipe(
        Effect.flatMap((updatedAt) =>
          updateEntry(key, (entry) => ({
            ...entry,
            progress: entry.progress
              ? advanceProgress(entry.progress, event, updatedAt)
              : null,
          })),
        ),
      )

    const realize = (
      request: RuntimePackAcquisitionRequest,
      key: string,
      retrying: Deferred.Deferred<void>,
    ) =>
      Effect.gen(function* () {
        const retained = yield* Ref.make<RuntimePackError | null>(null)
        const realized = yield* store
          .realizeManaged({
            provision: request.provision,
            target: request.target,
            policy: request.policy,
            ...(request.trigger === "convergence"
              ? {
                  extraction: <A, E, R>(extract: Effect.Effect<A, E, R>) =>
                    Semaphore.withPermit(unpacking, extract),
                }
              : {}),
            progress: (event) =>
              Effect.gen(function* () {
                if (event.phase === "retained")
                  yield* Ref.set(retained, event.failure)
                yield* observe(key, event)
                if (
                  event.phase === "downloading" &&
                  event.interruption !== undefined
                )
                  yield* Deferred.succeed(retrying, undefined)
              }),
          })
          .pipe(Effect.exit)
        if (Exit.isFailure(realized)) {
          const error = Option.getOrNull(Cause.findErrorOption(realized.cause))
          return {
            state: "failed",
            trigger: request.trigger,
            realization: null,
            failure: error
              ? failureOf(error)
              : {
                  code: "interrupted",
                  message: `Managed acquisition of ${request.packId} stopped before it completed.`,
                },
          } satisfies RuntimePackAcquisitionOutcome
        }
        const realization = realized.value
        const recorded = yield* repository
          .recordManagedRealization({
            selectedComputerId: request.selectedComputerId,
            packId: realization.packId,
            provisionFingerprint: realization.provisionFingerprint,
            targetKey: runtimePackTargetKey(realization.target),
            generationFingerprint: realization.generationFingerprint,
            treeFingerprint: realization.treeFingerprint,
            entrypointsFingerprint: realization.entrypointsFingerprint,
            release: realization.release,
            recordedAt: yield* nowIso,
          })
          .pipe(Effect.exit)
        const retainedFailure = yield* Ref.get(retained)
        if (Exit.isFailure(recorded))
          return {
            state: "failed",
            trigger: request.trigger,
            realization,
            failure: {
              code: "storage_failed",
              message: `Managed realization of ${request.packId} could not be recorded.`,
            },
          } satisfies RuntimePackAcquisitionOutcome
        if (retainedFailure === null)
          yield* collectSupersededRuntimePackGenerations({
            store,
            repository,
            selectedComputerId: request.selectedComputerId,
            packId: realization.packId,
            target: realization.target,
          })
        return retainedFailure
          ? ({
              state: "retained",
              trigger: request.trigger,
              realization,
              failure: failureOf(retainedFailure),
            } satisfies RuntimePackAcquisitionOutcome)
          : ({
              state: "activated",
              trigger: request.trigger,
              realization,
              failure: null,
            } satisfies RuntimePackAcquisitionOutcome)
      })

    const persistOutcome = (
      request: RuntimePackAcquisitionRequest,
      outcome: RuntimePackAcquisitionOutcome,
      trigger: RuntimePackAcquisitionTrigger | null,
      completedAt: string,
    ) => {
      if (trigger === null) return Effect.void
      const version = outcome.realization?.release?.version ?? null
      return repository
        .recordSupplyOutcome({
          selectedComputerId: request.selectedComputerId,
          packId: request.packId,
          targetKey: runtimePackTargetKey(request.target),
          outcome: {
            state: outcome.state,
            trigger,
            resolvedVersion:
              version !== null && stableVersionPattern.test(version)
                ? version
                : null,
            failure: outcome.failure,
            completedAt,
          },
        })
        .pipe(
          Effect.catchTag("RuntimePackRepositoryError", (error) =>
            Effect.logWarning(
              "Runtime-pack acquisition outcome could not be persisted.",
              { packId: request.packId, code: error.code },
            ),
          ),
          Effect.asVoid,
        )
    }

    const run = (
      request: RuntimePackAcquisitionRequest,
      key: string,
      running: RunningAcquisition,
    ) =>
      realize(request, key, running.retrying).pipe(
        Effect.onExit((exit) =>
          Effect.gen(function* () {
            const outcome: RuntimePackAcquisitionOutcome = Exit.isSuccess(exit)
              ? exit.value
              : {
                  state: "failed",
                  trigger: request.trigger,
                  realization: null,
                  failure: {
                    code: "interrupted",
                    message: `Managed acquisition of ${request.packId} stopped before it completed.`,
                  },
                }
            const updatedAt = yield* nowIso
            const recordedAs = (yield* Ref.get(entries)).get(key)?.recordedAs
            yield* persistOutcome(
              request,
              outcome,
              recordedAs ?? null,
              updatedAt,
            )
            yield* updateEntry(key, (entry) => ({
              running: null,
              recordedAs: null,
              fiber: null,
              outcome,
              progress:
                outcome.state === "activated" || entry.progress === null
                  ? null
                  : { ...entry.progress, phase: "failed", updatedAt },
            }))
            yield* Deferred.succeed(running.done, outcome)
            yield* PubSub.publish(endings, {
              packId: request.packId,
              target: request.target,
            })
          }),
        ),
        Effect.updateContext((_: Context.Context<never>) => layerContext),
      )

    const acquire: RuntimePackAcquisitionServiceApi["acquire"] = (request) =>
      Semaphore.withPermit(
        starting,
        Effect.gen(function* () {
          const key = acquisitionKey(request)
          const current = (yield* Ref.get(entries)).get(key)
          const recordedAs = recordedTrigger(request.trigger)
          if (current?.running) {
            if (recordedAs !== null)
              yield* updateEntry(key, (entry) => ({ ...entry, recordedAs }))
            return ticketFor(current.running, false)
          }
          const running = {
            done: yield* Deferred.make<RuntimePackAcquisitionOutcome>(),
            retrying: yield* Deferred.make<void>(),
          }
          const startedAt = yield* nowIso
          yield* Ref.update(entries, (existing) => {
            const next = new Map(existing)
            next.set(key, {
              running,
              recordedAs,
              fiber: null,
              outcome: current?.outcome ?? null,
              progress: {
                target: request.target,
                phase: "resolving",
                resolvedVersion: null,
                receivedBytes: 0,
                expectedBytes: null,
                startedAt,
                updatedAt: startedAt,
              },
            })
            return next
          })
          const fiber = yield* Effect.forkIn(run(request, key, running), scope)
          yield* updateEntry(key, (entry) =>
            entry.running === running ? { ...entry, fiber } : entry,
          )
          return ticketFor(running, true)
        }),
      )

    const entry = (key: RuntimePackAcquisitionKey) =>
      Ref.get(entries).pipe(
        Effect.map((current) => current.get(acquisitionKey(key))),
      )

    const cancel: RuntimePackAcquisitionServiceApi["cancel"] = (key) =>
      Semaphore.withPermit(
        starting,
        Ref.get(entries).pipe(
          Effect.map((current) => current.get(acquisitionKey(key))?.fiber),
        ),
      ).pipe(
        Effect.flatMap((fiber) =>
          fiber
            ? Fiber.interrupt(fiber).pipe(Effect.as(true))
            : Effect.succeed(false),
        ),
      )

    return RuntimePackAcquisitionService.of({
      acquire,
      cancel,
      acquiring: (key) =>
        entry(key).pipe(Effect.map((value) => Boolean(value?.running))),
      progress: (key) =>
        entry(key).pipe(Effect.map((value) => value?.progress ?? null)),
      lastOutcome: (key) =>
        entry(key).pipe(Effect.map((value) => value?.outcome ?? null)),
      ended: Stream.fromPubSub(endings),
    })
  }),
)
