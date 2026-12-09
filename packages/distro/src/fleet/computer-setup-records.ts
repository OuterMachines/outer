import {
  type ComputerPluginSetupEntry,
  ComputerPluginSetupEntrySchema,
} from "@outer/gate/contracts/computer-setup"
import { GatewayEventBus } from "@outer/gate/contracts/event-bus"
import { RUNTIME_EVENT_COMPUTER_SETUP_CHANGED } from "@outer/gate/contracts/runtime-rpc"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { inArray } from "drizzle-orm"
import { Clock, Effect, Option, Schema } from "effect"
import { outerComputerPluginSetups } from "#outer/database/computer-plugin-setup-schema"
import { createRuntimeEvent } from "#outer/runtime/events"

export function announceComputerSetupChanged(personId: string) {
  return Effect.gen(function* () {
    const bus = yield* Effect.serviceOption(GatewayEventBus)
    if (Option.isNone(bus)) return
    const publish = bus.value.publishTransient ?? bus.value.publish
    yield* publish(
      createRuntimeEvent({
        personId,
        type: RUNTIME_EVENT_COMPUTER_SETUP_CHANGED,
        source: "computer-setup",
        properties: {},
      }),
    )
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning(
        "How a computer's plugins are set up changed but the change was not announced; the page shows it on its next read.",
        cause,
      ),
    ),
  )
}

const KeptEntrySchema = Schema.fromJsonString(ComputerPluginSetupEntrySchema)

const keptOf = (entry: ComputerPluginSetupEntry): ComputerPluginSetupEntry => {
  const { download: _download, ...kept } = entry
  return kept
}

export function readOwnPluginSetups(database: SqliteGatewayDatabaseService) {
  return database.db
    .select({ entryJson: outerComputerPluginSetups.entryJson })
    .from(outerComputerPluginSetups)
    .all()
    .pipe(
      Effect.flatMap((rows) =>
        Effect.forEach(rows, (row) =>
          Schema.decodeUnknownEffect(KeptEntrySchema)(row.entryJson).pipe(
            Effect.option,
          ),
        ),
      ),
      Effect.map((entries) =>
        entries.flatMap((entry) => (Option.isSome(entry) ? [entry.value] : [])),
      ),
    )
}

export function keepOwnPluginSetups(
  database: SqliteGatewayDatabaseService,
  entries: ReadonlyArray<ComputerPluginSetupEntry>,
) {
  return Effect.gen(function* () {
    const kept = new Map(
      (yield* readOwnPluginSetups(database)).map((entry) => [
        entry.pluginId,
        canonicalJson(entry),
      ]),
    )
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    const listed = new Set<string>()
    for (const entry of entries) {
      listed.add(entry.pluginId)
      const value = keptOf(entry)
      if (kept.get(entry.pluginId) === canonicalJson(value)) continue
      const entryJson = yield* Schema.encodeEffect(KeptEntrySchema)(value)
      yield* database.db
        .insert(outerComputerPluginSetups)
        .values({ pluginId: entry.pluginId, entryJson, updatedAt: at })
        .onConflictDoUpdate({
          target: outerComputerPluginSetups.pluginId,
          set: { entryJson, updatedAt: at },
        })
        .run()
    }
    const gone = [...kept.keys()].filter((pluginId) => !listed.has(pluginId))
    if (gone.length > 0)
      yield* database.db
        .delete(outerComputerPluginSetups)
        .where(inArray(outerComputerPluginSetups.pluginId, gone))
        .run()
  })
}
