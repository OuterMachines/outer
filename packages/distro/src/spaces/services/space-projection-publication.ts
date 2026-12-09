import {
  afterSqliteTransactionCommit,
  sqliteTransactionBatch,
  SqliteTransactionContext,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { publishRuntimeConfigurationUpdated } from "#outer/runtime/configuration-events"
import { invalidateMcpRunPreflightCache } from "#outer/runtime/services/mcp-run-preflight"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"
import { Context, Option } from "effect"
import type { SpaceProjectionChangeScope } from "#outer/spaces/services/space-projection-cache"

import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
type SpaceProjectionChange = {
  readonly areas: readonly string[]
  readonly reason: string
  readonly scope: "space" | "user"
  readonly source: string
  readonly spaceSlug?: string
  readonly personId: string
  readonly projection: SpaceProjectionChangeScope
}

const publicationBatch = Context.Service<Map<string, SpaceProjectionChange>>(
  "@outer/distro/SpaceProjectionPublicationBatch",
)

export function publishSpaceProjectionChange(input: SpaceProjectionChange) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const key = JSON.stringify([
      "space-projection-publication",
      input.personId,
      input.spaceSlug ?? null,
    ])
    const active = yield* SqliteTransactionContext
    const changes =
      Option.isSome(active) && active.value.database === database.db
        ? yield* sqliteTransactionBatch(active.value, publicationBatch)
        : new Map<string, SpaceProjectionChange>()
    const previous = changes.get(key)
    changes.set(key, {
      ...input,
      areas: [...new Set([...(previous?.areas ?? []), ...input.areas])],
    })
    yield* reviseProjectionData(input.projection)
    const publish = Effect.gen(function* () {
      const change = changes.get(key)
      if (!change) return
      if (
        change.areas.includes("capabilities") ||
        change.areas.includes("mcp_servers")
      )
        yield* invalidateMcpRunPreflightCache({ personId: input.personId })
      yield* publishRuntimeConfigurationUpdated(change)
    })
    const context = yield* Effect.context()
    yield* afterSqliteTransactionCommit(
      publish.pipe(Effect.provide(withoutSqliteTransaction(context, database))),
      database,
      key,
    )
  })
}
