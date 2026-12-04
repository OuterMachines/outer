import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { peerHeard } from "#outer/fleet/peer-protocol"
import type { OuterComputerPairingRepository } from "#outer/computers/pairing-repository"

export const pairedComputersHeard = (
  pairings: OuterComputerPairingRepository["Service"],
  database: SqliteGatewayDatabaseService,
) =>
  pairings.listActivePairedComputers().pipe(
    Effect.map((pairs) =>
      pairs.every(
        (pair) =>
          pair.status !== "active" ||
          pair.revokedAt !== null ||
          peerHeard(database, pair.peer.computerId),
      ),
    ),
    Effect.orElseSucceed(() => false),
  )
