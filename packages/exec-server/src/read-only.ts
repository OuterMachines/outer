import {
  PlaceError,
  placeError,
  readOnlyShellArguments,
  type PlaceProcessStart,
  type PlaceReadOnlyProcessStart,
  type PlaceResource,
} from "@outer/services/place"
import {
  type HostExecOutput,
  type LocalPlaceSpool,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import type { PlaceProcess, PlaceProcessOwner } from "@outer/services/place"
import {
  Clock,
  Effect,
  Exit,
  Fiber,
  Option,
  type Scope,
  type Types,
} from "effect"
import {
  EXEC_RUNTIME_GUEST_LAUNCH,
  type ExecProcessRequest,
  type ExecProcessResponse,
} from "#exec-server/process"
import type { ExecFenceMetadata } from "#exec-server/protocol"
import type {
  ExecServerAttach,
  ExecServerAttachOptions,
} from "#exec-server/socket-client"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outer/place-kernel/exec-server-host-protocol"
import * as Base64 from "effect/encoding/Base64"

export const EXEC_SERVER_GUEST_EXECUTABLES = {
  linux: "/usr/sbin/outer-exec-server",
  macos: "/usr/local/sbin/outer-exec-server",
} as const

export type ExecServerGuestPlatform = keyof typeof EXEC_SERVER_GUEST_EXECUTABLES

const READ_ONLY_PROCESS_DEADLINE_MS = 600_000

const unreadable = (cause: unknown) =>
  cause instanceof PlaceError
    ? cause
    : placeError({
        code: "transport_failed",
        message: "The exec server's process sent output it could not read.",
        cause,
      })

export type ExecProcessKeep = {
  readonly record: (input: {
    readonly processRef: string
    readonly owner: PlaceProcessOwner | undefined
    readonly toolServer: { readonly key: string } | undefined
  }) => Effect.Effect<void>
  readonly spool: (
    processRef: string,
  ) => Effect.Effect<LocalPlaceSpool, PlaceError, Scope.Scope>
  readonly settled: (input: {
    readonly processRef: string
    readonly state: "jobs" | "exited" | "ended"
    readonly exit?: unknown
    readonly reason?: string
  }) => Effect.Effect<void>
  readonly reown?: (input: {
    readonly processRef: string
    readonly owner: PlaceProcessOwner
  }) => Effect.Effect<void>
}

export type ExecReadOnlyAttach = (
  request: ExecServerAttach,
  options?: ExecServerAttachOptions,
) => Effect.Effect<
  {
    readonly output: Effect.Effect<HostExecOutput, PlaceError>
    readonly write: (payload: Uint8Array) => Effect.Effect<void, PlaceError>
    readonly closeInput: Effect.Effect<void, PlaceError>
  },
  PlaceError,
  Scope.Scope
>

export const makeExecReadOnlyProcess = (input: {
  readonly processPrefix: string
  readonly guestPlatform: ExecServerGuestPlatform
  readonly environment?: ReadonlyArray<string> | undefined
  readonly fence: ExecFenceMetadata
  readonly exchange: (
    request: ExecProcessRequest,
  ) => Effect.Effect<ExecProcessResponse, PlaceError>
  readonly attach: ExecReadOnlyAttach
}): NonNullable<PlaceResource["startReadOnlyProcess"]> => {
  const start = makeExecProcess({
    ...input,
    kind: "read-only",
    timeoutMs: READ_ONLY_PROCESS_DEADLINE_MS,
  })
  return (readOnly: PlaceReadOnlyProcessStart) =>
    start({
      argv: [
        EXEC_SERVER_GUEST_EXECUTABLES[input.guestPlatform],
        "read-only",
        "--",
        ...readOnlyShellArguments(readOnly.command),
      ],
      cwd: readOnly.cwd,
      environment: readOnly.environment,
    })
}

let spawnedProcesses = 0

type ExecPlaceSpawnRequest = Extract<
  ExecProcessRequest,
  { readonly action: "spawn"; readonly executable: string }
>

export const makeExecProcess = (input: {
  readonly processPrefix: string
  readonly kind: string
  readonly timeoutMs: number
  readonly environment?: ReadonlyArray<string> | undefined
  readonly fence: ExecFenceMetadata
  readonly exchange: (
    request: ExecProcessRequest,
  ) => Effect.Effect<ExecProcessResponse, PlaceError>
  readonly attach: ExecReadOnlyAttach
  readonly keep?: ExecProcessKeep | undefined
  readonly jobEnvironment?: true | undefined
}): NonNullable<PlaceResource["startProcess"]> => {
  return (start: PlaceProcessStart) =>
    Effect.gen(function* () {
      spawnedProcesses += 1
      const processId = `${input.processPrefix}:${input.kind}:${String(spawnedProcesses)}`
      let frame = 0
      const identity = () => ({
        protocol: EXEC_PROCESS_PROTOCOL_VERSION,
        commandId: `${processId}:${++frame}`,
        leaseId: input.fence.leaseId,
        epoch: input.fence.epoch,
        processId,
      })
      const spawn: Types.Mutable<ExecPlaceSpawnRequest> = {
        ...identity(),
        action: "spawn",
        executable: start.argv[0]!,
        arguments: start.argv.slice(1),
        environment: [
          ...(
            input.environment ?? EXEC_RUNTIME_GUEST_LAUNCH.environment
          ).filter((entry) => !(entry.split("=", 1)[0]! in start.environment)),
          ...Object.entries(start.environment).map(
            ([name, value]) => `${name}=${value}`,
          ),
        ],
        cwd: start.cwd,
        admission: Base64.encode("{}"),
        timeoutMs: input.timeoutMs,
      }
      if (start.backgroundJobs !== undefined)
        spawn.backgroundJobs = start.backgroundJobs
      if (input.jobEnvironment === true) spawn.jobEnvironment = true
      const keep = input.keep
      const stop = input
        .exchange({
          ...identity(),
          action: "stop",
          stdoutOffset: 0,
          stderrOffset: 0,
        })
        .pipe(
          Effect.asVoid,
          Effect.andThen(
            keep === undefined
              ? Effect.void
              : keep.settled({
                  processRef: processId,
                  state: "ended",
                  reason: "Outer stopped it",
                }),
          ),
        )
      const stopped = stop.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "A read-only command was not stopped cleanly when its call ended.",
            { cause },
          ),
        ),
      )
      const spawning = yield* Effect.forkDetach(input.exchange(spawn))
      yield* Effect.uninterruptibleMask((restore) =>
        restore(Fiber.join(spawning)).pipe(
          Effect.onInterrupt(() =>
            Fiber.await(spawning).pipe(
              Effect.flatMap((spawned) =>
                Exit.isSuccess(spawned)
                  ? Effect.logInfo(
                      "A process started after its call was given up, so Outer stopped it.",
                      { processId },
                    ).pipe(Effect.andThen(stopped))
                  : Effect.void,
              ),
              Effect.forkDetach,
            ),
          ),
          Effect.andThen(
            Effect.addFinalizer(() =>
              keep === undefined ? stopped : unlessStoppingSilently(stopped),
            ),
          ),
        ),
      )
      if (keep !== undefined)
        yield* keep.record({
          processRef: processId,
          owner: start.owner,
          toolServer: start.toolServer,
        })
      const jobsRunning = input
        .exchange({ ...identity(), action: "inspect" })
        .pipe(Effect.map((inspected) => inspected.jobs === true))
      const spool =
        keep === undefined || start.owner === undefined
          ? undefined
          : yield* keep.spool(processId)
      const attached = yield* input.attach(
        {
          ...identity(),
          action: "attach",
          stdoutOffset: 0,
          stderrOffset: 0,
        },
        spool === undefined
          ? undefined
          : {
              keep: (next) =>
                next.kind === "exit"
                  ? Effect.void
                  : spool.append(next.kind, next.payload),
              skipped: spool.skipped,
            },
      )
      const output =
        keep === undefined
          ? attached.output
          : attached.output.pipe(
              Effect.tap((next) =>
                next.kind === "exit"
                  ? keep.settled({
                      processRef: processId,
                      state: next.jobs === true ? "jobs" : "exited",
                      exit: {
                        exitCode: next.exitCode,
                        ...(next.exitSignal === undefined
                          ? {}
                          : { exitSignal: next.exitSignal }),
                      },
                    })
                  : Effect.void,
              ),
            )
      return {
        output,
        write: attached.write,
        closeInput: attached.closeInput,
        stop,
        jobsRunning,
        reown: (owner: PlaceProcessOwner) =>
          keep?.reown?.({ processRef: processId, owner }) ?? Effect.void,
      }
    }).pipe(Effect.mapError(unreadable))
}

