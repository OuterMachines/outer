import { BunRuntime } from "@effect/platform-bun"
import { Effect } from "effect"
import { HOLO_PUBLISHING } from "#outer-standalone-tools"
import { publishTool } from "#outer-tool-publication"
import * as BunServices from "@outer/utils/bun-services"

BunRuntime.runMain(
  publishTool(HOLO_PUBLISHING).pipe(Effect.provide(BunServices.layer)),
)
