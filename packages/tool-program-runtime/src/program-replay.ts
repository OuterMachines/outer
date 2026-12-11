import type {
  ProgramReplayCall,
  ProgramReplayHost,
  ProgramReplayOutcome,
  ProgramReplaySnapshot,
} from "@outer/services/execution-surface"
import * as Hex from "effect/encoding/Hex"
import { Option, Schema } from "effect"

export type ProgramReadingKind = "clock" | "seed"

export type ProgramReplayValue = Option.Option<Schema.Json | undefined>

export type ProgramReplayStep =
  | { readonly kind: "replayed"; readonly outcome: ProgramReplayOutcome }
  | { readonly kind: "run" }

export type ProgramReplay = {
  readonly recording: boolean
  readonly snapshot: ProgramReplaySnapshot | undefined
  readonly fallbackValues?: Readonly<Record<string, Schema.Json>>
  readonly reading: (kind: ProgramReadingKind) => number
  readonly begin: (call: {
    readonly index: number
    readonly path: string
    readonly input: ProgramReplayValue
  }) => Promise<ProgramReplayStep>
  readonly finish: (
    index: number,
    outcome: ProgramReplayOutcome | undefined,
  ) => Promise<void>
  readonly checkpoint: (snapshot: ProgramReplaySnapshot) => Promise<void>
  readonly markRestoredFromSnapshot: (
    inFlightIndices: ReadonlyArray<number>,
  ) => void
  readonly diverged: () => string | undefined
  readonly unasked: () => string | undefined
}

export const PROGRAM_REPLAY_DIVERGED =
  "interrupted: this script ran again from its start after Outer stopped while it ran, and this time it took a different path, so what it had already done is not known and it was not continued."

export const PROGRAM_REPLAY_NOT_RECORDED =
  "Outer could not record this call before it runs, so it does not run."

async function inputDigest(input: ProgramReplayValue) {
  const known = Option.getOrUndefined(input)
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      Option.isNone(input)
        ? "unreadable"
        : JSON.stringify(known === undefined ? null : known),
    ),
  )
  return `sha256:${Hex.encode(new Uint8Array(digest))}`
}

function freshReading(kind: ProgramReadingKind) {
  return kind === "clock"
    ? Date.now()
    : crypto.getRandomValues(new Uint32Array(1))[0]!
}

export const notRecordingProgramReplay: ProgramReplay = {
  recording: false,
  snapshot: undefined,
  reading: freshReading,
  begin: () => Promise.resolve({ kind: "run" }),
  finish: () => Promise.resolve(),
  checkpoint: () => Promise.resolve(),
  markRestoredFromSnapshot: () => {},
  diverged: () => undefined,
  unasked: () => undefined,
}

