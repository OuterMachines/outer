import { resolveSqliteGatewayDatabasePath } from "@outer/gate-adapters/sqlite"
import { Effect } from "effect"
import { afterGatewayStarted } from "#outer/runtime/gateway-started"

const STORE_INTEGRITY_CHECK_DELAY = "1 minute"

const quickCheckWorkerSource = `
import { Database } from "bun:sqlite"
self.onmessage = (event) => {
  let findings
  try {
    const database = new Database(event.data, { readonly: true })
    try {
      findings = database.query("PRAGMA quick_check").values().map(([finding]) => String(finding))
    } finally {
      database.close()
    }
  } catch (cause) {
    findings = [String(cause)]
  }
  postMessage(findings)
}
`

const quickCheckOffTheMainThread = (databasePath: string) =>
  Effect.callback<ReadonlyArray<string>>((resume) => {
    const url = URL.createObjectURL(
      new Blob([quickCheckWorkerSource], {
        type: "application/javascript",
      }),
    )
    const worker = new Worker(url)
    const dispose = () => {
      worker.terminate()
      URL.revokeObjectURL(url)
    }
    worker.onmessage = (event: MessageEvent<ReadonlyArray<string>>) => {
      dispose()
      resume(Effect.succeed(event.data))
    }
    worker.onerror = (event) => {
      dispose()
      resume(Effect.succeed([event.message]))
    }
    worker.postMessage(databasePath)
    return Effect.sync(dispose)
  })

export const startStoreIntegrityCheck = Effect.gen(function* () {
  const databasePath = yield* resolveSqliteGatewayDatabasePath({})
  yield* Effect.sleep(STORE_INTEGRITY_CHECK_DELAY)
  const findings = yield* quickCheckOffTheMainThread(databasePath)
  if (findings.length === 1 && findings[0]?.toLowerCase() === "ok") return
  yield* Effect.logError(
    "The Gateway's data failed its integrity check. Restore it from a backup before it gets worse.",
    { databasePath, findings: findings.slice(0, 20) },
  )
}).pipe(
  Effect.catch((cause) =>
    Effect.logWarning("The Gateway's data could not be checked", { cause }),
  ),
  afterGatewayStarted,
  Effect.forkScoped,
)
