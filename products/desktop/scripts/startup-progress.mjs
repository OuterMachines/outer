import crypto from "node:crypto"
import fs from "node:fs"
import net from "node:net"
import path from "node:path"

const SCHEMA_VERSION = "outer.startup-progress.v1"
const MAX_FRAME_BYTES = 64 * 1024
const MAX_RECENT_PLUGINS = 5
const PHASES = new Set([
  "launching_desktop",
  "checking_plugins",
  "plugins_current",
  "preparing_plugins",
  "preparing_plugin",
  "building_gateway",
  "preparing_product",
  "starting_gateway",
  "updating_plugins",
  "waiting_for_gateway",
  "warming_runtime",
  "ready",
  "error",
])

function optionalString(value, maxLength = 2_000) {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, maxLength) : undefined
}

function optionalCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function canonicalProgress(input, expectedRunId) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null
  if (input.schemaVersion !== SCHEMA_VERSION) return null
  if (input.runId !== expectedRunId) return null
  if (!PHASES.has(input.phase)) return null

  const eventId = optionalString(input.eventId, 128)
  const occurredAt = optionalString(input.occurredAt, 128)
  if (!eventId || !occurredAt) return null

  const current = optionalCount(input.current)
  const total = optionalCount(input.total)
  const pluginPackageName = optionalString(input.pluginPackageName, 512)
  const detail = optionalString(input.detail)

  const progress = {
    schemaVersion: SCHEMA_VERSION,
    runId: expectedRunId,
    eventId,
    phase: input.phase,
    occurredAt,
  }
  if (current !== undefined) progress.current = current
  if (total !== undefined) progress.total = total
  if (pluginPackageName) progress.pluginPackageName = pluginPackageName
  if (detail) progress.detail = detail
  return progress
}

export function createStartupProgressCoordinator(input) {
  const clients = new Set()
  const recentPlugins = []
  let current = null
  let listening = false

  const broadcast = (progress) => {
    const frame = `${JSON.stringify(progress)}\n`
    for (const client of clients) {
      if (!client.destroyed && client.writable) {
        client.write(frame)
      }
    }
  }

  const accept = (candidate) => {
    const progress = canonicalProgress(candidate, input.runId)
    if (!progress) return null

    if (progress.phase === "preparing_plugin" && progress.pluginPackageName) {
      const duplicateIndex = recentPlugins.indexOf(progress.pluginPackageName)
      if (duplicateIndex !== -1) recentPlugins.splice(duplicateIndex, 1)
      recentPlugins.push(progress.pluginPackageName)
      if (recentPlugins.length > MAX_RECENT_PLUGINS) recentPlugins.shift()
    }

    current = {
      ...progress,
      ...(recentPlugins.length > 0
        ? { recentPlugins: [...recentPlugins] }
        : {}),
    }
    broadcast(current)
    return current
  }

  const server = net.createServer((client) => {
    clients.add(client)
    client.setEncoding("utf8")
    if (current) client.write(`${JSON.stringify(current)}\n`)

    let buffer = ""
    client.on("data", (chunk) => {
      buffer += chunk
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) {
        client.destroy()
        return
      }

      let newline = buffer.indexOf("\n")
      while (newline !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (line) {
          try {
            accept(JSON.parse(line))
          } catch {
            // Malformed progress frames are ignored at this local diagnostic seam.
          }
        }
        newline = buffer.indexOf("\n")
      }
    })
    client.once("close", () => clients.delete(client))
    client.once("error", () => clients.delete(client))
  })

  const removeSocket = () => {
    try {
      fs.rmSync(input.socketPath, { force: true })
    } catch {
      // The next startup will resolve an unavailable socket as a normal retry.
    }
  }

  return {
    get current() {
      return current
    },
    listen: () =>
      new Promise((resolve, reject) => {
        fs.mkdirSync(path.dirname(input.socketPath), { recursive: true })
        removeSocket()
        server.once("error", reject)
        server.listen(input.socketPath, () => {
          server.off("error", reject)
          fs.chmodSync(input.socketPath, 0o600)
          listening = true
          resolve()
        })
      }),
    publish: (phase, details = {}) =>
      accept({
        schemaVersion: SCHEMA_VERSION,
        runId: input.runId,
        eventId: crypto.randomUUID(),
        phase,
        occurredAt: new Date().toISOString(),
        ...details,
      }),
    accept,
    close: () =>
      new Promise((resolve) => {
        for (const client of clients) client.destroy()
        clients.clear()
        if (!listening) {
          removeSocket()
          resolve()
          return
        }
        server.close(() => {
          listening = false
          removeSocket()
          resolve()
        })
      }),
  }
}
