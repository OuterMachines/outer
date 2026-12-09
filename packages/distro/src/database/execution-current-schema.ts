import { currentSchemaModuleFromDrizzleTables } from "@outer/effect-drizzle-sqlite/current-schema"
import { runtimePackSupplyTables } from "#outer/database/runtime-pack-supply-tables"
import {
  outerProgramReplayCalls,
  outerProgramReplays,
  outerToolProgramExecutions,
  outerToolProgramPublicTraceIntents,
} from "#outer/database/tool-program-lifecycle-tables"

const toolProgramLifecycleCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.tool-program-lifecycle",
    owner: "@outer/distro/execution",
    tables: [
      outerToolProgramExecutions,
      outerToolProgramPublicTraceIntents,
      outerProgramReplays,
      outerProgramReplayCalls,
    ],
  })

const runtimePackSupplyCurrentSchemaModule =
  currentSchemaModuleFromDrizzleTables({
    id: "execution.runtime-pack-supply",
    owner: "@outer/distro/execution",
    tables: Object.values(runtimePackSupplyTables),
  })

export const executionCurrentSchemaModules = [
  toolProgramLifecycleCurrentSchemaModule,
  runtimePackSupplyCurrentSchemaModule,
] as const
