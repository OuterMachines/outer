import * as Net from "node:net"
import { DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION } from "@outer/gate/contracts/desktop-startup-progress"
import { Schema } from "effect"
import {
  type DesktopStartupProgress,
  type DesktopStartupProgressPhase,
  DesktopStartupProgressSchema,
} from "@/shared/ipc/server-ipc"

const MAX_FRAME_BYTES = 64 * 1024
const RECONNECT_DELAY_MS = 100

type StartupProgressDetails = Pick<
  DesktopStartupProgress,
  "current" | "detail" | "pluginPackageName" | "recentPlugins" | "total"
>

const decodeProgress = Schema.decodeUnknownSync(DesktopStartupProgressSchema, {
  onExcessProperty: "error",
})

export function createDesktopStartupProgress(input: {
  readonly runId: string
  readonly socketPath?: string
}) {
  const listeners = new Set<(progress: DesktopStartupProgress) => void>()
  let snapshot: DesktopStartupProgress = {
    schemaVersion: DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION,
    runId: input.runId,
    eventId: globalThis.crypto.randomUUID(),
    phase: "launching_desktop",
    occurredAt: new Date().toISOString(),
  }
  let bridgeStarted = false
  let bridgeStopped = false
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let socket: Net.Socket | undefined

  const setSnapshot = (next: DesktopStartupProgress) => {
    if (next.runId !== input.runId || next.eventId === snapshot.eventId) return
    snapshot = next
    for (const listener of listeners) listener(snapshot)
  }

  const scheduleReconnect = () => {
    if (bridgeStopped || !input.socketPath || reconnectTimer) return
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      connect()
    }, RECONNECT_DELAY_MS)
    reconnectTimer.unref?.()
  }

  const connect = () => {
    if (bridgeStopped || !input.socketPath || socket) return

    const connection = Net.createConnection({ path: input.socketPath })
    socket = connection
    connection.unref()
    connection.setEncoding("utf8")
    let buffer = ""

    connection.on("data", (chunk) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) {
        connection.destroy()
        return
      }

      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) {
          try {
            setSnapshot(decodeProgress(JSON.parse(line)))
          } catch {
            // The coordinator is a best-effort local startup diagnostic seam.
          }
        }
        newline = buffer.indexOf("\n")
      }
    })
    connection.once("error", () => connection.destroy())
    connection.once("close", () => {
      if (socket === connection) socket = undefined
      scheduleReconnect()
    })
  }

  return {
    getSnapshot: () => snapshot,
    publish(
      phase: DesktopStartupProgressPhase,
      details: Partial<StartupProgressDetails> = {},
    ) {
      setSnapshot({
        schemaVersion: DESKTOP_STARTUP_PROGRESS_SCHEMA_VERSION,
        runId: input.runId,
        eventId: globalThis.crypto.randomUUID(),
        phase,
        occurredAt: new Date().toISOString(),
        ...(snapshot.recentPlugins
          ? { recentPlugins: snapshot.recentPlugins }
          : {}),
        ...details,
      })
    },
    subscribe(listener: (progress: DesktopStartupProgress) => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    startExternalBridge() {
      if (bridgeStarted || !input.socketPath) return
      bridgeStarted = true
      connect()
    },
    stopExternalBridge() {
      bridgeStopped = true
      if (reconnectTimer) clearTimeout(reconnectTimer)
      reconnectTimer = undefined
      socket?.destroy()
      socket = undefined
    },
  }
}
