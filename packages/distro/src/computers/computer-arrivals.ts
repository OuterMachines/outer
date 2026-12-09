import { GatewayEventBus } from "@outer/gate"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { Effect, PubSub, Stream } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { createRuntimeEvent } from "#outer/runtime/events"

export type FoldedComputerChange = {
  readonly type: "fleet.computer_added" | "fleet.computer_removed"
  readonly personId: string
  readonly pairId: string
  readonly computerId: string
  readonly displayName: string
}

const foldedComputerHubs = new WeakMap<
  object,
  PubSub.PubSub<FoldedComputerChange>
>()

function openFoldedComputerChanges(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = foldedComputerHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<FoldedComputerChange>()
    const raced = foldedComputerHubs.get(database.db)
    if (raced !== undefined) return raced
    foldedComputerHubs.set(database.db, hub)
    return hub
  })
}

export const announceFoldedComputerChanges = (
  database: SqliteGatewayDatabaseService,
  changes: ReadonlyArray<FoldedComputerChange>,
) =>
  changes.length === 0
    ? Effect.void
    : afterSqliteTransactionCommit(
        openFoldedComputerChanges(database).pipe(
          Effect.flatMap((hub) => PubSub.publishAll(hub, changes)),
          Effect.asVoid,
        ),
        database,
        JSON.stringify([
          "folded-computer-changes",
          changes.map((change) => [change.type, change.pairId]),
        ]),
      )

export const startFoldedComputerAnnouncements = Effect.gen(function* () {
  const bus = yield* GatewayEventBus
  const folded = yield* openFoldedComputerChanges(yield* SqliteGatewayDatabase)
  yield* Stream.fromPubSub(folded).pipe(
    Stream.runForEach((change) =>
      bus
        .publish(
          createRuntimeEvent({
            type: change.type,
            source: "computer-pairing",
            personId: change.personId,
            properties: {
              schemaVersion: `${change.type}.v1`,
              notificationKind: "needs_attention",
              notificationType:
                change.type === "fleet.computer_added"
                  ? "computer_added"
                  : "computer_removed",
              personId: change.personId,
              pairId: change.pairId,
              computerId: change.computerId,
              displayName: change.displayName,
              removePath: "/gateway/v1/computers/pair/remove",
            },
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "A computer that joined or left through another of the person's computers was not announced; the app shows it on its next read.",
              { computerId: change.computerId, cause },
            ),
          ),
        ),
    ),
    Effect.forkScoped,
  )
})
