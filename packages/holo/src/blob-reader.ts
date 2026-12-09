import {
  type BatchProcess,
  CommandRunner,
  type CommandRunnerApi,
} from "#holo/command"
import { custodyScope } from "#holo/git"
import { Data, Effect } from "effect"

export class ReaderFailed extends Data.TaggedError("ReaderFailed")<{
  readonly message: string
}> {}

export type ReadObject =
  | { readonly kind: "missing" }
  | {
      readonly kind: "object"
      readonly object: string
      readonly type: string
      readonly bytes: Uint8Array
    }

type Batch = {
  readonly runner: CommandRunnerApi
  readonly child: BatchProcess
  readonly reader: ReadableStreamDefaultReader<Uint8Array>
  buffered: Uint8Array
  chain: Promise<unknown>
}

const NEWLINE = 10

const joined = (left: Uint8Array, right: Uint8Array) => {
  const both = new Uint8Array(left.length + right.length)
  both.set(left, 0)
  both.set(right, left.length)
  return both
}

const more = async (batch: Batch) => {
  const read = await batch.reader.read()
  if (read.done) throw new Error("git cat-file ended")
  batch.buffered = joined(batch.buffered, read.value)
}

const line = async (batch: Batch) => {
  for (;;) {
    const at = batch.buffered.indexOf(NEWLINE)
    if (at >= 0) {
      const text = new TextDecoder().decode(batch.buffered.subarray(0, at))
      batch.buffered = batch.buffered.subarray(at + 1)
      return text
    }
    await more(batch)
  }
}

const exactly = async (batch: Batch, size: number) => {
  while (batch.buffered.length < size + 1) await more(batch)
  const bytes = batch.buffered.slice(0, size)
  batch.buffered = batch.buffered.subarray(size + 1)
  return bytes
}

const ask = async (batch: Batch, rev: string): Promise<ReadObject> => {
  batch.child.stdin.write(`${rev}\n`)
  const header = await line(batch)
  if (header.endsWith(" missing") || header.endsWith(" ambiguous"))
    return { kind: "missing" }
  const [object = "", type = "", size = "0"] = header.split(" ")
  const bytes = await exactly(batch, Number(size))
  return { kind: "object", object, type, bytes }
}

export type BlobReader = {
  readonly read: (rev: string) => Effect.Effect<ReadObject, ReaderFailed>
  readonly close: () => void
}

const parsed = (rev: string, output: Uint8Array): ReadObject => {
  const at = output.indexOf(NEWLINE)
  const header = new TextDecoder().decode(
    at < 0 ? output : output.subarray(0, at),
  )
  if (at < 0 || header.endsWith(" missing") || header.endsWith(" ambiguous"))
    return { kind: "missing" }
  const [object = "", type = "", size = "0"] = header.split(" ")
  const bytes = output.slice(at + 1, at + 1 + Number(size))
  if (bytes.length !== Number(size))
    throw new Error(`git cat-file answered ${rev} short`)
  return { kind: "object", object, type, bytes }
}

export const openBlobReader = (gitDir: string): BlobReader => {
  let batch: Batch | null = null
  const cmd = [
    "git",
    "-c",
    "core.hooksPath=/dev/null",
    "--git-dir",
    gitDir,
    "cat-file",
    "--batch",
  ]
  const start = (
    runner: CommandRunnerApi,
    open: NonNullable<CommandRunnerApi["batch"]>,
  ) => {
    batch?.child.kill()
    const child = open({ cmd, ...custodyScope() })
    const started: Batch = {
      runner,
      child,
      reader: child.stdout.getReader(),
      buffered: new Uint8Array(0),
      chain: Promise.resolve(),
    }
    batch = started
    return started
  }
  const failed = (rev: string) => (cause: unknown) =>
    new ReaderFailed({
      message: `Reading ${rev} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
    })
  const readAsked = (rev: string) =>
    Effect.gen(function* () {
      const runner = yield* CommandRunner
      const open = runner.batch
      if (open === undefined)
        return yield* runner
          .run({ cmd, ...custodyScope(), stdin: `${rev}\n` })
          .pipe(
            Effect.mapError(failed(rev)),
            Effect.flatMap((output) =>
              output.exitCode === 0
                ? Effect.try({
                    try: () => parsed(rev, output.stdout),
                    catch: failed(rev),
                  })
                : Effect.fail(failed(rev)(output.stderr.trim())),
            ),
          )
      return yield* Effect.tryPromise({
        try: () => {
          const current =
            batch !== null && batch.runner === runner
              ? batch
              : start(runner, open)
          const next = current.chain.then(() => ask(current, rev))
          current.chain = next.catch(() => undefined)
          return next
        },
        catch: (cause) => {
          batch?.child.kill()
          batch = null
          return failed(rev)(cause)
        },
      })
    })
  const read = (rev: string) =>
    rev.includes("\n")
      ? Effect.succeed<ReadObject>({ kind: "missing" })
      : readAsked(rev)
  return {
    read,
    close: () => {
      batch?.child.kill()
      batch = null
    },
  }
}
