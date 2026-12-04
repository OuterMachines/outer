import { DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION } from "@outer/gate/contracts/desktop-startup-progress"
import net from "node:net"
import { Clock, Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"

type GatewayStartupPhase = "updating_plugins" | "starting_gateway"

function send(socketPath: string, line: string) {
  return Effect.callback<void>((resume) => {
    let settled = false
    const complete = () => {
      if (settled) return
      settled = true
      resume(Effect.void)
    }
    const socket = net.createConnection({ path: socketPath })
    socket.once("error", complete)
    socket.once("close", complete)
    socket.once("connect", () => {
      socket.end(line, complete)
    })
  })
}

export function reportDesktopStartupPhase(phase: GatewayStartupPhase) {
  return Effect.gen(function* () {
    const socketPath = process.env.OUTER_DESKTOP_STARTUP_PROGRESS_SOCKET?.trim()
    const runId = process.env.OUTER_DESKTOP_STARTUP_RUN_ID?.trim()
    if (!socketPath || !runId) return
    const progress = {
      schemaVersion: DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION,
      runId,
      eventId: yield* (yield* Crypto.Crypto).randomUUIDv4,
      occurredAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      phase,
    }
    yield* send(socketPath, `${JSON.stringify(progress)}\n`).pipe(
      Effect.timeout("1 second"),
    )
  }).pipe(Effect.ignore)
}
