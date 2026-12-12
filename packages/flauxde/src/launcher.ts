import { Effect } from "effect"
import { spawn } from "node:child_process"
import { platformBinary } from "#flauxde/platform-binary"

const launch = Effect.gen(function* () {
  const binary = yield* platformBinary
  const result = yield* Effect.callback<
    { readonly code: number | null; readonly signal: NodeJS.Signals | null },
    Error
  >((resume) => {
    const child = spawn(binary, process.argv.slice(2), { stdio: "inherit" })
    const forward = (signal: NodeJS.Signals) => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill(signal)
      }
    }
    const onSigint = () => forward("SIGINT")
    const onSigterm = () => forward("SIGTERM")
    const cleanup = () => {
      process.off("SIGINT", onSigint)
      process.off("SIGTERM", onSigterm)
      child.off("error", onError)
      child.off("exit", onExit)
    }
    const onError = (error: Error) => {
      cleanup()
      resume(
        Effect.fail(new Error(`${binary} could not start: ${error.message}`)),
      )
    }
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup()
      resume(Effect.succeed({ code, signal }))
    }
    process.on("SIGINT", onSigint)
    process.on("SIGTERM", onSigterm)
    child.once("error", onError)
    child.once("exit", onExit)
    return Effect.sync(() => {
      cleanup()
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM")
      }
    })
  })
  if (result.signal === null) process.exitCode = result.code ?? 1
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
