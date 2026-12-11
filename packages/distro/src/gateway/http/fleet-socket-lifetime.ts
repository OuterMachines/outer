import { Effect } from "effect"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { watchTableWrites } from "#outer/database/table-writes"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"

const AUTHORITY_RECHECK_SPACING = "1 second"
const AUTHORITY_RECHECK_IDLE_MILLIS = 30_000

export const SOCKET_AUTHORITY_TABLES: ReadonlyArray<string> = [
  "outer_app_connections",
  "outer_fleet_local_sessions",
  "outer_fleet_local_session_slots",
  "outer_verified_fleet_rosters",
  "outer_paired_computers",
  "outer_device_pairings",
  "outer_fleet_device_pairings",
  "outer_user_spaces",
  "outer_space_current_memberships",
  "outer_users",
  "outer_user_access_tokens",
  "outer_runtime_auth_tokens",
  "outer_auth_sessions",
  "outer_local_auth_context_bindings",
  "outer_shared_space_sessions",
  "outer_shared_space_room_members",
  "outer_joined_remote_spaces",
]

export function superviseFleetSocketAuthority<A, E, R>(input: {
  readonly connection: Effect.Effect<GatewaySocketConnection | null>
  readonly authorize: Effect.Effect<A, E, R>
}) {
  return Effect.gen(function* () {
    const writes = yield* watchTableWrites(
      yield* SqliteGatewayDatabase,
      SOCKET_AUTHORITY_TABLES,
    )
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
