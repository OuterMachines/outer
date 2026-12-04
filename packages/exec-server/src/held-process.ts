import type { HostExecOutput } from "@outer/services/host-process"
import type { PlaceError } from "@outer/services/place"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outer/place-kernel/exec-server-host-protocol"
import { Clock, Effect } from "effect"
import { requireExecProcessResponse } from "#exec-server/process"
import {
  asExecServerError,
  attachExecServerProcess,
  dialExecServerSocket,
  exchangeExecServer,
  type ExecServerSocketTarget,
} from "#exec-server/socket-client"

export type HeldExecProcess = {
  readonly target: ExecServerSocketTarget
  readonly fence: { readonly leaseId: string; readonly epoch: number }
  readonly processRef: string
}

export type HeldExecExit = Extract<HostExecOutput, { readonly kind: "exit" }>

const identityOf = (held: HeldExecProcess, commandId: string) => ({
  protocol: EXEC_PROCESS_PROTOCOL_VERSION,
  commandId,
  leaseId: held.fence.leaseId,
  epoch: held.fence.epoch,
  processId: held.processRef,
})

export const stopHeldExecProcess = (held: HeldExecProcess) =>
  Effect.gen(function* () {
    const frame = {
      ...identityOf(
        held,
        `${held.processRef}:kept-stop:${String(yield* Clock.currentTimeMillis)}`,
      ),
      action: "stop" as const,
      stdoutOffset: 0,
      stderrOffset: 0,
    }
    const answer = yield* exchangeExecServer(held.target, frame)
    yield* requireExecProcessResponse(frame, answer)
  }).pipe(
    Effect.mapError(
      asExecServerError(
        `The exec server did not stop the kept process ${held.processRef}.`,
      ),
    ),
  )

export const heldExecJobsRunning = (held: HeldExecProcess) =>
  Effect.gen(function* () {
    const frame = {
      ...identityOf(
        held,
        `${held.processRef}:kept-jobs:${String(yield* Clock.currentTimeMillis)}`,
      ),
      action: "inspect" as const,
    }
    const answer = yield* exchangeExecServer(held.target, frame)
    const inspected = yield* requireExecProcessResponse(frame, answer)
    return inspected.jobs === true
  }).pipe(
    Effect.mapError(
      asExecServerError(
        `The exec server could not say whether the jobs of ${held.processRef} still run.`,
      ),
    ),
  )

export const parkHeldExecProcess = (held: HeldExecProcess) =>
  Effect.scoped(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const attached = yield* attachExecServerProcess(
        dialExecServerSocket(held.target),
        {
          ...identityOf(held, `${held.processRef}:parked:${String(now)}`),
          action: "attach",
          stdoutOffset: 0,
          stderrOffset: 0,
          resume: true,
        },
        {
          skipped: () => Effect.void,
          openingFrom: now,
          adoptInput: true,
          parked: true,
        },
      )
      while (true) {
        const next = yield* attached.output
        if (next.kind === "exit") return next
      }
    }),
  )

export const followHeldExecProcess = (
  held: HeldExecProcess & {
    readonly offsets: { readonly stdout: number; readonly stderr: number }
    readonly keep: (
      channel: "stdout" | "stderr",
      payload: Uint8Array,
    ) => Effect.Effect<void, PlaceError>
    readonly skipped: (
      channel: "stdout" | "stderr",
      bytes: number,
    ) => Effect.Effect<void, PlaceError>
  },
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const attached = yield* attachExecServerProcess(
        dialExecServerSocket(held.target),
        {
          ...identityOf(held, `${held.processRef}:kept:${String(now)}`),
          action: "attach",
          stdoutOffset: held.offsets.stdout,
          stderrOffset: held.offsets.stderr,
          resume: true,
        },
        {
          keep: (next) =>
            next.kind === "exit"
              ? Effect.void
              : held.keep(next.kind, next.payload),
          skipped: held.skipped,
          openingFrom: now,
        },
      )
      while (true) {
        const next = yield* attached.output
        if (next.kind === "exit") return next
      }
    }),
  )
