import {
  PLACE_OUTPUT_WAIT_MAX_MS,
  PLACE_WRITE_BLOCK_BYTES,
  type PlaceCallResult,
  type PlaceExit,
  type PlaceOperation,
  type PlaceOutputOffsets,
} from "@outer/gate/contracts/place-call"
import { Clock, type Context, Effect, Option, Result } from "effect"
import * as Base64 from "effect/encoding/Base64"
import type {
  PlaceAdopted,
  PlaceCopyServices,
  PlaceJudge,
  TaskPlacesApi,
} from "#outer/execution-host/task-places"
import type { TaskView } from "@outer/gate/contracts/task"
import { TASK_TEMPORARY_TARGET_ENVIRONMENT } from "#outer/execution-host/short-temporary"
import type { ProgramTaskInput } from "#outer/task/core/program-source"

const COMMAND_CALL_ID = "command"
const OUTPUT_FLUSH_BYTES = 262_144
const OUTPUT_FLUSH_EVERY_MS = 1_000
const OUTPUT_WRITE_AGAIN_MS = 15_000
const TAIL_KEPT_BYTES = 65_536
const TAIL_LINES = 30
const TAIL_CHARACTERS = 4_000

type CommandFile = {
  readonly name: string
  readonly content: Uint8Array
}

type CommandRun = {
  readonly places: TaskPlacesApi
  readonly services: Context.Context<PlaceCopyServices>
  readonly taskId: string
  readonly attemptId: string
  readonly placeId: string
  readonly command: (results: string | undefined) => string
  readonly judged: string
  readonly judge: PlaceJudge
  readonly outputName: string
  readonly adopt: Effect.Effect<Option.Option<PlaceAdopted>> | undefined
  readonly files:
    | {
        readonly name: string
        readonly read: Effect.Effect<ReadonlyArray<CommandFile>, Error>
      }
    | undefined
}

export type CommandOfTask = {
  readonly task: TaskView
  readonly attemptId: string
  readonly attemptOrdinal: number
  readonly source: string
  readonly taskInput: ProgramTaskInput | undefined
}

export function commandOutputName(
  task: Pick<TaskView, "taskId" | "shortId">,
  attemptOrdinal: number,
) {
  const name =
    task.shortId ?? task.taskId.slice(-12).replace(/[^A-Za-z0-9-]/gu, "")
  return attemptOrdinal <= 1
    ? `outer-command-${name}.log`
    : `outer-command-${name}-${String(attemptOrdinal)}.log`
}

export function commandFilesName(attemptId: string) {
  return `outer-task-results-${attemptId.slice(-12).replace(/[^A-Za-z0-9-]/gu, "")}`
}

export type CommandEnded =
  | {
      readonly kind: "ended"
      readonly exit: PlaceExit
      readonly durationMs: number
      readonly tail: string
      readonly output: CommandOutputFile | null
    }
  | {
      readonly kind: "refused"
      readonly message: string
      readonly durationMs: number
    }
  | {
      readonly kind: "lost"
      readonly message: string
      readonly durationMs: number
      readonly tail: string
      readonly output: CommandOutputFile | null
    }

export type CommandOutputFile = {
  readonly path: string
  readonly bytes: number
}

const quietJudge: PlaceJudge = {
  local: undefined,
  intend: () => Effect.succeed({ disposition: "recorded" }),
  authorize: () => Effect.succeed({ allowed: true }),
  finish: () => Effect.void,
}

function concatBytes(chunks: ReadonlyArray<Uint8Array>) {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0)
  const joined = new Uint8Array(total)
  let at = 0
  for (const chunk of chunks) {
    joined.set(chunk, at)
    at += chunk.byteLength
  }
  return joined
}

const FOLDER_TRAILER = /\n?\u001e[^\u001e\n]*\u001e\s*$/u

function commandTail(bytes: Uint8Array) {
  const text = new TextDecoder()
    .decode(bytes)
    .replace(FOLDER_TRAILER, "")
    .trimEnd()
  const lines = text.split("\n")
  const kept = lines.slice(-TAIL_LINES).join("\n")
  return kept.length > TAIL_CHARACTERS
    ? kept.slice(kept.length - TAIL_CHARACTERS)
    : kept
}

