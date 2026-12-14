import { Effect } from "effect"
import {
  gatewayVolumeSettings,
  makeHostProcessEnvironment,
} from "@outer/process-environment/host"
import { spawn } from "@outer/process-environment/native"
import { type ChildProcess } from "node:child_process"
import { randomUUID } from "node:crypto"
import { createServer } from "node:net"
import type { SdkBoundaryValue } from "./boundary-values.js"

const STARTUP_POLL_INTERVAL_MS = 100
const STARTUP_PROBE_TIMEOUT_MS = 1000
const SHUTDOWN_GRACE_TIMEOUT_MS = 25000
const FORCE_SHUTDOWN_TIMEOUT_MS = 5000
const SHUTDOWN_REQUEST_TIMEOUT_MS = 750
const SHUTDOWN_TOKEN_ENV = "OUTER_GATEWAY_SHUTDOWN_TOKEN"
const PARENT_PID_ENV = "OUTER_GATEWAY_PARENT_PID"

export interface OuterServerHostDependencies {
  readonly createServer: typeof createServer
  readonly spawn: typeof spawn
}

const defaultServerHostDependencies: OuterServerHostDependencies = {
  createServer,
  spawn,
}

export type ServerOptions = {
  command: string
  hostname?: string
  readyHostname?: string
  port?: number
  signal?: AbortSignal
  timeout?: number
  env?: NodeJS.ProcessEnv
  args?: string[]
  cwd?: string
  printOutput?: boolean
  processName?: string
  onLifecycleEvent?: (event: ServerLifecycleEvent) => void
}

export type CloseOuterServerOptions = {
  waitForExit?: boolean
}

export type OuterServerHandle = {
  url: string
  close(options?: CloseOuterServerOptions): Promise<void>
}

export type ServerLifecycleEvent = {
  phase: string
  durationMs?: number
  totalDurationMs?: number
  attempt?: number
  ready?: boolean
  pid?: number
  url?: string
  command?: string
  port?: number
  hostname?: string
  errorMessage?: string
}

type ReleasableHandle = {
  destroy?: () => void
  removeAllListeners?: (...args: any[]) => SdkBoundaryValue
  unref?: () => void
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function emitLifecycleEvent(
  options: ServerOptions,
  event: ServerLifecycleEvent,
): void {
  try {
    options.onLifecycleEvent?.(event)
  } catch {
    // diagnostic callbacks must never affect server startup
  }
}

function hasProcessExited(proc: ChildProcess): boolean {
  return proc.exitCode !== null || proc.signalCode !== null
}

function waitForProcessExit(
  proc: ChildProcess,
  timeoutMs?: number,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (hasProcessExited(proc)) {
      resolve(true)
      return
    }

    let timeout: ReturnType<typeof setTimeout> | undefined

    const finish = (exited: boolean) => {
      if (timeout) {
        clearTimeout(timeout)
      }
      proc.off("exit", onExit)
      proc.off("close", onClose)
      resolve(exited)
    }

    const onExit = () => finish(true)
    const onClose = () => finish(true)

    proc.once("exit", onExit)
    proc.once("close", onClose)

    if (typeof timeoutMs === "number") {
      timeout = setTimeout(() => finish(false), timeoutMs)
      timeout.unref?.()
    }
  })
}

function releaseHandle(handle: ReleasableHandle | null | undefined): void {
  if (!handle) return
  handle.removeAllListeners?.()
  handle.unref?.()
  handle.destroy?.()
}

function releaseChildProcess(proc: ChildProcess): void {
  proc.removeAllListeners("error")
  proc.removeAllListeners("exit")
  proc.removeAllListeners("close")
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  releaseHandle(proc.stdin as ReleasableHandle | null | undefined)
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  releaseHandle(proc.stdout as ReleasableHandle | null | undefined)
  // SAFETY: The surrounding guards or construction establish the asserted SDK boundary shape.
  releaseHandle(proc.stderr as ReleasableHandle | null | undefined)
  proc.unref?.()
}

