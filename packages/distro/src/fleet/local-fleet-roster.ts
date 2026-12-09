import type { ContextIdentityRef } from "@outer/gate"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { GatewayPointerDocument } from "@outer/gate/host"
import {
  loadOrCreateLocalComputerIdentity,
  readGatewayPointer,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Cause, Clock, Effect, Layer, Stream } from "effect"
import { FleetRosterRepository } from "#outer/fleet/roster-repository"
import { FleetRosterService } from "#outer/fleet/roster-service"
import { recordsChangedHubOf } from "#outer/journal/records-admitted"
import { OuterUsersRepository } from "#outer/users/repository"

const bunPlatform = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

function ensureAndReconcileLocalFleetRoster(input: {
  readonly context: ContextIdentityRef
  readonly localPointer: GatewayPointerDocument
  readonly now: string
}) {
  return Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const localComputer = yield* loadOrCreateLocalComputerIdentity({
      substrateRoot: lease.hold.substrateRoot,
      identityRoot: lease.hold.identityRoot,
    }).pipe(Effect.provide(bunPlatform))
    const result = yield* (yield* FleetRosterService).reconcile({
      context: input.context,
      now: input.now,
      localComputer,
      localPointer: input.localPointer,
    })
    return { result, localComputer }
  })
}

export function reconcileLocalFleetRoster(input: {
  readonly context: ContextIdentityRef
  readonly localPointer: GatewayPointerDocument
  readonly now: string
}) {
  return Effect.gen(function* () {
    const reconciled = yield* (yield* FleetRosterService).serializeContext(
      input.context,
      ensureAndReconcileLocalFleetRoster(input),
    )
    return reconciled.result
  })
}

function reconcilePublishedFleetRoster(input: {
  readonly context: ContextIdentityRef
  readonly now: string
}) {
  return Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const localPointer = yield* readGatewayPointer({
      substrateRoot: lease.hold.substrateRoot,
    }).pipe(Effect.provide(bunPlatform))
    if (localPointer === undefined || localPointer.readiness !== "ready")
      return null
    return yield* reconcileLocalFleetRoster({
      context: input.context,
      localPointer,
      now: input.now,
    })
  })
}

export function currentOrReconciledLocalFleetRoster(input: {
  readonly context: ContextIdentityRef
  readonly now: string
}) {
  return Effect.gen(function* () {
    const repository = yield* FleetRosterRepository
    const current = yield* repository.get(input.context)
    if (current !== null) return current
    const lease = yield* SubstrateLeaseService
    const localPointer = yield* readGatewayPointer({
      substrateRoot: lease.hold.substrateRoot,
    }).pipe(Effect.provide(bunPlatform))
    if (localPointer === undefined) return null
    yield* (yield* FleetRosterService).serializeContext(
      input.context,
      Effect.gen(function* () {
        if ((yield* repository.get(input.context)) !== null) return
        yield* ensureAndReconcileLocalFleetRoster({
          context: input.context,
          localPointer,
          now: input.now,
        })
      }),
    )
    return yield* repository.get(input.context)
  })
}

export function signRosterForChangedMembers(context: ContextIdentityRef) {
  return Effect.gen(function* () {
    yield* reconcilePublishedFleetRoster({
      context,
      now: new Date(yield* Clock.currentTimeMillis).toISOString(),
    })
  }).pipe(
    Effect.catch((cause) =>
      Effect.logWarning(
        "The person's roster could not be signed again after their members changed; the next convergence signs it.",
        cause,
      ),
    ),
  )
}

export const startRosterFollowingComputers = Effect.gen(function* () {
  const users = yield* OuterUsersRepository
  const context =
    yield* Effect.context<
      Effect.Services<ReturnType<typeof signRosterForChangedMembers>>
    >()
  const changes = yield* recordsChangedHubOf(yield* SqliteGatewayDatabase)
  yield* Stream.fromPubSub(changes).pipe(
    Stream.filter((batch) =>
      batch.some((change) => change.scope === "computers"),
    ),
    Stream.debounce("500 millis"),
    Stream.runForEach(() =>
      users.listActivePersons().pipe(
        Effect.flatMap((persons) =>
          Effect.forEach(
            persons,
            (personId) => signRosterForChangedMembers(personRef(personId)),
            { discard: true },
          ),
        ),
        Effect.provide(context),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                "The person's roster could not be signed again after their computers changed; the next refresh signs it.",
                { cause: Cause.pretty(cause) },
              ),
        ),
      ),
    ),
    Effect.forkScoped,
  )
})