export function runCommand(input: CommandRun) {
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis
    const call = (
      operation: PlaceOperation,
      toolCallId: string,
      judge: PlaceJudge = quietJudge,
    ) =>
      input.places.call({
        taskId: input.taskId,
        toolCallId,
        placeId: input.placeId,
        operation,
        judge,
        attemptId: input.attemptId,
        services: input.services,
      })
    const sessionFolder = Effect.gen(function* () {
      const opened = yield* call(
        { kind: "session" },
        `${COMMAND_CALL_ID}:session`,
      )
      if (!opened.ok || opened.answer.kind !== "session")
        return Option.none<{
          readonly folder: string
          readonly temporary: string
        }>()
      return Option.some({
        folder: opened.answer.folder,
        temporary:
          opened.answer.environment[TASK_TEMPORARY_TARGET_ENVIRONMENT] ??
          opened.answer.environment["TMPDIR"] ??
          `${opened.answer.folder}/temporary`,
      })
    })
    const writeIn = (path: string, content: Uint8Array, offset: number) =>
      Effect.gen(function* () {
        const starts =
          content.byteLength === 0
            ? offset === 0
              ? [0]
              : []
            : Array.from(
                {
                  length: Math.ceil(
                    content.byteLength / PLACE_WRITE_BLOCK_BYTES,
                  ),
                },
                (_, index) => index * PLACE_WRITE_BLOCK_BYTES,
              )
        for (const start of starts) {
          const block = content.subarray(start, start + PLACE_WRITE_BLOCK_BYTES)
          const written: PlaceCallResult = yield* call(
            {
              kind: "file.write",
              path,
              content: Base64.encode(block),
              ...(offset + start === 0 ? {} : { offset: offset + start }),
            },
            `${COMMAND_CALL_ID}:output`,
          )
          if (!written.ok) {
            yield* Effect.logWarning(
              "A command's output could not be written to its output file.",
              { taskId: input.taskId, path, message: written.message },
            )
            return false
          }
        }
        return true
      })
    const files = input.files
    let session = Option.none<{
      readonly folder: string
      readonly temporary: string
    }>()
    let results: string | undefined
    if (files !== undefined) {
      session = yield* sessionFolder
      if (Option.isNone(session))
        return {
          kind: "refused" as const,
          message:
            "The place did not say where this Task's temporary folder is, so the results this command reads could not be put there.",
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        }
      const read = yield* files.read.pipe(Effect.result)
      if (Result.isFailure(read))
        return {
          kind: "refused" as const,
          message: read.failure.message,
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        }
      results = `${session.value.temporary}/${files.name}`
      const madeDir = yield* call(
        { kind: "file.mkdir", path: results },
        `${COMMAND_CALL_ID}:files`,
      )
      if (!madeDir.ok || madeDir.answer.kind !== "file.mkdir")
        return {
          kind: "refused" as const,
          message: madeDir.ok
            ? "The place could not create the temporary folder for the command's input files."
            : madeDir.message,
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        }
      for (const file of read.success) {
        const written = yield* writeIn(
          `${results}/${file.name}`,
          file.content,
          0,
        )
        if (!written)
          return {
            kind: "refused" as const,
            message: `The place could not write the command's input file "${file.name}".`,
            durationMs: (yield* Clock.currentTimeMillis) - startedAt,
          }
      }
    }
    let adopted = Option.none<PlaceAdopted>()
    if (input.adopt !== undefined) {
      if (Option.isNone(session)) session = yield* sessionFolder
      adopted = yield* input.adopt
      if (Option.isNone(adopted))
        return {
          kind: "refused" as const,
          message:
            "The original command is no longer attached to its Place. Check whether it finished. Outer did not start it again.",
          durationMs: (yield* Clock.currentTimeMillis) - startedAt,
        }
    }
    const started: PlaceCallResult = Option.isSome(adopted)
      ? {
          ok: true,
          answer: {
            kind: "process.start",
            processId: adopted.value.processId,
          },
        }
      : yield* call(
          {
            kind: "process.start",
            command: input.command(results),
            stderr: "stdout",
            judge: { permission: "bash", command: input.judged },
          },
          COMMAND_CALL_ID,
          input.judge,
        )
    if (!started.ok || started.answer.kind !== "process.start")
      return {
        kind: "refused" as const,
        message: started.ok
          ? "The place did not start the command."
          : started.message,
        durationMs: (yield* Clock.currentTimeMillis) - startedAt,
      }
    const processId = started.answer.processId
    if (Option.isNone(session)) session = yield* sessionFolder
    const outputPath = Option.match(session, {
      onNone: () => null,
      onSome: (held) => `${held.temporary}/${input.outputName}`,
    })
    const MAX_BUFFERED_OUTPUT_BYTES = 16 * 1024 * 1024
    let blockStart = 0
    let blockChunks: Uint8Array[] = []
    let blockBytes = 0
    let pendingBytes = 0
    let flushedAt = startedAt
    let tail = new Uint8Array(0)
    let fileKept = outputPath !== null
    let writeAgainAt = 0
    const flush = (last: boolean) =>
      Effect.gen(function* () {
        if (outputPath === null || !fileKept) return
        if (pendingBytes === 0 && blockStart + blockBytes > 0) return
        const now = yield* Clock.currentTimeMillis
        if (!last && now < writeAgainAt) return
        const pending = pendingBytes
        pendingBytes = 0
        let block =
          blockChunks.length === 1 ? blockChunks[0]! : concatBytes(blockChunks)
        for (;;) {
          const whole = block.byteLength >= PLACE_WRITE_BLOCK_BYTES
          const content = whole
            ? block.subarray(0, PLACE_WRITE_BLOCK_BYTES)
            : block
          fileKept = yield* writeIn(outputPath, content, blockStart)
          if (!fileKept) {
            pendingBytes += pending
            writeAgainAt = now + OUTPUT_WRITE_AGAIN_MS
            break
          }
          if (!whole) break
          blockStart += PLACE_WRITE_BLOCK_BYTES
          block = block.slice(PLACE_WRITE_BLOCK_BYTES)
        }
        blockChunks = block.byteLength > 0 ? [block] : []
        blockBytes = block.byteLength
        flushedAt = yield* Clock.currentTimeMillis
      })
    const keep = (bytes: Uint8Array) => {
      if (outputPath !== null && fileKept && bytes.byteLength > 0) {
        if (blockBytes + bytes.byteLength > MAX_BUFFERED_OUTPUT_BYTES) {
          fileKept = false
          blockChunks = []
          blockBytes = 0
          pendingBytes = 0
        } else {
          blockChunks.push(bytes)
          blockBytes += bytes.byteLength
          pendingBytes += bytes.byteLength
        }
      }
      const joined = concatBytes([tail, bytes])
      tail =
        joined.byteLength > TAIL_KEPT_BYTES
          ? joined.subarray(joined.byteLength - TAIL_KEPT_BYTES)
          : joined
    }
    const outputFile = () =>
      outputPath !== null && fileKept
        ? { path: outputPath, bytes: blockStart + blockBytes }
        : null
    let from: PlaceOutputOffsets = Option.match(adopted, {
      onNone: () => ({ stdout: 0, stderr: 0 }),
      onSome: (held) => held.from,
    })
    if (Option.isSome(adopted) && adopted.value.earlier.byteLength > 0)
      keep(adopted.value.earlier)
    const read = Effect.gen(function* () {
      for (;;) {
        const answered = yield* call(
          {
            kind: "process.output",
            processId,
            from,
            waitMs: PLACE_OUTPUT_WAIT_MAX_MS,
          },
          `${COMMAND_CALL_ID}:output`,
        )
        if (!answered.ok || answered.answer.kind !== "process.output")
          return {
            kind: "lost" as const,
            message: answered.ok
              ? "The place answered the command's output with something else."
              : answered.message,
          }
        const reached = { ...from }
        for (const piece of answered.answer.output) {
          const bytes = Base64.decode(piece.data)
          if (Result.isFailure(bytes)) continue
          keep(bytes.success)
          reached[piece.stream] = piece.offset + bytes.success.byteLength
        }
        from = reached
        const now = yield* Clock.currentTimeMillis
        if (
          pendingBytes >= OUTPUT_FLUSH_BYTES ||
          (pendingBytes > 0 && now - flushedAt >= OUTPUT_FLUSH_EVERY_MS)
        )
          yield* flush(false)
        if (answered.answer.exit !== null)
          return { kind: "exit" as const, exit: answered.answer.exit }
      }
    }).pipe(
      Effect.onInterrupt(() =>
        call({ kind: "process.stop", processId }, `${COMMAND_CALL_ID}:stop`),
      ),
    )
    const ended = yield* read
    yield* flush(true)
    const durationMs = (yield* Clock.currentTimeMillis) - startedAt
    const shown = commandTail(tail)
    return ended.kind === "exit"
      ? {
          kind: "ended" as const,
          exit: ended.exit,
          durationMs,
          tail: shown,
          output: outputFile(),
        }
      : {
          kind: "lost" as const,
          message: ended.message,
          durationMs,
          tail: shown,
          output: outputFile(),
        }
  })
}

