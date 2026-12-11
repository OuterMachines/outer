import {
  isInstalledCommand,
  makeProjectedCommand,
  spawnProjectedCommand,
} from "@outer/process-environment/process"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { hostname } from "node:os"
import { Data, Effect, FileSystem, Fiber, Option, Path, Stream } from "effect"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"

export class TranscriptionAudioUnconvertible extends Data.TaggedError(
  "TranscriptionAudioUnconvertible",
)<{
  readonly message: string
}> {}

const PCM_WAV_24KHZ = "pcm_wav_24khz"
const WAV_RATE = 24_000

type Container = "wav" | "caf" | "mp4" | "ogg" | "flac" | "mp3" | "webm"

const TAKEN_WITHOUT_FORMAT: ReadonlySet<Container> = new Set([
  "wav",
  "mp4",
  "ogg",
  "flac",
  "mp3",
  "webm",
])

const text = (bytes: Uint8Array, from: number, length: number) =>
  String.fromCharCode(...bytes.subarray(from, from + length))

function containerOf(bytes: Uint8Array): Container | null {
  if (text(bytes, 0, 4) === "RIFF" && text(bytes, 8, 4) === "WAVE") return "wav"
  if (text(bytes, 0, 4) === "caff") return "caf"
  if (text(bytes, 4, 4) === "ftyp") return "mp4"
  if (text(bytes, 0, 4) === "OggS") return "ogg"
  if (text(bytes, 0, 4) === "fLaC") return "flac"
  if (
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3
  )
    return "webm"
  if (
    text(bytes, 0, 3) === "ID3" ||
    (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
  )
    return "mp3"
  return null
}

type WavLayout = {
  readonly tag: number
  readonly pcm: boolean
  readonly channels: number
  readonly rate: number
  readonly bits: number
  readonly data: Uint8Array | null
}

const WAVE_FORMAT_PCM = 1
const WAVE_FORMAT_EXTENSIBLE = 0xfffe

function wavLayout(bytes: Uint8Array): WavLayout | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let layout: Omit<WavLayout, "data"> | null = null
  let data: Uint8Array | null = null
  let at = 12
  while (at + 8 <= bytes.byteLength) {
    const id = text(bytes, at, 4)
    const size = view.getUint32(at + 4, true)
    const start = at + 8
    if (id === "fmt " && start + 16 <= bytes.byteLength) {
      const tag = view.getUint16(start, true)
      layout = {
        tag,
        pcm:
          tag === WAVE_FORMAT_PCM ||
          (tag === WAVE_FORMAT_EXTENSIBLE &&
            size >= 40 &&
            start + 26 <= bytes.byteLength &&
            view.getUint16(start + 24, true) === WAVE_FORMAT_PCM),
        channels: view.getUint16(start + 2, true),
        rate: view.getUint32(start + 4, true),
        bits: view.getUint16(start + 14, true),
      }
    }
    if (id === "data")
      data = bytes.subarray(start, Math.min(start + size, bytes.byteLength))
    at = start + size + (size % 2)
  }
  return layout === null ? null : { ...layout, data }
}

function isPlainPcm24kMono(layout: WavLayout | null) {
  return (
    layout !== null &&
    layout.tag === WAVE_FORMAT_PCM &&
    layout.channels === 1 &&
    layout.rate === WAV_RATE &&
    layout.bits === 16 &&
    layout.data !== null
  )
}

