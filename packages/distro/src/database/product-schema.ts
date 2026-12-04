import { installOrValidateCurrentSchema } from "@outer/effect-drizzle-sqlite/current-schema"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { compileDistroCurrentSchema } from "#outer/database/current-schema/roster"

function declareOuterProductSchema() {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const bundle = yield* compileDistroCurrentSchema()
    yield* installOrValidateCurrentSchema(database.db, bundle, "catalog_only")
  })
}

export const outerProductSchemaDeclaration = {
  run: declareOuterProductSchema(),
}
