import type {
  LocalPlaceOutputChannel,
  LocalPlaceSpool,
} from "@outer/services/host-process"
import { placeError } from "@outer/services/place"
import { Effect, FileSystem, Option, Path, Schema, Semaphore } from "effect"

const PLACE_OUTPUT_FOLDER = "place-output"
const SPOOL_CAP_BYTES = 268_435_456
const CHANNELS = ["stdout", "stderr"] as const

const GapsSchema = Schema.Array(Schema.Tuple([Schema.Number, Schema.Number]))

const SkippedSchema = Schema.Struct({
  gaps: Schema.Struct({ stdout: GapsSchema, stderr: GapsSchema }),
  overCap: Schema.Struct({ stdout: Schema.Number, stderr: Schema.Number }),
})

type Gap = readonly [at: number, bytes: number]

type Skipped = {
  readonly gaps: Record<LocalPlaceOutputChannel, Array<Gap>>
  readonly overCap: Record<LocalPlaceOutputChannel, number>
}

const decodeSkipped = Schema.decodeUnknownOption(
  Schema.fromJsonString(SkippedSchema),
)

const noneSkipped = (): Skipped => ({
  gaps: { stdout: [], stderr: [] },
  overCap: { stdout: 0, stderr: 0 },
})

const lostOf = (gaps: ReadonlyArray<Gap>) =>
  gaps.reduce((sum, [, bytes]) => sum + bytes, 0)

const spoolFailure = (message: string) => (cause: unknown) =>
  placeError({ code: "transport_failed", message, cause })

export const placeOutputFolder = (
  path: Path.Path,
  runtimeRoot: string,
  instanceId: string,
) => path.join(runtimeRoot, PLACE_OUTPUT_FOLDER, instanceId)

const spoolPaths = (path: Path.Path, folder: string, processRef: string) => ({
  stdout: path.join(folder, `${processRef}.stdout`),
  stderr: path.join(folder, `${processRef}.stderr`),
  skipped: path.join(folder, `${processRef}.skipped.json`),
})

const sizeOf = (fs: FileSystem.FileSystem, file: string) =>
  fs.stat(file).pipe(
    Effect.map((info) => Number(info.size)),
    Effect.orElseSucceed(() => 0),
  )

const readSkipped = (fs: FileSystem.FileSystem, file: string) =>
  fs.readFileString(file).pipe(
    Effect.map((text): Skipped => {
      const decoded = decodeSkipped(text)
      if (Option.isNone(decoded)) return noneSkipped()
      return {
        gaps: {
          stdout: [...decoded.value.gaps.stdout],
          stderr: [...decoded.value.gaps.stderr],
        },
        overCap: { ...decoded.value.overCap },
      }
    }),
    Effect.orElseSucceed(noneSkipped),
  )

export const openPlaceSpool = (input: {
  readonly folder: string
  readonly processRef: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fs.makeDirectory(input.folder, { recursive: true, mode: 0o700 })
    const paths = spoolPaths(path, input.folder, input.processRef)
    const sizes = {
      stdout: yield* sizeOf(fs, paths.stdout),
      stderr: yield* sizeOf(fs, paths.stderr),
    }
    const skipped = yield* readSkipped(fs, paths.skipped)
    const files = {
      stdout: yield* fs.open(paths.stdout, { flag: "a", mode: 0o600 }),
      stderr: yield* fs.open(paths.stderr, { flag: "a", mode: 0o600 }),
    }
    const offsets = (channel: LocalPlaceOutputChannel) =>
      sizes[channel] + lostOf(skipped.gaps[channel]) + skipped.overCap[channel]
    const writeLock = yield* Semaphore.make(1)
    const saveSkipped = Effect.suspend(() => {
      const temporary = `${paths.skipped}.tmp`
      return fs
        .writeFileString(temporary, JSON.stringify(skipped), {
          mode: 0o600,
        })
        .pipe(Effect.andThen(fs.rename(temporary, paths.skipped)))
    })
    const spool: LocalPlaceSpool = {
      offsets: { stdout: offsets("stdout"), stderr: offsets("stderr") },
      append: (channel, payload) =>
        writeLock
          .withPermits(1)(
            Effect.gen(function* () {
              const room = Math.max(0, SPOOL_CAP_BYTES - sizes[channel])
              const kept =
                payload.byteLength <= room ? payload : payload.subarray(0, room)
              if (kept.byteLength > 0) {
                yield* files[channel].writeAll(kept)
                sizes[channel] += kept.byteLength
              }
              if (kept.byteLength < payload.byteLength) {
                skipped.overCap[channel] += payload.byteLength - kept.byteLength
                yield* saveSkipped
              }
            }),
          )
          .pipe(
            Effect.mapError(
              spoolFailure("Outer could not keep a place process's output."),
            ),
          ),
      skipped: (channel, bytes) =>
        writeLock
          .withPermits(1)(
            Effect.gen(function* () {
              const gaps = skipped.gaps[channel]
              const last = gaps.at(-1)
              if (skipped.overCap[channel] > 0)
                skipped.overCap[channel] += bytes
              else if (last !== undefined && last[0] === sizes[channel])
                gaps[gaps.length - 1] = [last[0], last[1] + bytes]
              else gaps.push([sizes[channel], bytes])
              yield* saveSkipped
            }),
          )
          .pipe(
            Effect.mapError(
              spoolFailure(
                "Outer could not note a place process's lost output.",
              ),
            ),
          ),
    }
    return spool
  }).pipe(
    Effect.mapError(
      spoolFailure("Outer could not open a place process's output spool."),
    ),
  )

