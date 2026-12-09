import { BunRuntime } from "@effect/platform-bun"
import { runInspectorCli } from "@outer/api-client/inspector"

BunRuntime.runMain(runInspectorCli(process.argv.slice(2)))
