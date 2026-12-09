import { Effect } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { watchTableWrites } from "#outer/database/table-writes"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

const AUTHORITY_RECHECK_SPACING = "1 second"
const AUTHORITY_RECHECK_IDLE_MILLIS = 30_000

export function superviseFleetSocketAuthority<A, E, R>(input: {
  readonly connection: Effect.Effect<GatewaySocketConnection | null>
  readonly authorize: Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    const writes = yield* watchTableWrites(yield* SqliteGatewayDatabase, "any")
    while (true) {
      yield* Effect.sleep(AUTHORITY_RECHECK_SPACING)
      const connection = yield* input.connection
      if (connection === null) continue
      if (connection.closed) return
      const authority = yield* input.authorize.pipe(Effect.exit)
      if (authority._tag === "Failure") {
        yield* Effect.sync(() =>
          connection.revoke(1008, "fleet_authority_revoked"),
        )
        return
      }
      yield* writes.wait(AUTHORITY_RECHECK_IDLE_MILLIS)
    }
  }).pipe(Effect.scoped, Effect.forkScoped, Effect.asVoid)
}
