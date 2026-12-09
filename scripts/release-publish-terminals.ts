import { BunRuntime } from "@effect/platform-bun"
import { Effect } from "effect"
import { TERMINALS_PUBLISHING } from "#outer-standalone-tools"
import { publishTool } from "#outer-tool-publication"
import * as BunServices from "@outer/utils/bun-services"

BunRuntime.runMain(
  publishTool(TERMINALS_PUBLISHING).pipe(Effect.provide(BunServices.layer)),
)
