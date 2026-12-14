import type {
  ProgramReplayCall,
  ProgramEffectHistory,
  ProgramReplayHost,
  ProgramReplayOutcome,
  ProgramReplaySnapshot,
} from "@outer/services/execution-surface"
import { ProgramReplayCapture } from "@outer/services/execution-surface"
import type { ToolExecutionCatalogEntry } from "@outer/services/execution-surface/runtime"
import { isProgramResourceRead } from "@outer/services/sandbox/runner"
import * as Hex from "effect/encoding/Hex"
import { Option, Schema } from "effect"

export type ProgramReadingKind = "clock" | "seed"

export type ProgramReplayValue = Option.Option<Schema.Json | undefined>

export type ProgramReplayStep =
  | { readonly kind: "replayed"; readonly outcome: ProgramReplayOutcome }
  | { readonly kind: "run" }

export type ProgramReplay = {
  readonly recording: boolean
  readonly historical: boolean
  readonly previous: (index: number) => ProgramReplayCall | undefined
  readonly snapshot: ProgramReplaySnapshot | undefined
  readonly reading: (kind: ProgramReadingKind) => number
  readonly begin: (call: {
    readonly index: number
    readonly path: string
    readonly physicalPath?: string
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

const reviewRequired =
  "interrupted: A prior effect has no confirmed outcome. Check the original Task or receipt before trying it again."

function canReconcile(path: string, args: ProgramReplayValue) {
  if (
    path === "run" ||
    path === "read" ||
    path === "__outerImage" ||
    path === "__outerLookup" ||
    path === "__outerNextTask" ||
    path === "__outerResources" ||
    path === "__outerPreview" ||
    path === "tools.tasks.read" ||
    path === "tools.tool.tool.read_task"
  )
    return true
  if (Option.isNone(args)) return false
  if (
    path === "__outerJob" &&
    (isProgramResourceRead(args.value) ||
      Schema.is(
        Schema.Struct({ kind: Schema.Literals(["select_workspace", "list"]) }),
      )(args.value))
  )
    return true
  if (path === "tools.tool.tool.create_task" || path === "tools.tasks.create")
    return Schema.is(Schema.Struct({ key: Schema.NonEmptyString }))(args.value)
  return (
    path === "__outerJob" &&
    Schema.is(
      Schema.Struct({
        kind: Schema.Literals(["lookup", "wait", "merge", "cancel"]),
        receiptId: Schema.NonEmptyString,
      }),
    )(args.value)
  )
}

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
  historical: false,
  previous: () => undefined,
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
    historical: input.snapshot !== undefined || recorded.size > 0,
    previous: (index) => recorded.get(index),
    snapshot: input.snapshot,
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
        if (earlier.outcome !== undefined)
          return { kind: "replayed", outcome: earlier.outcome }
        if (canReconcile(call.physicalPath ?? call.path, call.input))
          return { kind: "run" }
        divergence = reviewRequired
        throw new Error(divergence)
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
    finish: async (index, outcome) => {
      if (divergence !== undefined) throw new Error(divergence)
      if (outcome !== undefined) {
        const confirmed = await input.host
          .invoke({
            operation: "settle",
            controllerToolCallId: input.controllerToolCallId,
            index,
            outcome,
          })
          .catch(() => undefined)
        if (confirmed?.operation === "settle") return
      }
      divergence = reviewRequired
      throw new Error(divergence)
    },
    checkpoint: async (snapshot) => {
      if (divergence !== undefined) throw new Error(divergence)
      const saved = await input.host
        .invoke({
          operation: "checkpoint",
          controllerToolCallId: input.controllerToolCallId,
          snapshot,
        })
        .catch(() => undefined)
      if (saved?.operation !== "checkpoint") {
        divergence = PROGRAM_REPLAY_NOT_RECORDED
        throw new Error(divergence)
      }
    },
    markRestoredFromSnapshot: (inFlightIndices) => {
      const inFlight = new Set(inFlightIndices)
      for (const index of recorded.keys()) {
        if (!inFlight.has(index)) {
          if (recorded.get(index)?.outcome === undefined) {
            divergence = reviewRequired
            throw new Error(divergence)
          }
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
  if (opened?.operation !== "open")
    throw new Error(
      "interrupted: The original program record is unavailable. Review prior effects before continuing.",
    )
  if (!opened.recording) return { replay: notRecordingProgramReplay }
  const replay = recordingReplay({
    host: input.host,
    controllerToolCallId: input.controllerToolCallId,
    calls: opened.calls,
    snapshot: opened.snapshot,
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

const CapturedSource = Schema.Struct({
  entry: ProgramReplayCapture.fields.entry,
  files: Schema.Record(Schema.String, Schema.Struct({ source: Schema.String })),
  compiler: ProgramReplayCapture.fields.compiler,
  sdk: ProgramReplayCapture.fields.host,
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
})

const changedTool =
  "interrupted: The original tool identity has changed or is unavailable. Review prior effects before retrying."
function callableIdentity(entry: ToolExecutionCatalogEntry) {
  const d = entry.descriptor
  return (
    d.callableAddress ??
    "legacy:" +
      JSON.stringify([
        d.source,
        d.pluginId,
        d.serviceId,
        d.toolPackageId,
        entry.path,
      ])
  )
}

export class ProgramBindings {
  private readonly addresses = new Map<string, string>()
  private readonly source: typeof CapturedSource.Type | undefined
  private readonly previous: ProgramReplayCapture | undefined

  constructor(
    capture: unknown,
    previous: ProgramReplayCapture | undefined,
    resolve: (path: string) => ToolExecutionCatalogEntry | undefined,
  ) {
    this.source = Option.getOrUndefined(
      Schema.decodeUnknownOption(CapturedSource)(capture),
    )
    this.previous = previous
    if (previous) {
      for (const alias of previous.aliases) {
        if (this.addresses.has(alias.path)) throw new Error(changedTool)
        this.addresses.set(alias.path, alias.address)
      }
    } else {
      for (const path of this.source?.paths ?? [])
        this.check(path, resolve(path))
    }
  }

  check(path: string, entry: ToolExecutionCatalogEntry | undefined) {
    const recorded = this.addresses.get(path)
    const address = entry ? callableIdentity(entry) : undefined
    if (recorded !== undefined && recorded !== address)
      throw new Error(changedTool)
    if (address !== undefined && recorded === undefined)
      this.addresses.set(path, address)
  }

  freeze(
    input: Schema.Json | undefined,
    effects: ProgramEffectHistory,
    executionId: string,
    scope?: string,
  ): ProgramReplayCapture {
    const source = this.source
    if (!source) throw new Error(PROGRAM_REPLAY_NOT_RECORDED)
    const frozen: ProgramReplayCapture = {
      version: "outer.program-restore.v1",
      executionId,
      host: source.sdk,
      ...(scope === undefined ? {} : { scope }),
      entry: source.entry,
      files: Object.fromEntries(
        Object.entries(source.files).map(([path, item]) => [path, item.source]),
      ),
      compiler: source.compiler,
      aliases: Array.from(this.addresses, ([path, address]) => ({
        path,
        address,
      })),
      effects,
    }
    const original = this.previous ? this.previous.input : input
    const result =
      original === undefined ? frozen : { ...frozen, input: original }
    if (!Schema.is(ProgramReplayCapture)(result))
      throw new Error(PROGRAM_REPLAY_NOT_RECORDED)
    return result
  }
}