async function terminateChildProcess(
  proc: ChildProcess,
  options?: CloseOuterServerOptions,
): Promise<void> {
  const waitForExit = options?.waitForExit ?? true
  if (hasProcessExited(proc)) {
    return
  }

  try {
    proc.kill("SIGTERM")
  } catch {
    // best-effort graceful shutdown
  }

  if (!waitForExit) {
    releaseChildProcess(proc)
    return
  }

  const exitedGracefully = await waitForProcessExit(
    proc,
    SHUTDOWN_GRACE_TIMEOUT_MS,
  )
  if (exitedGracefully) {
    return
  }

  try {
    proc.kill("SIGKILL")
  } catch {
    // best-effort forced shutdown
  }

  await waitForProcessExit(proc, FORCE_SHUTDOWN_TIMEOUT_MS)
}

async function forceKillChildProcess(proc: ChildProcess): Promise<void> {
  if (hasProcessExited(proc)) {
    return
  }

  try {
    proc.kill("SIGKILL")
  } catch {
    // best-effort forced shutdown
  }

  await waitForProcessExit(proc, FORCE_SHUTDOWN_TIMEOUT_MS)
}

async function requestGatewayShutdown(input: {
  readonly url: string
  readonly token: string
}): Promise<void> {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    SHUTDOWN_REQUEST_TIMEOUT_MS,
  )
  timeout.unref?.()
  try {
    const response = await fetch(`${input.url}/__outer/server/shutdown`, {
      method: "POST",
      headers: {
        "x-outer-shutdown-token": input.token,
      },
      signal: controller.signal,
    })
    if (!response.ok) {
      throw new Error(
        `Gateway shutdown request failed with status ${response.status}`,
      )
    }
  } finally {
    clearTimeout(timeout)
  }
}

async function waitForGatewayShutdownOrForce(proc: ChildProcess) {
  const exitedGracefully = await waitForProcessExit(
    proc,
    SHUTDOWN_GRACE_TIMEOUT_MS,
  )
  if (exitedGracefully) {
    return
  }

  await forceKillChildProcess(proc)
}

async function isGatewayReady(url: string): Promise<boolean> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), STARTUP_PROBE_TIMEOUT_MS)

  try {
    const response = await fetch(`${url}/gateway/ready`, {
      signal: controller.signal,
    })
    return response.ok
  } catch {
    return false
  } finally {
    clearTimeout(timeout)
  }
}

async function assertPortAvailable(
  hostname: string,
  port: number,
  dependencies: OuterServerHostDependencies,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const probe = dependencies.createServer()

    probe.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE") {
        reject(
          new Error(
            `Cannot start Outer server on ${hostname}:${port}: port is already in use`,
          ),
        )
        return
      }

      reject(
        new Error(
          `Cannot start Outer server on ${hostname}:${port}: ${err.message}`,
        ),
      )
    })

    probe.once("listening", () => {
      probe.close((err) => {
        if (err) {
          reject(err)
          return
        }
        resolve()
      })
    })

    probe.listen(port, hostname)
  })
}

