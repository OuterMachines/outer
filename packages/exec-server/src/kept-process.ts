import {
  placeErrorFromVisor,
  type PlaceError,
  type PlaceProcess,
  type PlaceProcessOwner,
  type PlaceProcessStart,
  type PlaceResource,
} from "@outer/services/place"
import {
  type LocalPlaceSpool,
  localPlacesStopSilently,
  unlessStoppingSilently,
} from "@outer/services/host-process"
import type { VisorError } from "@outermachines/visor/shared/errors"
import {
  execProcessSettled,
  makeExecProcess,
  makeExecReadOnlyProcess,
  type ExecProcess,
  type ExecProcessKeeper,
  type ExecProcessSettled,
  type ExecReadOnlyAttach,
} from "@outermachines/visor/agent/read-only"
import {
  EXEC_SERVER_GUEST_EXECUTABLES,
  type ExecServerGuestPlatform,
} from "#exec-server/guest-names"
import type {
  ExecProcessRequest,
  ExecProcessResponse,
} from "@outermachines/visor/agent/process"
import {
  EXEC_PROCESS_PROTOCOL_VERSION,
  type ExecFenceMetadata,
} from "@outermachines/visor/agent/protocol"
import { Clock, Effect, Option, type Scope, type Types } from "effect"

const OUTER_STOPPED_IT = "Outer stopped it"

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

export type ExecPlaceProcessExchange = (
  request: ExecProcessRequest,
) => Effect.Effect<ExecProcessResponse, VisorError | PlaceError>

const keptSettled = (keep: ExecProcessKeep, settled: ExecProcessSettled) => {
  const told: Types.Mutable<Parameters<ExecProcessKeep["settled"]>[0]> = {
    processRef: settled.processRef,
    state: settled.state,
  }
  if (settled.exit !== undefined) told.exit = settled.exit
  if (settled.stoppedByHost === true) told.reason = OUTER_STOPPED_IT
  return keep.settled(told)
}

const execProcessKeeper = (
  keep: ExecProcessKeep,
): ExecProcessKeeper<PlaceProcessStart, PlaceError> => ({
  record: ({ processRef, start }) =>
    keep.record({
      processRef,
      owner: start.owner,
      toolServer: start.toolServer,
    }),
  spool: ({ processRef, start }) =>
    start.owner === undefined
      ? Effect.succeed(undefined)
      : keep.spool(processRef),
  settled: (settled) => keptSettled(keep, settled),
  stopsSilently: localPlacesStopSilently,
})

const placeProcessOf = (
  process: ExecProcess<PlaceError>,
  keep: ExecProcessKeep | undefined,
): PlaceProcess => ({
  output: process.output.pipe(Effect.mapError(placeErrorFromVisor)),
  write: (payload) =>
    process.write(payload).pipe(Effect.mapError(placeErrorFromVisor)),
  closeInput: process.closeInput.pipe(Effect.mapError(placeErrorFromVisor)),
  stop: process.stop.pipe(Effect.mapError(placeErrorFromVisor)),
  jobsRunning: process.jobsRunning.pipe(Effect.mapError(placeErrorFromVisor)),
  reown: (owner: PlaceProcessOwner) =>
    keep?.reown?.({ processRef: process.processId, owner }) ?? Effect.void,
})

export const makeExecPlaceReadOnlyProcess = (input: {
  readonly processPrefix: string
  readonly guestPlatform: ExecServerGuestPlatform
  readonly environment?: ReadonlyArray<string> | undefined
  readonly fence: ExecFenceMetadata
  readonly exchange: ExecPlaceProcessExchange
  readonly attach: ExecReadOnlyAttach<PlaceError>
}): NonNullable<PlaceResource["startReadOnlyProcess"]> => {
  const start = makeExecReadOnlyProcess<PlaceError>({
    ...input,
    agentExecutable: EXEC_SERVER_GUEST_EXECUTABLES[input.guestPlatform],
  })
  return (readOnly) =>
    start(readOnly).pipe(
      Effect.map((process) => placeProcessOf(process, undefined)),
      Effect.mapError(placeErrorFromVisor),
    )
}

export const makeExecPlaceProcess = (input: {
  readonly processPrefix: string
  readonly kind: string
  readonly timeoutMs: number
  readonly environment?: ReadonlyArray<string> | undefined
  readonly fence: ExecFenceMetadata
  readonly exchange: ExecPlaceProcessExchange
  readonly attach: ExecReadOnlyAttach<PlaceError>
  readonly keep?: ExecProcessKeep | undefined
  readonly jobEnvironment?: true | undefined
}): NonNullable<PlaceResource["startProcess"]> => {
  const keep = input.keep
  const start = makeExecProcess<PlaceProcessStart, PlaceError>({
    ...input,
    keep: keep === undefined ? undefined : execProcessKeeper(keep),
  })
  return (placeStart) =>
    start(placeStart).pipe(
      Effect.map((process) => placeProcessOf(process, keep)),
      Effect.mapError(placeErrorFromVisor),
    )
}

export const makeExecKeptProcess =
  (input: {
    readonly fence: ExecFenceMetadata
    readonly exchange: ExecPlaceProcessExchange
    readonly attach: ExecReadOnlyAttach<PlaceError>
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
                  reason: OUTER_STOPPED_IT,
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
              Effect.tap((next) => {
                const settled = execProcessSettled(processId, next)
                return settled === undefined
                  ? Effect.void
                  : keptSettled(keep, settled)
              }),
            )
      const process: PlaceProcess = {
        output: output.pipe(Effect.mapError(placeErrorFromVisor)),
        write: (payload) =>
          attached.write(payload).pipe(Effect.mapError(placeErrorFromVisor)),
        closeInput: attached.closeInput.pipe(
          Effect.mapError(placeErrorFromVisor),
        ),
        stop: stop.pipe(Effect.mapError(placeErrorFromVisor)),
        jobsRunning: input.exchange({ ...identity(), action: "inspect" }).pipe(
          Effect.map((answer) => answer.jobs === true),
          Effect.mapError(placeErrorFromVisor),
        ),
      }
      return Option.some(process)
    }).pipe(Effect.mapError(placeErrorFromVisor))
