import { currentComputerIds } from "@outer/gate/contracts/context-identity"
import { contextMemberView } from "@outer/gate/contracts/context-members"
import { FleetEd25519Verifier } from "@outer/gate/contracts/fleet-fact"
import { webCryptoFleetEd25519Verifier } from "@outer/gate/gateway-registry-crypto"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, Option } from "effect"
import {
  outerCollectiveGateways,
  outerCollectiveMemberships,
} from "#outer/database/collective-context-schema"
import { readContextIdentity } from "#outer/database/context-identity-repository"

const COLLECTIVE_SEAT_HANDOVER_MILLIS = 3_600_000

type CollectiveHomes = {
  readonly homes: ReadonlyArray<string>
  readonly draining: ReadonlyArray<{
    readonly computerId: string
    readonly until: string
  }>
}

const handoverEnd = (from: string) =>
  new Date(Date.parse(from) + COLLECTIVE_SEAT_HANDOVER_MILLIS).toISOString()

const stewardComputers = (
  database: SqliteGatewayDatabaseService,
  collectiveContextId: string,
) =>
  Effect.gen(function* () {
    const memberships = yield* database.db
      .select({
        person: outerCollectiveMemberships.memberContextIdentityId,
        status: outerCollectiveMemberships.status,
        admin: outerCollectiveMemberships.admin,
        joinedAt: outerCollectiveMemberships.joinedAt,
      })
      .from(outerCollectiveMemberships)
      .where(
        eq(outerCollectiveMemberships.collectiveContextId, collectiveContextId),
      )
      .all()
    const steward = memberships
      .filter((row) => row.status === "joined" && row.admin)
      .toSorted((left, right) =>
        left.joinedAt === right.joinedAt
          ? left.person < right.person
            ? -1
            : 1
          : left.joinedAt < right.joinedAt
            ? -1
            : 1,
      )[0]
    if (steward === undefined) return null
    const identity = yield* readContextIdentity(database, steward.person)
    if (identity === null) return null
    const members = yield* contextMemberView(identity).pipe(
      Effect.provideService(
        FleetEd25519Verifier,
        webCryptoFleetEd25519Verifier,
      ),
      Effect.option,
    )
    return Option.isSome(members) ? currentComputerIds(members.value) : null
  })

export function readCollectiveHomes(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly collectiveContextId: string
  readonly at: string
}) {
  return Effect.gen(function* () {
    const gateways = yield* input.database.db
      .select({
        computerId: outerCollectiveGateways.computerId,
        ownedSince: outerCollectiveGateways.ownedSince,
        endedAt: outerCollectiveGateways.endedAt,
      })
      .from(outerCollectiveGateways)
      .where(
        eq(
          outerCollectiveGateways.collectiveContextId,
          input.collectiveContextId,
        ),
      )
      .all()
    const owned = gateways.flatMap((row) =>
      row.ownedSince === null
        ? []
        : [{ computerId: row.computerId, since: row.ownedSince }],
    )
    const left = gateways.flatMap((row) =>
      row.endedAt === null || handoverEnd(row.endedAt) <= input.at
        ? []
        : [{ computerId: row.computerId, until: handoverEnd(row.endedAt) }],
    )
    const firstOwned = owned.map((row) => row.since).toSorted()[0]
    if (firstOwned === undefined) {
      const steward = yield* stewardComputers(
        input.database,
        input.collectiveContextId,
      )
      if (steward === null) return null
      return {
        homes: steward,
        draining: left.filter((row) => !steward.includes(row.computerId)),
      } satisfies CollectiveHomes
    }
    const homes = owned.map((row) => row.computerId).toSorted()
    const handingOver = handoverEnd(firstOwned)
    const steward =
      handingOver <= input.at
        ? []
        : ((yield* stewardComputers(
            input.database,
            input.collectiveContextId,
          )) ?? [])
    const draining = new Map(left.map((row) => [row.computerId, row.until]))
    for (const computerId of steward)
      if (!draining.has(computerId)) draining.set(computerId, handingOver)
    return {
      homes,
      draining: [...draining]
        .filter(([computerId]) => !homes.includes(computerId))
        .map(([computerId, until]) => ({ computerId, until })),
    } satisfies CollectiveHomes
  })
}