export async function createOuterServer(
  options: ServerOptions,
  dependencies: OuterServerHostDependencies = defaultServerHostDependencies,
): Promise<OuterServerHandle> {
  options = Object.assign(
    {
      hostname: "127.0.0.1",
      port: 4040,
      timeout: 10000,
      printOutput: false,
    },
    options,
  )

  const hostname = options.hostname ?? "127.0.0.1"
  const readyHostname = options.readyHostname ?? hostname
  const port = options.port ?? 4040
  const timeoutMs = options.timeout ?? 10000
  const shutdownToken = randomUUID()

  const startupStartedAt = Date.now()
  const portCheckStartedAt = Date.now()
  await assertPortAvailable(hostname, port, dependencies)
  emitLifecycleEvent(options, {
    phase: "port_check.completed",
    hostname,
    port,
    durationMs: Date.now() - portCheckStartedAt,
    totalDurationMs: Date.now() - startupStartedAt,
  })

  const resolvedCommand = {
    command: options.command,
    args: options.args ?? [],
    cwd: options.cwd,
  }

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    LANG: process.env.LANG,
    LC_ALL: process.env.LC_ALL,
    USER: process.env.USER,
    LOGNAME: process.env.LOGNAME,
    SHELL: process.env.SHELL,
    TZ: process.env.TZ,
    ...gatewayVolumeSettings(process.env),
    OUTER_GATEWAY_HOST: hostname,
    OUTER_GATEWAY_PORT: String(port),
    ...options.env,
    [PARENT_PID_ENV]: String(process.pid),
    [SHUTDOWN_TOKEN_ENV]: shutdownToken,
  }

  const url = `http://${readyHostname}:${port}`

  const spawnStartedAt = Date.now()
  const proc = dependencies.spawn(
    resolvedCommand.command,
    resolvedCommand.args,
    {
      signal: options.signal,
      env: Effect.runSync(
        makeHostProcessEnvironment({
          purpose: "gateway_host",
          launchDeclaration: env,
        }),
      ),
      cwd: options.cwd ?? resolvedCommand.cwd,
      ...(options.processName?.trim()
        ? { argv0: options.processName.trim() }
        : undefined),
    },
  )
  emitLifecycleEvent(options, {
    phase: "process.spawned",
    command: resolvedCommand.command,
    pid: proc.pid,
    url,
    durationMs: Date.now() - spawnStartedAt,
    totalDurationMs: Date.now() - startupStartedAt,
  })
  let closePromise: Promise<void> | undefined

  const MAX_STARTUP_OUTPUT_CHARS = 65_536
  let output = ""
  let startupFinished = false
  let processError: Error | undefined
  const appendOutput = (text: string) => {
    if (startupFinished) return
    output += text
    if (output.length > MAX_STARTUP_OUTPUT_CHARS) {
      output = output.slice(-MAX_STARTUP_OUTPUT_CHARS)
    }
  }
  proc.stdout?.on("data", (chunk) => {
    const text = chunk.toString()
    appendOutput(text)
    if (options.printOutput) {
      process.stdout.write(text)
    }
  })
  proc.stderr?.on("data", (chunk) => {
    const text = chunk.toString()
    appendOutput(text)
    if (options.printOutput) {
      process.stderr.write(text)
    }
  })
  proc.on("error", (err) => {
    processError = err
  })

  try {
    const startedAt = Date.now()
    let attempt = 0
    while (Date.now() - startedAt < timeoutMs) {
      if (options.signal?.aborted) {
        throw new Error("Aborted")
      }

      if (processError) {
        throw processError
      }

      if (proc.exitCode !== null || proc.signalCode !== null) {
        throw new Error(
          `Outer process exited with code ${proc.exitCode} and signal ${proc.signalCode}`,
        )
      }

      attempt += 1
      const probeStartedAt = Date.now()
      const ready = await isGatewayReady(url)
      if (ready || attempt === 1 || attempt % 10 === 0) {
        emitLifecycleEvent(options, {
          phase: "ready_probe.completed",
          attempt,
          ready,
          url,
          durationMs: Date.now() - probeStartedAt,
          totalDurationMs: Date.now() - startupStartedAt,
        })
      }
      if (ready) {
        startupFinished = true
        output = ""
        emitLifecycleEvent(options, {
          phase: "ready",
          attempt,
          ready,
          url,
          durationMs: Date.now() - startedAt,
          totalDurationMs: Date.now() - startupStartedAt,
        })
        return {
          url,
          async close(closeOptions?: CloseOuterServerOptions) {
            const waitForExit = closeOptions?.waitForExit ?? true
            if (closePromise) {
              if (waitForExit) {
                await closePromise
              }
              return
            }

            if (hasProcessExited(proc)) {
              closePromise = Promise.resolve()
              return
            }

            const shutdownRequest = requestGatewayShutdown({
              url,
              token: shutdownToken,
            })

            if (!waitForExit) {
              closePromise = shutdownRequest.finally(() => {
                releaseChildProcess(proc)
              })
              await closePromise
              return
            }

            closePromise = shutdownRequest
              .then(() => waitForGatewayShutdownOrForce(proc))
              .catch(() => terminateChildProcess(proc))

            await closePromise
          },
        }
      }

      await delay(STARTUP_POLL_INTERVAL_MS)
    }

    throw new Error(
      `Timeout waiting for Outer server to start after ${timeoutMs}ms`,
    )
  } catch (err) {
    emitLifecycleEvent(options, {
      phase: "startup.failed",
      url,
      durationMs: Date.now() - startupStartedAt,
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    await terminateChildProcess(proc).catch(() => undefined)
    let message = err instanceof Error ? err.message : String(err)
    if (output.trim()) {
      message += `\nServer output: ${output}`
    }
    throw new Error(message, { cause: err })
  }
}
