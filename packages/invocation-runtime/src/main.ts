import type {
  RunnerExecutorOpen,
  RunnerExecutorSpare,
  RunnerExecutorTurn,
} from "@outer/invocation-runtime-protocol"
import { disposeLocalCoreToolPlaceSessions } from "@outer/tools/core"
import { Deferred, Effect, ManagedRuntime, Result } from "effect"
import {
  loadExecutor,
  preloadExecutorsNamedIn,
} from "#runner-host/executor-resolution"
import {
  type ExecutorHosts,
  makeExecutorHosts,
} from "#runner-host/executor-hosts"
import {
  type ExecutorSessionHost,
  makeExecutorSessionHost,
} from "#runner-host/executor-session"
import { makeRuntime } from "#runner-effect-runtime"
import { disposePlaceMcpServers } from "#runner-host/place-mcp-servers"
import { RunnerHostSessionBootstrapService } from "#runner-host/session-bootstrap"
import { SESSION_LET_GO, sessionGoneOutput } from "#runner-host/session-gone"
import { applyRunnerProcessTitle } from "./process-title.js"
import {
  drainRunnerToolProgramHostResolutionBarrier,
  makeRunnerToolProgramHostResolutionBarrier,
  type RunnerToolProgramHostResolutionBarrier,
  type RunnerTransportApi,
  RunnerTransportService,
  withRunnerToolProgramHostResolutionBarrier,
} from "#runner-channel"
import { startRunnerHeartbeat } from "./runner-heartbeat.js"
import { runnerSessionServicesLayer } from "#runner-services/live"
import { RunnerTransportLayer } from "#runner-services/transport"

applyRunnerProcessTitle()

const SESSION_DRAIN_BOUND = "10 seconds"

function log(message: string): void {
  console.error(`[invocation-runtime] ${message}`)
}

function messageOf(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause)
}

type RunnerSession = {
  readonly host: ExecutorSessionHost
  readonly barrier: RunnerToolProgramHostResolutionBarrier
  readonly dispose: () => Promise<void>
}

async function pumpToolProgramHostResolutions(input: {
  readonly transport: RunnerTransportApi
  readonly sessions: ReadonlyMap<string, RunnerSession>
}): Promise<void> {
  while (true) {
    const next = await input.transport.receiveToolProgramHostResolution()
    if (!next) return
    const session = input.sessions.get(next.sessionId)
    if (session === undefined) {
      log(
        `A Tool Program resolution arrived for session ${next.sessionId}, which is not open.`,
      )
      continue
    }
    try {
      await withRunnerToolProgramHostResolutionBarrier(
        session.barrier,
        async () => {
          const control = session.host.executionSurfaceHostControl()
          if (control === undefined)
            throw new Error(
              "A Tool Program resolution arrived for a turn with no execution surface.",
            )
          const consumption = await Effect.runPromise(
            control.resolvePause(next.resolution.command).pipe(
              Effect.catch((diagnostic) =>
                Effect.succeed({
                  status: "refused" as const,
                  resolutionId: next.resolution.command.resolutionId,
                  diagnostic,
                }),
              ),
            ),
          )
          await input.transport
            .forSession(next.sessionId)
            .emitToolProgramHostResolutionAck({
              resolution: next.resolution,
              consumption,
            })
        },
      )
    } catch (cause) {
      log(
        `A Tool Program resolution for session ${next.sessionId} failed: ${messageOf(cause)}`,
      )
    }
  }
}

async function openRunnerSession(input: {
  readonly transport: RunnerTransportApi
  readonly hosts: ExecutorHosts
  readonly sessionId: string
  readonly ended: () => void
}): Promise<RunnerSession> {
  const channel = input.transport.forSession(input.sessionId)
  const services = ManagedRuntime.make(runnerSessionServicesLayer(channel))
  const bootstrap = await services.runPromise(
    RunnerHostSessionBootstrapService.use((service) => Effect.succeed(service)),
  )
  const barrier = makeRunnerToolProgramHostResolutionBarrier()
  const host = makeExecutorSessionHost({
    channel,
    bootstrap,
    bootstrapState: (state) => services.runPromise(bootstrap.bootstrap(state)),
    loadExecutor: (execution) => services.runPromise(loadExecutor(execution)),
    beforeOutput: () => drainRunnerToolProgramHostResolutionBarrier(barrier),
    sessionEnded: (reason) => {
      log(`Session ${input.sessionId}'s harness ended on its own: ${reason}`)
      input.ended()
    },
    hosts: input.hosts,
    log,
  })
  return { host, barrier, dispose: () => services.dispose() }
}

function preloadNamedExecutors() {
  void Effect.runPromise(
    preloadExecutorsNamedIn(process.env).pipe(
      Effect.map((loaded) => {
        for (const outcome of loaded)
          if (Result.isFailure(outcome))
            log(
              `An executor named to load ahead did not load: ${outcome.failure.message}`,
            )
      }),
      Effect.catch((cause) => Effect.sync(() => log(cause.message))),
    ),
  )
}

