import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  PriceTableContribution,
  PriceTableDocument,
} from "@outer/services/resource-accounting"
import { inArray } from "drizzle-orm"
import { Effect, FileSystem, Option, Path, Schema } from "effect"
import { outerResourcePriceTables } from "#outer/database/resource-pricing-schema"
import type { LoadedPlugin } from "#outer/plugins/loaded-plugins-service"
import { importPriceTable } from "#outer/runtime/services/price-table-import"

const decodePriceTableContribution = Schema.decodeUnknownOption(
  PriceTableContribution,
)

type ContributedPriceTable = {
  readonly plugin: LoadedPlugin
  readonly contribution: PriceTableContribution
  readonly tableKey: string
}

function contributedPriceTables(
  plugins: ReadonlyArray<LoadedPlugin>,
): ReadonlyArray<ContributedPriceTable> {
  return plugins.flatMap((plugin) =>
    (plugin.artifact.contributions.contributes.providers ?? []).flatMap(
      (provider) =>
        provider.capabilities.flatMap((capability) => {
          const contribution = decodePriceTableContribution(capability)
          return Option.isNone(contribution)
            ? []
            : [
                {
                  plugin,
                  contribution: contribution.value,
                  tableKey: `${plugin.pluginKey}:${contribution.value.tableId}`,
                },
              ]
        }),
    ),
  )
}

function contributedTable(input: ContributedPriceTable) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = path.resolve(input.plugin.root)
    const file = path.resolve(root, input.contribution.path)
    if (!file.startsWith(`${root}${path.sep}`))
      return yield* Effect.fail(
        new Error(
          `Price table ${input.contribution.tableId} of ${input.plugin.pluginId} names a file outside its plugin.`,
        ),
      )
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(PriceTableDocument),
    )(yield* fileSystem.readFileString(file))
  })
}

export function importInstalledPriceTables(input: {
  readonly db: SqliteGatewayDatabaseService["db"]
  readonly plugins: ReadonlyArray<LoadedPlugin>
  readonly observedAt: string
  readonly known: Set<string>
}) {
  return Effect.gen(function* () {
    const contributed = contributedPriceTables(input.plugins).filter(
      (table) => !input.known.has(table.tableKey),
    )
    if (contributed.length === 0) return { imported: 0, held: 0 }
    const held = new Set(
      (yield* input.db
        .select({ tableKey: outerResourcePriceTables.tableKey })
        .from(outerResourcePriceTables)
        .where(
          inArray(
            outerResourcePriceTables.tableKey,
            contributed.map((table) => table.tableKey),
          ),
        )).map((row) => row.tableKey),
    )
    for (const tableKey of held) input.known.add(tableKey)
    const wanted = contributed.filter((table) => !held.has(table.tableKey))
    for (const table of wanted) {
      yield* importPriceTable({
        db: input.db,
        table: yield* contributedTable(table),
        tableId: table.contribution.tableId,
        pluginKey: table.plugin.pluginKey,
        observedAt: input.observedAt,
      })
      yield* input.db
        .insert(outerResourcePriceTables)
        .values({ tableKey: table.tableKey, importedAt: input.observedAt })
        .onConflictDoNothing()
      input.known.add(table.tableKey)
    }
    return { imported: wanted.length, held: held.size }
  })
}
