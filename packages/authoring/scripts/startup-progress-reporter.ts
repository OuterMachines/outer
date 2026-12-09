import { DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION } from "@outer/gate/contracts/desktop-startup-progress"
import * as Net from "node:net"
import { Effect } from "effect"

export type ProductPluginPreparationProgress = {
  readonly phase:
    | "checking_plugins"
    | "plugins_current"
    | "preparing_plugins"
    | "preparing_plugin"
    | "preparing_product"
    | "starting_gateway"
  readonly current?: number
  readonly total?: number
  readonly pluginPackageName?: string
  readonly detail?: string
}

export type ProductPluginPreparationProgressReporter = (
  progress: ProductPluginPreparationProgress,
) => Effect.Effect<void>

export function makeStartupProgressReporter(input: {
  readonly socketPath?: string
  readonly runId?: string
}): ProductPluginPreparationProgressReporter {
  const socketPath = input.socketPath?.trim()
  const runId = input.runId?.trim()
  if (!socketPath || !runId) return () => Effect.void

  return (progress) =>
    Effect.callback<void>((resume) => {
      let settled = false
      const complete = () => {
        if (settled) return
        settled = true
        resume(Effect.void)
      }
      const socket = Net.createConnection({ path: socketPath })
      socket.once("error", complete)
      socket.once("close", complete)
      socket.once("connect", () => {
        socket.end(
          `${JSON.stringify({
            schemaVersion: DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION,
            runId,
            eventId: globalThis.crypto.randomUUID(),
            occurredAt: new Date().toISOString(),
            ...progress,
          })}\n`,
          complete,
        )
      })
    })
}