export async function main(): Promise<void> {
  preloadNamedExecutors()
  const transportServices = makeRuntime(RunnerTransportLayer)
  const transport = await transportServices.runPromise(
    RunnerTransportService.use((service) => Effect.succeed(service)),
  )
  const sessions = new Map<string, RunnerSession>()
  const hosts = makeExecutorHosts({
    callRuntimePack: (call) =>
      transport.forSession(call.sessionId).callRuntimePack(call),
    log,
    spareEnded: (spare) =>
      void transport
        .forSession(spare)
        .emitClosed()
        .catch((error) =>
          log(`Spare ${spare}'s end could not be told: ${messageOf(error)}`),
        ),
    inTurn: (sessionId) => sessions.get(sessionId)?.host.inTurn() ?? false,
  })
  const chains = new Map<string, Promise<void>>()
  const fatal = Deferred.makeUnsafe<null>()

  const schedule = (sessionId: string, work: () => Promise<void>) => {
    const next = (chains.get(sessionId) ?? Promise.resolve())
      .then(work)
      .catch((error) => {
        log(`Fatal runner error: ${messageOf(error)}`)
        process.exitCode = 1
        Deferred.doneUnsafe(fatal, Effect.succeed(null))
      })
    chains.set(sessionId, next)
    void next.finally(() => {
      if (chains.get(sessionId) === next) chains.delete(sessionId)
    })
  }

  const close = async (sessionId: string) => {
    const session = sessions.get(sessionId)
    if (session === undefined) {
      await hosts.drop(sessionId)
      await transport.forSession(sessionId).emitClosed()
      return
    }
    sessions.delete(sessionId)
    try {
      await session.host.close(sessionId)
    } finally {
      await session.dispose()
    }
  }

  const open = async (command: RunnerExecutorOpen) => {
    const session = await openRunnerSession({
      transport,
      hosts,
      sessionId: command.sessionId,
      ended: () => schedule(command.sessionId, () => close(command.sessionId)),
    })
    sessions.set(command.sessionId, session)
    await session.host.open(command).catch(async (error) => {
      log(`Session ${command.sessionId} could not open: ${messageOf(error)}`)
      await close(command.sessionId)
    })
  }

  const spare = async (command: RunnerExecutorSpare) => {
    const channel = transport.forSession(command.sessionId)
    const parked = await (
      sessions.get(command.from)?.host.spare(command) ??
      Promise.resolve(undefined)
    ).catch((error) => {
      log(`Spare ${command.sessionId} could not start: ${messageOf(error)}`)
      return undefined
    })
    if (parked === undefined) await channel.emitClosed()
    else await channel.emitOpened({ sessionId: command.sessionId, ...parked })
  }

  const turn = async (command: RunnerExecutorTurn) => {
    const session = sessions.get(command.sessionId)
    const ended = session?.host.harnessEnded()
    if (session !== undefined && ended === undefined)
      return session.host.turn(command)
    if (session !== undefined) await close(command.sessionId)
    const channel = transport.forSession(command.sessionId)
    try {
      await channel.emitFinalOutput(
        sessionGoneOutput(
          ended === undefined
            ? SESSION_LET_GO
            : `This Task's harness had ended before the turn reached it (${ended.replace(/\.$/u, "")}), so the turn starts again at once in a new session.`,
        ),
      )
    } finally {
      channel.releaseTurn()
    }
  }

  transport.handleControl({
    steer: (sessionId, steer) =>
      sessions.get(sessionId)?.host.steer(steer) ?? Promise.resolve("refused"),
    interrupt: (sessionId) =>
      sessions.get(sessionId)?.host.interrupt() ?? Promise.resolve(),
    compact: (sessionId) =>
      sessions.get(sessionId)?.host.compact(sessionId) ??
      Promise.resolve({
        outcome: "unavailable",
        reason: "This Task's session is no longer open.",
      }),
    stopCompacting: (sessionId) =>
      sessions.get(sessionId)?.host.stopCompacting(sessionId) ??
      Promise.resolve(),
    readOnlyCommand: (sessionId, request) =>
      sessions.get(sessionId)?.host.readOnlyCommand(request) ??
      Promise.resolve({
        kind: "refused",
        message: "This Task's session is no longer open.",
      }),
  })
  void pumpToolProgramHostResolutions({ transport, sessions }).catch((error) =>
    log(`Tool Program host-resolution channel failed: ${messageOf(error)}`),
  )
  const stopped = Effect.runPromise(Deferred.await(fatal))
  let stopHeartbeat: (() => void) | undefined
  try {
    while (true) {
      const command = await Promise.race([transport.nextCommand(), stopped])
      if (command === null) return
      const intervalMs = transport.heartbeatIntervalMs()
      stopHeartbeat ??=
        intervalMs === undefined
          ? undefined
          : startRunnerHeartbeat({
              intervalMs,
              runnerChannel: transport,
              onError: (error) =>
                log(`Failed to emit runner heartbeat: ${error.message}`),
            })
      switch (command.kind) {
        case "open":
          schedule(command.open.sessionId, () => open(command.open))
          break
        case "turn":
          schedule(command.turn.sessionId, () => turn(command.turn))
          break
        case "spare":
          schedule(command.spare.sessionId, () => spare(command.spare))
          break
        case "close":
          schedule(command.sessionId, () => close(command.sessionId))
          break
        case "unhost":
          void hosts.unhost(command.host)
          break
      }
    }
  } finally {
    await Effect.runPromise(
      Effect.promise(() => Promise.allSettled(chains.values())).pipe(
        Effect.timeoutOption(SESSION_DRAIN_BOUND),
      ),
    )
    stopHeartbeat?.()
    await Promise.allSettled(
      [...sessions.values()].map((session) => session.dispose()),
    )
    await hosts.close()
    await disposePlaceMcpServers()
    await disposeLocalCoreToolPlaceSessions()
    await transportServices.dispose()
  }
}