function plainPcmWav(data: Uint8Array) {
  const bytes = new Uint8Array(44 + data.byteLength)
  const view = new DataView(bytes.buffer)
  const ascii = (at: number, word: string) =>
    bytes.set(
      Array.from(word, (letter) => letter.charCodeAt(0)),
      at,
    )
  ascii(0, "RIFF")
  view.setUint32(4, 36 + data.byteLength, true)
  ascii(8, "WAVE")
  ascii(12, "fmt ")
  view.setUint32(16, 16, true)
  view.setUint16(20, WAVE_FORMAT_PCM, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, WAV_RATE, true)
  view.setUint32(28, WAV_RATE * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  ascii(36, "data")
  view.setUint32(40, data.byteLength, true)
  bytes.set(data, 44)
  return bytes
}

const computerName = Effect.gen(function* () {
  const computers = yield* Effect.serviceOption(LocalComputerIdentity)
  const named = Option.isSome(computers)
    ? yield* computers.value.named().pipe(Effect.option)
    : Option.none<{ readonly name: string }>()
  return Option.match(named, {
    onNone: () => hostname(),
    onSome: (computer) => computer.name,
  })
})

function converter(input: { readonly from: string; readonly to: string }) {
  return Effect.gen(function* () {
    if (process.platform === "darwin")
      return {
        command: "/usr/bin/afconvert",
        args: [
          "-f",
          "WAVE",
          "-d",
          `LEI16@${WAV_RATE}`,
          "-c",
          "1",
          input.from,
          input.to,
        ],
      }
    const ffmpeg = yield* isInstalledCommand({
      name: "ffmpeg",
      searchPath: `${process.env.PATH ?? ""}:/usr/bin:/usr/local/bin`,
      homeDirectory: process.env.HOME ?? "",
    })
    if (!ffmpeg) return null
    return {
      command: "ffmpeg",
      args: [
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-i",
        input.from,
        "-ac",
        "1",
        "-ar",
        String(WAV_RATE),
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        input.to,
      ],
    }
  })
}

function converted(input: {
  readonly path: string
  readonly service: string
  readonly described: string
}) {
  return Effect.scoped(
    Effect.gen(function* () {
      const paths = yield* Path.Path
      const to = paths.join(paths.dirname(input.path), "converted-24khz.wav")
      const run = yield* converter({ from: input.path, to })
      if (run === null)
        return yield* new TranscriptionAudioUnconvertible({
          message: `${input.service} on ${yield* computerName} cannot take ${input.described} as it is, and turning it into 24 kHz WAV there needs FFmpeg, which is not installed on that computer.`,
        })
      const environmentProjection = yield* makeHostProcessEnvironment({
        purpose: "platform_observation",
        launchDeclaration: {
          PATH: `${process.env.PATH ?? ""}:/usr/bin:/usr/local/bin`,
          HOME: process.env.HOME,
          TMPDIR: process.env.TMPDIR,
        },
      })
      const child = yield* spawnProjectedCommand(
        makeProjectedCommand(run.command, run.args, {
          environmentProjection,
          stdin: "ignore",
          forceKillAfter: "5 seconds",
        }),
      )
      const said = yield* Stream.mkString(Stream.decodeText(child.stderr)).pipe(
        Effect.forkScoped,
      )
      yield* Stream.runDrain(child.stdout)
      const exit = Number(yield* child.exitCode)
      const complaint = (yield* Fiber.join(said)).trim().slice(0, 300)
      if (exit !== 0)
        return yield* new TranscriptionAudioUnconvertible({
          message: `${input.described} could not be turned into 24 kHz WAV for ${input.service}: ${run.command} ended with ${String(exit)}${complaint.length > 0 ? `, saying ${complaint}` : ""}.`,
        })
      const fileSystem = yield* FileSystem.FileSystem
      const MAX_CONVERTED_WAV_BYTES = 64 * 1024 * 1024
      const info = yield* fileSystem.stat(to)
      if (Number(info.size) > MAX_CONVERTED_WAV_BYTES)
        return yield* new TranscriptionAudioUnconvertible({
          message: `${input.described} expanded past the ${String(MAX_CONVERTED_WAV_BYTES)}-byte converted audio limit.`,
        })
      const made = wavLayout(yield* fileSystem.readFile(to))
      if (
        made === null ||
        !made.pcm ||
        made.channels !== 1 ||
        made.rate !== WAV_RATE ||
        made.bits !== 16 ||
        made.data === null
      )
        return yield* new TranscriptionAudioUnconvertible({
          message: `${run.command} turned ${input.described} into something other than 24 kHz mono 16-bit PCM WAV, so ${input.service} was not asked.`,
        })
      if (made.tag !== WAVE_FORMAT_PCM)
        yield* fileSystem.writeFile(to, plainPcmWav(made.data))
      return to
    }),
  ).pipe(
    Effect.timeout("2 minutes"),
    Effect.mapError((cause) =>
      cause instanceof TranscriptionAudioUnconvertible
        ? cause
        : new TranscriptionAudioUnconvertible({
            message: `${input.described} could not be turned into 24 kHz WAV for ${input.service}: ${cause.message}`,
          }),
    ),
  )
}

export function audioForService(input: {
  readonly path: string
  readonly filename: string
  readonly mimeType: string
  readonly service: string
  readonly recordingFormat: string | null
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const bytes = yield* fileSystem.readFile(input.path)
    const container = containerOf(bytes)
    const wantsPcm = input.recordingFormat === PCM_WAV_24KHZ
    const asIs = wantsPcm
      ? container === "wav" && isPlainPcm24kMono(wavLayout(bytes))
      : container !== null && TAKEN_WITHOUT_FORMAT.has(container)
    if (asIs) return input
    const to = yield* converted({
      path: input.path,
      service: input.service,
      described:
        container === null
          ? `${input.filename} (${input.mimeType})`
          : `${input.filename}, ${container.toUpperCase()} audio`,
    })
    const dot = input.filename.lastIndexOf(".")
    return {
      ...input,
      path: to,
      filename: `${dot > 0 ? input.filename.slice(0, dot) : input.filename}.wav`,
      mimeType: "audio/wav",
    }
  })
}
