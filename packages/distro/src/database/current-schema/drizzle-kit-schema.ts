import { gatewayStateCurrentSchemaModule } from "@outer/gate-adapters/sqlite"
import { getTableName } from "drizzle-orm"
import { distroDeclarativeCurrentSchemaModules } from "#outer/database/current-schema/roster"

export default Object.fromEntries(
  [gatewayStateCurrentSchemaModule, ...distroDeclarativeCurrentSchemaModules]
    .flatMap((module) => module.tables ?? [])
    .map((table) => [getTableName(table), table]),
)