function recordingReplay(input: {
  readonly host: ProgramReplayHost
  readonly controllerToolCallId: string
  readonly calls: ReadonlyArray<ProgramReplayCall>
  readonly snapshot: ProgramReplaySnapshot | undefined
  readonly fallbackValues?: Readonly<Record<string, Schema.Json>>
}): ProgramReplay {
  const recorded = new Map(input.calls.map((call) => [call.index, call]))
  const asked = new Set<number>()
  const recordedReadings = [...input.calls]
    .sort((left, right) => left.index - right.index)
    .flatMap((call) => call.readings)
  const MAX_PENDING_READINGS = 4_096
  let pending: Array<number> = []
  let divergence: string | undefined

  const diverge = () => {
    divergence ??= PROGRAM_REPLAY_DIVERGED
    return new Error(divergence)
  }

  return {
    recording: true,
    snapshot: input.snapshot,
    ...(input.fallbackValues !== undefined
      ? { fallbackValues: input.fallbackValues }
      : {}),
    reading: (kind) => {
      const replayed = recordedReadings.shift()
      if (replayed !== undefined) return replayed
      const fresh = freshReading(kind)
      if (pending.length < MAX_PENDING_READINGS) {
        pending.push(fresh)
      }
      return fresh
    },
    begin: async (call) => {
      if (divergence !== undefined) throw new Error(divergence)
      const digest = await inputDigest(call.input)
      const earlier = recorded.get(call.index)
      if (earlier !== undefined) {
        asked.add(call.index)
        if (earlier.path !== call.path || earlier.inputDigest !== digest)
          throw diverge()
        return earlier.outcome === undefined
          ? { kind: "run" }
          : { kind: "replayed", outcome: earlier.outcome }
      }
      const readings = pending
      pending = []
      const intended = await input.host
        .invoke({
          operation: "intend",
          controllerToolCallId: input.controllerToolCallId,
          call: {
            index: call.index,
            path: call.path,
            inputDigest: digest,
            readings,
          },
        })
        .catch(() => undefined)
      if (intended?.operation !== "intend")
        throw new Error(PROGRAM_REPLAY_NOT_RECORDED)
      return { kind: "run" }
    },
    finish: (index, outcome) =>
      outcome === undefined
        ? Promise.resolve()
        : input.host
            .invoke({
              operation: "settle",
              controllerToolCallId: input.controllerToolCallId,
              index,
              outcome,
            })
            .then(
              () => undefined,
              () => undefined,
            ),
    checkpoint: (snapshot) =>
      input.host
        .invoke({
          operation: "checkpoint",
          controllerToolCallId: input.controllerToolCallId,
          snapshot,
        })
        .then(
          () => undefined,
          () => undefined,
        ),
    markRestoredFromSnapshot: (inFlightIndices) => {
      const inFlight = new Set(inFlightIndices)
      for (const index of recorded.keys()) {
        if (!inFlight.has(index)) {
          asked.add(index)
        }
      }
      recordedReadings.length = 0
    },
    diverged: () => divergence,
    unasked: () => {
      if (divergence !== undefined) return divergence
      for (const index of recorded.keys())
        if (!asked.has(index)) return (divergence = PROGRAM_REPLAY_DIVERGED)
      return undefined
    },
  }
}

export type OpenedProgramReplay = {
  readonly replay: ProgramReplay
  readonly values?: Readonly<Record<string, Schema.Json>>
  readonly snapshot?: ProgramReplaySnapshot
}

export async function openProgramReplay(input: {
  readonly host: ProgramReplayHost | undefined
  readonly controllerToolCallId: string
}): Promise<OpenedProgramReplay> {
  if (input.host === undefined) return { replay: notRecordingProgramReplay }
  const opened = await input.host
    .invoke({
      operation: "open",
      controllerToolCallId: input.controllerToolCallId,
    })
    .catch(() => undefined)
  if (opened?.operation !== "open" || !opened.recording)
    return { replay: notRecordingProgramReplay }
  const replay = recordingReplay({
    host: input.host,
    controllerToolCallId: input.controllerToolCallId,
    calls: opened.calls,
    snapshot: opened.snapshot,
    ...(opened.values !== undefined ? { fallbackValues: opened.values } : {}),
  })
  if (opened.values !== undefined && opened.snapshot !== undefined) {
    return { replay, values: opened.values, snapshot: opened.snapshot }
  }
  if (opened.values !== undefined) {
    return { replay, values: opened.values }
  }
  if (opened.snapshot !== undefined) {
    return { replay, snapshot: opened.snapshot }
  }
  return { replay }
}

export function replayedOutcome(outcome: ProgramReplayOutcome) {
  if (outcome.kind === "threw") throw new Error(outcome.message)
  return outcome.value
}

export const replayValue = Schema.decodeUnknownOption(
  Schema.UndefinedOr(Schema.Json),
)

export function valueOutcome(
  value: ProgramReplayValue,
): ProgramReplayOutcome | undefined {
  if (Option.isNone(value)) return undefined
  return value.value === undefined
    ? { kind: "value" }
    : { kind: "value", value: value.value }
}
