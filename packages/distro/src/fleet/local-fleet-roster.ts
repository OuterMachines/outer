import type { ContextIdentityRef, ComputerIdentity } from "@outer/gate"
import type { GatewayPointerDocument } from "@outer/gate/host"
import {
  loadOrCreateLocalComputerIdentity,
  readGatewayPointer,
  SubstrateLeaseService,
} from "@outer/gate/substrate"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Clock, Effect, Layer } from "effect"
import {
  FleetFactRepository,
  type FleetFactRepositoryApi,
} from "#outer/fleet/fact-repository"
import { FleetRosterRepository } from "#outer/fleet/roster-repository"
import {
  FleetRosterService,
  type FleetRosterServiceApi,
} from "#outer/fleet/roster-service"
import { JournalAuthor } from "#outer/journal/author"

const bunPlatform = Layer.mergeAll(BunFileSystem.layer, BunPath.layer)

function reconcileFleetRosterFromContextLaw(input: {
  readonly facts: Pick<FleetFactRepositoryApi, "resolveAdmittedLawFrontier">
  readonly roster: Pick<FleetRosterServiceApi, "reconcile">
  readonly context: ContextIdentityRef
  readonly lawFrontierDigest: string
  readonly localComputer: ComputerIdentity
  readonly localPointer: GatewayPointerDocument
  readonly now: string
}) {
  return Effect.gen(function* () {
    const admitted = yield* input.facts.resolveAdmittedLawFrontier({
      computer: input.localComputer,
      lawFrontierDigest: input.lawFrontierDigest,
    })
    return yield* input.roster.reconcile({
      context: input.context,
      lawFrontierDigest: input.lawFrontierDigest,
      membershipFrontierId: admitted.frontier.frontierId,
      now: input.now,
      localComputer: input.localComputer,
      localPointer: input.localPointer,
    })
  })
}

function ensureAndReconcileLocalFleetRoster(input: {
  readonly context: ContextIdentityRef
  readonly localPointer: GatewayPointerDocument
  readonly now: string
}) {
  return Effect.gen(function* () {
    const lease = yield* SubstrateLeaseService
    const author = yield* (yield* JournalAuthor).resolve({
      owner: input.context,
      at: input.now,
    })
    const localComputer = yield* loadOrCreateLocalComputerIdentity({
      substrateRoot: lease.hold.substrateRoot,
      identityRoot: lease.hold.identityRoot,
    }).pipe(Effect.provide(bunPlatform))
    const result = yield* reconcileFleetRosterFromContextLaw({
      facts: yield* FleetFactRepository,
      roster: yield* FleetRosterService,
      context: input.context,
      lawFrontierDigest: author.binding.lawFrontierDigest,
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

export function reconcilePublishedFleetRoster(input: {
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