export const makeExecKeptProcess =
  (input: {
    readonly fence: ExecFenceMetadata
    readonly exchange: (
      request: ExecProcessRequest,
    ) => Effect.Effect<ExecProcessResponse, PlaceError>
    readonly attach: ExecReadOnlyAttach
    readonly keep?: ExecProcessKeep | undefined
  }) =>
  (processId: string) =>
    Effect.gen(function* () {
      const takenAt = yield* Clock.currentTimeMillis
      let frame = 0
      const identity = () => ({
        protocol: EXEC_PROCESS_PROTOCOL_VERSION,
        commandId: `${processId}:taken-${String(takenAt)}:${++frame}`,
        leaseId: input.fence.leaseId,
        epoch: input.fence.epoch,
        processId,
      })
      const inspected = yield* input
        .exchange({ ...identity(), action: "inspect" })
        .pipe(Effect.option)
      if (
        Option.isNone(inspected) ||
        inspected.value.state !== "running" ||
        inspected.value.pid === null
      )
        return Option.none<PlaceProcess>()
      const keep = input.keep
      const stop = input
        .exchange({
          ...identity(),
          action: "stop",
          stdoutOffset: 0,
          stderrOffset: 0,
        })
        .pipe(
          Effect.asVoid,
          Effect.andThen(
            keep === undefined
              ? Effect.void
              : keep.settled({
                  processRef: processId,
                  state: "ended",
                  reason: "Outer stopped it",
                }),
          ),
        )
      yield* Effect.addFinalizer(() =>
        unlessStoppingSilently(stop).pipe(Effect.ignore),
      )
      const attached = yield* input.attach(
        {
          ...identity(),
          action: "attach",
          stdoutOffset: 0,
          stderrOffset: 0,
          resume: true,
        },
        {
          adoptInput: true,
          skipped: () => Effect.void,
          openingFrom: takenAt,
        },
      )
      const output =
        keep === undefined
          ? attached.output
          : attached.output.pipe(
              Effect.tap((next) =>
                next.kind === "exit"
                  ? keep.settled({
                      processRef: processId,
                      state: next.jobs === true ? "jobs" : "exited",
                      exit: {
                        exitCode: next.exitCode,
                        ...(next.exitSignal === undefined
                          ? {}
                          : { exitSignal: next.exitSignal }),
                      },
                    })
                  : Effect.void,
              ),
            )
      const process: PlaceProcess = {
        output,
        write: attached.write,
        closeInput: attached.closeInput,
        stop,
        jobsRunning: input
          .exchange({ ...identity(), action: "inspect" })
          .pipe(Effect.map((answer) => answer.jobs === true)),
      }
      return Option.some(process)
    }).pipe(Effect.mapError(unreadable))
