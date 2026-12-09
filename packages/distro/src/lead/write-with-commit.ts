import type { LeadOwner } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Effect, Option } from "effect"
import {
  afterSqliteTransactionCommit,
  SqliteTransactionContext,
} from "#outer/database/sqlite-transaction"
import { LeadConnections } from "#outer/lead/lead-connections"

export const leadWriteWithCommit = (input: {
  readonly database: SqliteGatewayDatabaseService
  readonly owner: LeadOwner
  readonly hook: string
  readonly write: Effect.Effect<void>
}) =>
  Effect.gen(function* () {
    const active = yield* SqliteTransactionContext
    const connections = yield* Effect.serviceOption(LeadConnections)
    const inCommit =
      Option.isSome(active) &&
      active.value.database === input.database.db &&
      active.value.readOnly !== true
    if (
      inCommit &&
      Option.isSome(connections) &&
      (yield* connections.value.leads(input.owner))
    )
      return yield* input.write
    return yield* afterSqliteTransactionCommit(
      input.write,
      input.database,
      input.hook,
    )
  })
