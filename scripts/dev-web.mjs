import { spawn } from "@outer/process-environment/native"
import {
  gatewayTraceSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import http from "node:http"
import net from "node:net"
import https from "node:https"
import process from "node:process"

const mode = process.argv[2] === "detached" ? "detached" : "attached"
const command = "bun"
const webHost = process.env.OUTER_WEB_DEV_HOST || "127.0.0.1"
const webPort = process.env.OUTER_WEB_DEV_PORT || "5180"
const gatewayHost = process.env.OUTER_WEB_DEV_GATEWAY_HOST || "127.0.0.1"
const gatewayPort = process.env.OUTER_WEB_DEV_GATEWAY_PORT || "4040"
const gatewayUrl = `http://${gatewayHost}:${gatewayPort}`
const webUrl = `http://${webHost}:${webPort}`
const localBootstrapSecret = crypto.randomBytes(32).toString("base64url")
const localBootstrapSecretHeader = "x-outer-local-bootstrap-secret"
const GATEWAY_WAIT_SAID_EVERY_MS = 60_000

let shuttingDown = false
const children = new Set()

function terminateChildren(signal = "SIGINT") {
  shuttingDown = true

  for (const child of children) {
    if (!child.killed) {
      child.kill(signal)
    }
  }
}

function spawnProcess(name, args, env = {}) {
  const child = spawn(command, args, {
    cwd: process.cwd(),
    stdio: "inherit",
    env: Effect.runSync(
      makeHostProcessEnvironment({
        purpose: "client_acceptance",
        managedPlatform: process.env,
        launchDeclaration: {
          OUTER_RUNTIME_ROOT: process.env.OUTER_RUNTIME_ROOT,
          OUTER_GATEWAY_SQLITE_PATH: process.env.OUTER_GATEWAY_SQLITE_PATH,
          OUTER_SHARED_DATA_DIR: process.env.OUTER_SHARED_DATA_DIR,
          OUTER_SHARED_STORE_DIR: process.env.OUTER_SHARED_STORE_DIR,
          OUTER_SHARED_WORKSPACES_DIR: process.env.OUTER_SHARED_WORKSPACES_DIR,
          OUTER_SECRET_STORE_BACKEND: process.env.OUTER_SECRET_STORE_BACKEND,
          ...env,
        },
      }),
    ),
  })

  children.add(child)
  child.on("exit", (code, signal) => {
    children.delete(child)
    if (shuttingDown) return

    terminateChildren()

    if (signal) {
      console.error(`${name} stopped with signal ${signal}`)
      process.exit(1)
      return
    }

    process.exit(code ?? 0)
  })

  return child
}

async function waitForGateway() {
  const readinessUrl = new URL("/gateway/health", gatewayUrl)
  let sayAgainAt = Date.now() + GATEWAY_WAIT_SAID_EVERY_MS

  for (;;) {
    if (shuttingDown) return false
    try {
      const statusCode = await new Promise((resolve, reject) => {
        const transport = readinessUrl.protocol === "https:" ? https : http
        const request = transport.request(
          readinessUrl,
          {
            method: "GET",
            timeout: 2000,
            headers: {
              accept: "application/json",
              [localBootstrapSecretHeader]: localBootstrapSecret,
            },
          },
          (response) => {
            response.resume()
            resolve(response.statusCode ?? 0)
          },
        )
        request.on("timeout", () => {
          request.destroy(new Error("Gateway readiness probe timed out"))
        })
        request.on("error", reject)
        request.end()
      })

      if (statusCode >= 200 && statusCode < 300) {
        return true
      }
    } catch {
      // Keep waiting for the backend to boot.
    }

    if (Date.now() >= sayAgainAt) {
      console.log(
        `Still waiting for the Outer gateway at ${gatewayUrl}. A new checkout builds its runtime packs and plugins first.`,
      )
      sayAgainAt += GATEWAY_WAIT_SAID_EVERY_MS
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

process.on("SIGINT", () => {
  terminateChildren("SIGINT")
})

process.on("SIGTERM", () => {
  terminateChildren("SIGTERM")
})

function portInUse(host, port) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: Number(port) })
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => resolve(false))
  })
}

async function main() {
  console.log(`Starting Outer web dev in ${mode} mode`)
  console.log(`Gateway: ${gatewayUrl}`)
  console.log(`Web app: ${webUrl}`)

  if (await portInUse(gatewayHost, gatewayPort))
    throw new Error(
      `Something is already listening on ${gatewayUrl}, such as the desktop app's Gateway. Stop it, or set OUTER_WEB_DEV_GATEWAY_PORT and OUTER_RUNTIME_ROOT to run a separate Gateway.`,
    )
  if (await portInUse(webHost, webPort))
    throw new Error(
      `Something is already listening on ${webUrl}. Set OUTER_WEB_DEV_PORT to another port.`,
    )

  spawnProcess("distro", ["run", "--cwd", "products/outer", "dev"], {
    ...gatewayTraceSettings(process.env),
    OUTER_WEB_DEV_PROXY: "true",
    OUTER_WEB_SHELL_MODE: mode,
    OUTER_GATEWAY_CORS_ORIGINS: webUrl,
    OUTER_WEB_DEV_GATEWAY_HOST: gatewayHost,
    OUTER_WEB_DEV_GATEWAY_PORT: gatewayPort,
    OUTER_GATEWAY_LOCAL_BOOTSTRAP_SECRET: localBootstrapSecret,
  })

  if (!(await waitForGateway())) return

  spawnProcess(
    "web",
    [
      "run",
      "--cwd",
      "products/web",
      "dev",
      "--host",
      webHost,
      "--port",
      webPort,
      "--strictPort",
    ],
    {
      OUTER_WEB_DEV_GATEWAY_URL: gatewayUrl,
      OUTER_WEB_DEV_LOCAL_BOOTSTRAP_SECRET: localBootstrapSecret,
    },
  )
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  terminateChildren()
  process.exit(1)
})