function seconds(durationMs: number) {
  return durationMs < 10_000
    ? `${(durationMs / 1000).toFixed(1)} s`
    : durationMs < 120_000
      ? `${String(Math.round(durationMs / 1000))} s`
      : `${String(Math.floor(durationMs / 60_000))} min ${String(Math.round((durationMs % 60_000) / 1000))} s`
}

function refusalSentence(message: string) {
  const plain = message.startsWith("interrupted: ")
    ? message.slice("interrupted: ".length)
    : message
  return `${plain.charAt(0).toUpperCase()}${plain.slice(1)}`
}

export function commandEndedSummary(ended: CommandEnded) {
  if (ended.kind === "refused") return refusalSentence(ended.message)
  const status =
    ended.kind === "lost"
      ? `lost after ${seconds(ended.durationMs)}: ${ended.message}`
      : ended.exit.exitCode !== null
        ? `exit ${String(ended.exit.exitCode)} after ${seconds(ended.durationMs)}`
        : `ended by ${ended.exit.signal ?? "a signal"} after ${seconds(ended.durationMs)}`
  const output =
    ended.output === null
      ? []
      : [
          `Full output: ${ended.output.path} (${ended.output.bytes.toLocaleString("en-US")} bytes)`,
        ]
  return [
    status,
    ...(ended.tail.length === 0 ? [] : [ended.tail]),
    ...output,
  ].join("\n")
}

export function commandSucceeded(ended: CommandEnded) {
  return ended.kind === "ended" && ended.exit.exitCode === 0
}
