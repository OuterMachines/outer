import type { PlaceError, PlaceResource } from "@outer/services/place"
import { Duration, Effect, Option } from "effect"
import type {
  ExecProcessRequest,
  ExecProcessResponse,
} from "@outermachines/visor/agent/process"
import type { ExecFenceMetadata } from "@outermachines/visor/agent/protocol"
import { EXEC_PROCESS_PROTOCOL_VERSION } from "@outermachines/visor/agent/protocol"

export type ExecWorkerEnd =
  | {
      readonly kind: "exited"
      readonly exitCode: number | null
      readonly exitSignal?: string | undefined
    }
  | { readonly kind: "unanswered"; readonly cause: string }

export const EXEC_WORKER_OUT_OF_MEMORY = "worker_out_of_memory"

export type ExecWorkerLoss = {
  readonly message: string
  readonly outOfMemory: boolean
}

export type ExecWorkerLossReport = (
  end: ExecWorkerEnd,
) => Effect.Effect<ExecWorkerLoss>

const GUEST_READ_WITHIN = Duration.seconds(5)
const GUEST_READ_MAX_BYTES = 16_384
const MEBIBYTE_KIBIBYTES = 1_024

const GUEST_MEMORY_COMMAND = [
  "grep -E '^(MemTotal|MemAvailable):' /proc/meminfo",
  "grep -E '^oom_kill ' /proc/vmstat",
  "sed -n 's/^full avg10=\\([0-9.]*\\).*/pressure \\1/p' /proc/pressure/memory 2>/dev/null",
  "dmesg 2>/dev/null | grep -oE 'Killed process [0-9]+ \\([^)]*\\)' | tail -n 1",
].join("; ")

type GuestMemory = {
  readonly totalKib: number | undefined
  readonly availableKib: number | undefined
  readonly oomKills: number | undefined
  readonly fullPressure: string | undefined
  readonly lastKilled: string | undefined
}

const numberAfter = (lines: ReadonlyArray<string>, name: string) => {
  const line = lines.find((each) => each.startsWith(name))
  const value = line?.slice(name.length).trim().split(/\s+/u)[0]
  const parsed = value === undefined ? Number.NaN : Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const guestMemoryOf = (text: string): GuestMemory => {
  const lines = text.split("\n").map((line) => line.trim())
  return {
    totalKib: numberAfter(lines, "MemTotal:"),
    availableKib: numberAfter(lines, "MemAvailable:"),
    oomKills: numberAfter(lines, "oom_kill "),
    fullPressure: lines
      .find((line) => line.startsWith("pressure "))
      ?.slice("pressure ".length),
    lastKilled: lines.find((line) => line.startsWith("Killed process ")),
  }
}

const mebibytes = (kibibytes: number) =>
  `${Math.round(kibibytes / MEBIBYTE_KIBIBYTES).toLocaleString("en-US")} MiB`

const memorySentence = (memory: GuestMemory) => {
  const parts: Array<string> = []
  if (memory.availableKib !== undefined && memory.totalKib !== undefined)
    parts.push(
      `the VM had ${mebibytes(memory.availableKib)} of its ${mebibytes(memory.totalKib)} of memory available`,
    )
  if (memory.oomKills !== undefined)
    parts.push(
      memory.oomKills === 0
        ? "its kernel had killed no process for lack of memory"
        : `its kernel had killed ${String(memory.oomKills)} ${memory.oomKills === 1 ? "process" : "processes"} for lack of memory${memory.lastKilled === undefined ? "" : ` (last: ${memory.lastKilled})`}`,
    )
  if (memory.fullPressure !== undefined && Number(memory.fullPressure) > 0)
    parts.push(
      `everything in it waited on memory ${memory.fullPressure}% of the last 10 seconds`,
    )
  return parts.length === 0
    ? "The VM did not say how much memory it had."
    : `Afterwards ${parts.join(", ")}.`
}

const exitSentence = (exitCode: number | null, exitSignal?: string) =>
  exitSignal !== undefined
    ? `The worker was killed by ${exitSignal}.`
    : exitCode === null || exitCode < 0
      ? "The worker was killed by a signal."
      : `The worker exited with code ${String(exitCode)}.`

const readGuest = (
  startReadOnlyProcess: NonNullable<PlaceResource["startReadOnlyProcess"]>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const process = yield* startReadOnlyProcess({
        command: GUEST_MEMORY_COMMAND,
        cwd: "/",
        environment: {},
      })
      const decoder = new TextDecoder()
      let text = ""
      while (text.length < GUEST_READ_MAX_BYTES) {
        const output = yield* process.output
        if (output.kind === "exit") break
        if (output.kind === "stdout")
          text += decoder.decode(output.payload, { stream: true })
      }
      return text
    }),
  ).pipe(
    Effect.timeoutOption(GUEST_READ_WITHIN),
    Effect.map(
      Option.match({
        onNone: () => ({
          memory: undefined,
          sentence: `The VM did not answer a read of its memory within ${String(Duration.toSeconds(GUEST_READ_WITHIN))} seconds.`,
        }),
        onSome: (text) => {
          const memory = guestMemoryOf(text)
          return { memory, sentence: memorySentence(memory) }
        },
      }),
    ),
    Effect.catch((error: PlaceError) =>
      Effect.succeed({
        memory: undefined,
        sentence: `The VM did not answer a read of its memory: ${error.message}`,
      }),
    ),
  )

const inspectWorker = (input: {
  readonly processId: string
  readonly fence: ExecFenceMetadata
  readonly exchange: (
    request: ExecProcessRequest,
  ) => Effect.Effect<ExecProcessResponse, PlaceError>
}) =>
  input
    .exchange({
      protocol: EXEC_PROCESS_PROTOCOL_VERSION,
      commandId: `${input.processId}:loss`,
      leaseId: input.fence.leaseId,
      epoch: input.fence.epoch,
      processId: input.processId,
      action: "inspect",
    })
    .pipe(
      Effect.timeoutOption(GUEST_READ_WITHIN),
      Effect.map(
        Option.match({
          onNone: () => undefined,
          onSome: (response) =>
            response.state === "exited"
              ? exitSentence(response.exitCode, response.exitSignal)
              : "The worker was still running in the VM.",
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    )

export const makeExecWorkerLossReport =
  (input: {
    readonly processId: string
    readonly fence: ExecFenceMetadata
    readonly exchange: (
      request: ExecProcessRequest,
    ) => Effect.Effect<ExecProcessResponse, PlaceError>
    readonly startReadOnlyProcess: NonNullable<
      PlaceResource["startReadOnlyProcess"]
    >
  }): ExecWorkerLossReport =>
  (end) =>
    Effect.gen(function* () {
      const worker =
        end.kind === "exited"
          ? exitSentence(end.exitCode, end.exitSignal)
          : `The host stopped hearing from the worker: ${end.cause.replace(/\.$/u, "")}. ${(yield* inspectWorker(input)) ?? "The VM did not answer when asked whether the worker was still running."}`
      const guest = yield* readGuest(input.startReadOnlyProcess)
      const killed =
        end.kind === "exited" &&
        (end.exitSignal === "SIGKILL" ||
          (end.exitSignal === undefined &&
            (end.exitCode === null || end.exitCode < 0)))
      return {
        message: `${worker} ${guest.sentence}`,
        outOfMemory: killed && (guest.memory?.oomKills ?? 0) > 0,
      }
    })