export type SpooledOutput = {
  readonly text: string
  readonly bytes: number
  readonly leftOut: number
  readonly lost: number
  readonly notKept: number
}

export const readPlaceSpool = (input: {
  readonly folder: string
  readonly processRef: string
  readonly maximumBytes: number
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const paths = spoolPaths(path, input.folder, input.processRef)
    const skipped = yield* readSkipped(fs, paths.skipped)
    const parts: Array<Uint8Array> = []
    for (const channel of CHANNELS) {
      const bytes = yield* fs
        .readFile(paths[channel])
        .pipe(Effect.orElseSucceed(() => new Uint8Array(0)))
      if (bytes.byteLength > 0) parts.push(bytes)
    }
    const total = parts.reduce((sum, part) => sum + part.byteLength, 0)
    const joined = new Uint8Array(total)
    let at = 0
    for (const part of parts) {
      joined.set(part, at)
      at += part.byteLength
    }
    const leftOut = Math.max(0, total - input.maximumBytes)
    const output: SpooledOutput = {
      text: new TextDecoder().decode(joined.subarray(leftOut)),
      bytes: total,
      leftOut,
      lost: lostOf(skipped.gaps.stdout) + lostOf(skipped.gaps.stderr),
      notKept: skipped.overCap.stdout + skipped.overCap.stderr,
    }
    return output
  })

type SpooledStreams = {
  readonly stdout: string
  readonly stderr: string
  readonly whole: boolean
}

export const readPlaceSpoolStreams = (input: {
  readonly folder: string
  readonly processRef: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const paths = spoolPaths(path, input.folder, input.processRef)
    const skipped = yield* readSkipped(fs, paths.skipped)
    const textOf = (channel: LocalPlaceOutputChannel) =>
      fs
        .readFile(paths[channel])
        .pipe(Effect.map((bytes) => new TextDecoder().decode(bytes)))
    const streams: SpooledStreams = {
      stdout: yield* textOf("stdout"),
      stderr: yield* textOf("stderr"),
      whole: CHANNELS.every(
        (channel) =>
          lostOf(skipped.gaps[channel]) === 0 && skipped.overCap[channel] === 0,
      ),
    }
    return streams
  })

type SpooledPiece = {
  readonly stream: "stdout" | "stderr"
  readonly offset: number
  readonly bytes: Uint8Array
}

type SpooledSegment = {
  readonly file: number
  readonly stream: number
  readonly bytes: number
}

const segmentsOf = (size: number, gaps: ReadonlyArray<Gap>) => {
  const segments: Array<SpooledSegment> = []
  let file = 0
  let stream = 0
  for (const [at, lost] of gaps) {
    const bytes = Math.min(at, size) - file
    if (bytes > 0) segments.push({ file, stream, bytes })
    stream += Math.max(0, bytes) + lost
    file = Math.max(file, Math.min(at, size))
  }
  if (size > file) segments.push({ file, stream, bytes: size - file })
  return segments
}

export const readPlaceSpoolFrom = (input: {
  readonly folder: string
  readonly processRef: string
  readonly from: { readonly stdout: number; readonly stderr: number }
  readonly maximumBytes: number
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const paths = spoolPaths(path, input.folder, input.processRef)
    const skipped = yield* readSkipped(fs, paths.skipped)
    const pieces: Array<SpooledPiece> = []
    const ends = { stdout: 0, stderr: 0 }
    const reached = { ...input.from }
    let room = input.maximumBytes
    for (const channel of CHANNELS) {
      const bytes = yield* fs
        .readFile(paths[channel])
        .pipe(Effect.orElseSucceed(() => new Uint8Array(0)))
      const gaps = skipped.gaps[channel]
      ends[channel] = bytes.byteLength + lostOf(gaps) + skipped.overCap[channel]
      let whole = true
      for (const segment of segmentsOf(bytes.byteLength, gaps)) {
        const from = Math.max(input.from[channel], segment.stream)
        const offset = from - segment.stream
        if (offset >= segment.bytes) continue
        if (room === 0) {
          whole = false
          break
        }
        const taken = Math.min(segment.bytes - offset, room)
        pieces.push({
          stream: channel,
          offset: from,
          bytes: bytes.subarray(
            segment.file + offset,
            segment.file + offset + taken,
          ),
        })
        room -= taken
        reached[channel] = from + taken
        if (taken < segment.bytes - offset) {
          whole = false
          break
        }
      }
      if (whole) reached[channel] = Math.max(reached[channel], ends[channel])
    }
    return { pieces, ends, reached }
  })
