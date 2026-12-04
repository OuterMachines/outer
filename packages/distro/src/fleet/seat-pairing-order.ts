import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import type { FleetFactEnvelope } from "@outer/gate/contracts/fleet-fact"
import { Effect } from "effect"
import { readContextIdentity } from "#outer/database/context-identity-repository"

export function seatPairingOrder(
  database: SqliteGatewayDatabaseService,
  seatFacts: ReadonlyArray<FleetFactEnvelope>,
) {
  const owner = seatFacts.find(
    (fact) => fact.payload.author.owner.kind === "context_identity",
  )?.payload.author.owner
  if (owner === undefined || owner.kind !== "context_identity")
    return Effect.succeed<ReadonlyArray<string>>([])
  return readContextIdentity(database, owner.contextIdentityId).pipe(
    Effect.map(
      (identity): ReadonlyArray<string> => [
        ...new Set(
          (identity?.members ?? []).flatMap((record) =>
            record.kind === "voucher" && record.member.kind === "computer"
              ? [record.member.computerId]
              : [],
          ),
        ),
      ],
    ),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )
}
