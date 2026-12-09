import { Effect } from "effect"
import { spawnSync } from "node:child_process"
import { platformBinary } from "#flauxde/platform-binary"

const launch = Effect.gen(function* () {
  const binary = yield* platformBinary
  const result = spawnSync(binary, process.argv.slice(2), { stdio: "inherit" })
  if (result.error !== undefined)
    yield* Effect.fail(
      new Error(`${binary} could not start: ${result.error.message}`),
    )
  if (result.signal === null) process.exitCode = result.status ?? 1
  else process.kill(process.pid, result.signal)
}).pipe(
  Effect.catch((error) =>
    Effect.sync(() => {
      process.stderr.write(`flauxde: ${error.message}\n`)
      process.exitCode = 1
    }),
  ),
)

Effect.runFork(launch)
