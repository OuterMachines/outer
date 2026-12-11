import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import {
  TOOL_RESULT_IMAGE_MAX_BYTES,
  TOOL_RESULT_IMAGES_MAX,
  TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES,
  toolFileReferencePath,
  TURN_IMAGES_MAX,
  TURN_IMAGES_MAX_TOTAL_BYTES,
} from "@outer/processor"
import type { ExecutorOwnFile } from "@outer/processor/executor"
import { writeTaskCopyFile } from "@outer/services/sandbox/task-copy-entry"
import { storedMcpFileItem } from "@outer/tools/mcp-proxy"
import { Data, Effect, FileSystem, Option, Path, Result, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as BunServices from "@outer/utils/bun-services"

const EXTENSION_OF_MEDIA_TYPE = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/gif", "gif"],
  ["image/webp", "webp"],
  ["audio/mpeg", "mp3"],
  ["audio/wav", "wav"],
  ["audio/ogg", "ogg"],
  ["audio/webm", "weba"],
  ["video/mp4", "mp4"],
  ["video/webm", "webm"],
  ["video/quicktime", "mov"],
  ["application/pdf", "pdf"],
  ["application/json", "json"],
  ["text/plain", "txt"],
  ["text/csv", "csv"],
])
const IMAGE_MEDIA_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
])
const STORED_FILE_NAME =
  /^[0-9a-f]{64}(?:\.(?:prompt|glance))?\.[a-z0-9]{1,8}$/u
const TOOL_FILES_FOLDER = "tool-files"
const TOOL_FILES_KEPT_BYTES = 67_108_864
const TOOL_FILES_KEPT = 256
const PROMPT_IMAGE_MAX_SIDE = 2000
export const GLANCE_IMAGE_MAX_SIDE = 512
const PROMPT_IMAGE_MAX_PATCHES = 2500
const PROMPT_IMAGE_PATCH = 32
const PROMPT_FORMATS = {
  jpeg: { mimeType: "image/jpeg", extension: "jpg" },
  webp: { mimeType: "image/webp", extension: "webp" },
  png: { mimeType: "image/png", extension: "png" },
} as const

type PromptForm = {
  readonly maxSide: number
  readonly suffix: "prompt" | "glance"
}

const FULL_FORM: PromptForm = {
  maxSide: PROMPT_IMAGE_MAX_SIDE,
  suffix: "prompt",
}
const GLANCE_FORM: PromptForm = {
  maxSide: GLANCE_IMAGE_MAX_SIDE,
  suffix: "glance",
}

export type ToolFile = {
  readonly type: "file"
  readonly path: string
  readonly mimeType: string
  readonly bytes: number
}

export type ImageSize = { readonly width: number; readonly height: number }

export type PromptImage = {
  readonly file: ToolFile
  readonly held: string
  readonly source: ImageSize
  readonly shown: ImageSize
}

export type ToolFileStore = {
  readonly save: (input: {
    readonly base64: string
    readonly mimeType: string
  }) => Promise<ToolFile | undefined>
  readonly describe: (path: string) => Promise<ToolFile | undefined>
  readonly prepareImage: (file: ToolFile) => Promise<PromptImage | undefined>
  readonly prepareAttachedImage: (input: {
    readonly path: string
    readonly relativeTo: string
    readonly glance: boolean
  }) => Promise<PromptImage | undefined>
  readonly readImage: (path: string) => Promise<string | undefined>
  readonly unreadable: (path: string) => Promise<string>
}

export function isPromptImageMediaType(mediaType: string) {
  return IMAGE_MEDIA_TYPES.has(mediaType.trim().toLowerCase())
}

function fitsPrompt(size: ImageSize, maxSide: number) {
  return (
    size.width <= maxSide &&
    size.height <= maxSide &&
    Math.ceil(size.width / PROMPT_IMAGE_PATCH) *
      Math.ceil(size.height / PROMPT_IMAGE_PATCH) <=
      PROMPT_IMAGE_MAX_PATCHES
  )
}

export function promptImageSize(
  source: ImageSize,
  maxSide = PROMPT_IMAGE_MAX_SIDE,
): ImageSize {
  const width = Math.max(1, source.width)
  const height = Math.max(1, source.height)
  if (fitsPrompt({ width, height }, maxSide)) return { width, height }
  const sideScale = Math.min(1, maxSide / Math.max(width, height))
  const sided = {
    width: Math.max(1, Math.round(width * sideScale)),
    height: Math.max(1, Math.round(height * sideScale)),
  }
  if (fitsPrompt(sided, maxSide)) return sided
  const areaScale = Math.sqrt(
    (PROMPT_IMAGE_PATCH * PROMPT_IMAGE_PATCH * PROMPT_IMAGE_MAX_PATCHES) /
      sided.width /
      sided.height,
  )
  const patchesWide = (sided.width * areaScale) / PROMPT_IMAGE_PATCH
  const patchesHigh = (sided.height * areaScale) / PROMPT_IMAGE_PATCH
  const scale =
    areaScale *
    Math.min(
      Math.floor(patchesWide) / patchesWide,
      Math.floor(patchesHigh) / patchesHigh,
    )
  return {
    width: Math.max(1, Math.floor(sided.width * scale)),
    height: Math.max(1, Math.floor(sided.height * scale)),
  }
}

class ImageNotPrepared extends Data.TaggedError("ImageNotPrepared")<{
  readonly cause: unknown
}> {}

type PromptFormat = (typeof PROMPT_FORMATS)[keyof typeof PROMPT_FORMATS]

function promptFormats(format: Bun.Image.Format): ReadonlyArray<PromptFormat> {
  return format === "jpeg" || format === "webp"
    ? [PROMPT_FORMATS[format]]
    : [PROMPT_FORMATS.png, PROMPT_FORMATS.jpeg]
}

function promptPlan(bytes: Uint8Array, maxSide = PROMPT_IMAGE_MAX_SIDE) {
  return Effect.tryPromise({
    try: () => new Bun.Image(bytes.slice()).metadata(),
    catch: (cause) => new ImageNotPrepared({ cause }),
  }).pipe(
    Effect.map((metadata) => {
      const source = { width: metadata.width, height: metadata.height }
      const shown = promptImageSize(source, maxSide)
      return shown.width === source.width && shown.height === source.height
        ? undefined
        : { source, shown, formats: promptFormats(metadata.format) }
    }),
  )
}

type PromptPlan = NonNullable<Effect.Success<ReturnType<typeof promptPlan>>>

function encodedAs(bytes: Uint8Array, plan: PromptPlan, format: PromptFormat) {
  const pipeline = new Bun.Image(bytes.slice()).resize(
    plan.shown.width,
    plan.shown.height,
  )
  return Effect.tryPromise({
    try: () =>
      (format.extension === "jpg"
        ? pipeline.jpeg({ quality: 85 })
        : format.extension === "webp"
          ? pipeline.webp({ quality: 85 })
          : pipeline.png()
      ).bytes(),
    catch: (cause) => new ImageNotPrepared({ cause }),
  }).pipe(Effect.map((encoded) => ({ bytes: encoded, format })))
}

function encodedForPrompt(bytes: Uint8Array, plan: PromptPlan) {
  return Effect.forEach(plan.formats, (format) =>
    encodedAs(bytes, plan, format),
  ).pipe(
    Effect.map((encoded) =>
      encoded.reduce((smallest, candidate) =>
        candidate.bytes.byteLength < smallest.bytes.byteLength
          ? candidate
          : smallest,
      ),
    ),
  )
}

export function resizedForPrompt(bytes: Uint8Array) {
  return Effect.gen(function* () {
    const plan = yield* promptPlan(bytes)
    if (plan === undefined) return undefined
    const encoded = yield* encodedForPrompt(bytes, plan)
    return {
      source: plan.source,
      shown: plan.shown,
      bytes: encoded.bytes,
      mimeType: encoded.format.mimeType,
    }
  })
}

function keepNewest(directory: string, saved: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = (yield* fileSystem.readDirectory(directory)).filter((name) =>
      STORED_FILE_NAME.test(name),
    )
    const stored = yield* Effect.forEach(
      names,
      (name) => {
        const file = path.join(directory, name)
        return fileSystem.stat(file).pipe(
          Effect.map((info) => ({
            file,
            bytes: Number(info.size),
            at:
              file === saved
                ? Number.POSITIVE_INFINITY
                : Option.match(info.mtime, {
                    onNone: () => 0,
                    onSome: (at) => at.getTime(),
                  }),
          })),
          Effect.option,
        )
      },
      { concurrency: 16 },
    )
    const newestFirst = stored
      .flatMap((entry) => Option.toArray(entry))
      .sort((left, right) => right.at - left.at)
    const removed: Array<string> = []
    let kept = 0
    for (const [index, entry] of newestFirst.entries()) {
      kept += entry.bytes
      if (
        index > 0 &&
        (index >= TOOL_FILES_KEPT || kept > TOOL_FILES_KEPT_BYTES)
      )
        removed.push(entry.file)
    }
    yield* Effect.forEach(
      removed,
      (file) => fileSystem.remove(file).pipe(Effect.ignore),
      { concurrency: 16, discard: true },
    )
  })
}

function realFolderAt(folder: string) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    if (Option.isSome(yield* fileSystem.readLink(folder).pipe(Effect.option)))
      return false
    const info = yield* fileSystem.stat(folder).pipe(Effect.option)
    return Option.isSome(info) && info.value.type === "Directory"
  })
}

export function ownFilesFolderNow(input: {
  readonly taskFolder: string | undefined
  readonly ownFiles: string | undefined
}) {
  return Effect.gen(function* () {
    const path = yield* Path.Path
    if (input.taskFolder !== undefined) {
      const placed = path.join(input.taskFolder, MESSAGE_FILES_DIRECTORY)
      if (
        (yield* realFolderAt(path.dirname(placed))) &&
        (yield* realFolderAt(placed))
      )
        return { folder: placed, inTaskFolder: true }
    }
    return input.ownFiles !== undefined && (yield* realFolderAt(input.ownFiles))
      ? { folder: input.ownFiles, inTaskFolder: false }
      : undefined
  })
}

export function keepOwnFiles(
  input: {
    readonly taskFolder: string | undefined
    readonly ownFiles: string | undefined
  },
  files: ReadonlyArray<ExecutorOwnFile>,
) {
  return Effect.gen(function* () {
    const own = yield* ownFilesFolderNow(input)
    if (own === undefined) return false
    yield* Effect.forEach(
      files,
      (file) =>
        writeTaskCopyFile({
          root: own.folder,
          relative: file.path,
          content: file.bytes,
          ...(file.executable ? { mode: 0o755 } : {}),
        }),
      { discard: true },
    )
    return true
  })
}

function matchesImageMagic(mimeType: string, bytes: Uint8Array): boolean {
  switch (mimeType) {
    case "image/png":
      return (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
      )
    case "image/jpeg":
      return (
        bytes.length >= 3 &&
        bytes[0] === 0xff &&
        bytes[1] === 0xd8 &&
        bytes[2] === 0xff
      )
    case "image/gif":
      return (
        bytes.length >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38
      )
    case "image/webp":
      return (
        bytes.length >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50
      )
    default:
      return false
  }
}

export function makeToolFileStore(input: {
  readonly processorDirectory: string
  readonly taskFolder: string | undefined
  readonly ownFiles: string | undefined
}): ToolFileStore {
  const toldFolder = `${MESSAGE_FILES_DIRECTORY}/${TOOL_FILES_FOLDER}`
  const foldersOf = (path: Path.Path) => [
    ...(input.taskFolder === undefined
      ? []
      : [path.join(input.taskFolder, toldFolder)]),
    ...(input.ownFiles === undefined
      ? []
      : [path.join(input.ownFiles, TOOL_FILES_FOLDER)]),
    path.join(input.processorDirectory, TOOL_FILES_FOLDER),
  ]
  const folderNow = Effect.gen(function* () {
    const path = yield* Path.Path
    const own = yield* ownFilesFolderNow(input)
    return own === undefined
      ? path.join(input.processorDirectory, TOOL_FILES_FOLDER)
      : path.join(own.folder, TOOL_FILES_FOLDER)
  })
  const toldOf = (stored: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      return input.ownFiles !== undefined &&
        path.dirname(stored) === path.join(input.ownFiles, TOOL_FILES_FOLDER)
        ? `${toldFolder}/${path.basename(stored)}`
        : stored
    })
  const heldAt = (told: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fileSystem = yield* FileSystem.FileSystem
      if (path.isAbsolute(told))
        return foldersOf(path).includes(path.dirname(told)) ? told : undefined
      if (path.dirname(told) !== toldFolder) return undefined
      const found = yield* Effect.findFirst(
        foldersOf(path)
          .slice(0, -1)
          .map((folder) => path.join(folder, path.basename(told))),
        (candidate) => fileSystem.exists(candidate),
      )
      return Option.getOrUndefined(found)
    })
  const containedRegularFile = (candidate: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fileSystem = yield* FileSystem.FileSystem
      const link = yield* fileSystem.readLink(candidate).pipe(Effect.option)
      if (Option.isSome(link)) return undefined
      const realFile = yield* fileSystem.realPath(candidate).pipe(Effect.option)
      if (Option.isNone(realFile)) return undefined
      const realParent = path.dirname(realFile.value)
      const allowedParents = (yield* Effect.forEach(foldersOf(path), (folder) =>
        fileSystem.realPath(folder).pipe(Effect.option),
      )).flatMap((resolved) =>
        Option.isSome(resolved) ? [resolved.value] : [],
      )
      if (!allowedParents.includes(realParent)) return undefined
      const info = yield* fileSystem.stat(realFile.value).pipe(Effect.option)
      if (Option.isNone(info) || info.value.type !== "File") return undefined
      return { stored: candidate, real: realFile.value, info: info.value }
    })
  const storedFile = (told: string) =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const stored = yield* heldAt(told)
      if (stored === undefined || !STORED_FILE_NAME.test(path.basename(stored)))
        return undefined
      const verified = yield* containedRegularFile(stored)
      if (verified === undefined) return undefined
      const extension = path.extname(stored).slice(1)
      const mimeType =
        [...EXTENSION_OF_MEDIA_TYPE].find(
          ([, candidate]) => candidate === extension,
        )?.[0] ?? "application/octet-stream"
      const file: ToolFile = {
        type: "file",
        path: yield* toldOf(stored),
        mimeType,
        bytes: Number(verified.info.size),
      }
      return { file, held: verified.real }
    })
  const preparedImage = (
    bytes: Uint8Array,
    name: string,
    form: PromptForm = FULL_FORM,
  ) =>
    Effect.gen(function* () {
      const plan = yield* promptPlan(bytes, form.maxSide)
      if (plan === undefined) return undefined
      const fileSystem = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* folderNow
      const named = (format: PromptFormat) =>
        path.join(directory, `${name}.${form.suffix}.${format.extension}`)
      const existing = yield* Effect.findFirst(plan.formats, (format) =>
        fileSystem.exists(named(format)),
      )
      let prepared = Option.isSome(existing) ? named(existing.value) : undefined
      if (prepared === undefined) {
        const encoded = yield* encodedForPrompt(bytes, plan)
        const target = named(encoded.format)
        prepared = target
        const written = `${target}.${crypto.randomUUID()}.writing`
        yield* fileSystem.makeDirectory(directory, { recursive: true })
        yield* Effect.gen(function* () {
          yield* fileSystem.writeFile(written, encoded.bytes)
          yield* fileSystem.rename(written, target)
        }).pipe(
          Effect.onError(() =>
            fileSystem.remove(written, { force: true }).pipe(Effect.ignore),
          ),
        )
        yield* keepNewest(directory, target).pipe(Effect.ignore)
      }
      const stored = yield* storedFile(prepared)
      return stored === undefined
        ? undefined
        : {
            file: stored.file,
            held: stored.held,
            source: plan.source,
            shown: plan.shown,
          }
    })
  return {
    save: (file) =>
      Effect.gen(function* () {
        const mimeType = file.mimeType.trim().toLowerCase()
        const bytes = Result.getOrUndefined(Base64.decode(file.base64))
        if (mimeType.length === 0 || bytes === undefined) return undefined
        const digest = yield* (yield* Crypto.Crypto).digest("SHA-256", bytes)
        const extension = EXTENSION_OF_MEDIA_TYPE.get(mimeType) ?? "bin"
        const fileSystem = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* folderNow
        const stored = path.join(
          directory,
          `${Hex.encode(digest)}.${extension}`,
        )
        yield* fileSystem.makeDirectory(directory, { recursive: true })
        const written = `${stored}.${crypto.randomUUID()}.writing`
        yield* Effect.gen(function* () {
          yield* fileSystem.writeFile(written, bytes)
          yield* fileSystem.rename(written, stored)
        }).pipe(
          Effect.onError(() =>
            fileSystem.remove(written, { force: true }).pipe(Effect.ignore),
          ),
        )
        yield* keepNewest(directory, stored).pipe(Effect.ignore)
        return {
          type: "file" as const,
          path: yield* toldOf(stored),
          mimeType,
          bytes: bytes.byteLength,
        }
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunServices.layer),
        Effect.provide(NodeCrypto.layer),
        Effect.runPromise,
      ),
    describe: (stored) =>
      storedFile(stored).pipe(
        Effect.map((found) => found?.file),
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunServices.layer),
        Effect.runPromise,
      ),
    prepareImage: (file) =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const found = yield* storedFile(file.path)
        if (found === undefined) return undefined
        const bytes = yield* (yield* FileSystem.FileSystem).readFile(found.held)
        return yield* preparedImage(
          bytes,
          path.basename(found.held).split(".")[0] ?? "",
        )
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunServices.layer),
        Effect.runPromise,
      ),
    prepareAttachedImage: (attached) =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const bytes = yield* (yield* FileSystem.FileSystem).readFile(
          path.resolve(attached.relativeTo, attached.path),
        )
        const digest = yield* (yield* Crypto.Crypto).digest("SHA-256", bytes)
        return yield* preparedImage(
          bytes,
          Hex.encode(digest),
          attached.glance ? GLANCE_FORM : FULL_FORM,
        )
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunServices.layer),
        Effect.provide(NodeCrypto.layer),
        Effect.runPromise,
      ),
    readImage: (stored) =>
      Effect.gen(function* () {
        const found = yield* storedFile(stored)
        if (found === undefined || !IMAGE_MEDIA_TYPES.has(found.file.mimeType))
          return undefined
        const bytes = yield* (yield* FileSystem.FileSystem).readFile(found.held)
        if (!matchesImageMagic(found.file.mimeType, bytes)) return undefined
        return Base64.encode(bytes)
      }).pipe(
        Effect.orElseSucceed(() => undefined),
        Effect.provide(BunServices.layer),
        Effect.runPromise,
      ),
    unreadable: (stored) =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const ours = path.isAbsolute(stored)
          ? foldersOf(path).includes(path.dirname(stored))
          : path.dirname(stored) === toldFolder
        if (!ours || !STORED_FILE_NAME.test(path.basename(stored)))
          return `The image ${stored} was not shown: it is not a file a tool returned to this Task on this computer.`
        const held = yield* heldAt(stored)
        return held !== undefined &&
          (yield* (yield* FileSystem.FileSystem).exists(held))
          ? `The image ${stored} could not be read, so it was not shown.`
          : `The image ${stored} was not shown: it is no longer kept. A Task keeps the newest ${TOOL_FILES_KEPT_BYTES / 1_048_576} MiB and ${TOOL_FILES_KEPT} files its tools returned, and removes older ones. Ask the tool for it again.`
      }).pipe(
        Effect.orElseSucceed(
          () => `The image ${stored} could not be read, so it was not shown.`,
        ),
        Effect.provide(BunServices.layer),
        Effect.runPromise,
      ),
  }
}

export const McpBinaryItemSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["image", "audio"]),
    data: Schema.String,
    mimeType: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("resource"),
    resource: Schema.Struct({
      blob: Schema.String,
      mimeType: Schema.optional(Schema.String),
    }),
  }),
])
export type McpBinaryItem = Schema.Schema.Type<typeof McpBinaryItemSchema>
export const decodeMcpBinaryItem =
  Schema.decodeUnknownOption(McpBinaryItemSchema)

export function binaryOfMcpItem(item: McpBinaryItem) {
  return item.type === "resource"
    ? {
        base64: item.resource.blob,
        mimeType: item.resource.mimeType ?? "application/octet-stream",
      }
    : { base64: item.data, mimeType: item.mimeType }
}

const ContentRecordSchema = Schema.StructWithRest(
  Schema.Struct({ content: Schema.Array(Schema.Json) }),
  [Schema.Record(Schema.String, Schema.Json)],
)
const decodeContentRecord = Schema.decodeUnknownOption(ContentRecordSchema)

export function withStoredMcpFiles(
  result: Schema.Json,
  store: ToolFileStore,
): Promise<Schema.Json> {
  return Option.match(decodeContentRecord(result), {
    onNone: () => Promise.resolve(result),
    onSome: async (record) => ({
      ...record,
      content: await Promise.all(
        record.content.map(async (item) => {
          const binary = decodeMcpBinaryItem(item)
          if (Option.isNone(binary)) return item
          const file = await store.save(binaryOfMcpItem(binary.value))
          return file === undefined
            ? item
            : storedMcpFileItem({ type: binary.value.type, file })
        }),
      ),
    }),
  })
}

const ImageReferenceSchema = Schema.Struct({
  type: Schema.Literal("input_image"),
  imageUrl: Schema.String,
})
const InlineImageSchema = Schema.Struct({
  type: Schema.Literal("image"),
  data: Schema.String,
  mimeType: Schema.String,
})
const decodeImageReference = Schema.decodeUnknownOption(ImageReferenceSchema)
const decodeInlineImage = Schema.decodeUnknownOption(InlineImageSchema)
const INLINE_IMAGE_URL = /^data:([^;,]+);base64,(.*)$/su

function byteCount(bytes: number): string {
  return String(bytes).replace(/\B(?=(\d{3})+(?!\d))/gu, ",")
}

function inlineByteLength(base64: string) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding)
}

export type ShownImages = { count: number; bytes: number }

export function noImagesShown(): ShownImages {
  return { count: 0, bytes: 0 }
}

function imageRefusal(input: {
  readonly label: string
  readonly bytes: number
  readonly shown: ShownImages
  readonly turn: ShownImages
}): string | undefined {
  if (input.bytes > TOOL_RESULT_IMAGE_MAX_BYTES)
    return `${input.label} was not shown: it is ${byteCount(input.bytes)} bytes, and a model takes one image of at most ${byteCount(TOOL_RESULT_IMAGE_MAX_BYTES)} bytes. Ask the tool for a smaller image, such as one window or a region of the screen.`
  if (input.shown.count >= TOOL_RESULT_IMAGES_MAX)
    return `${input.label} was not shown: one tool result shows at most ${TOOL_RESULT_IMAGES_MAX} images.`
  if (input.shown.bytes + input.bytes > TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES)
    return `${input.label} was not shown: one tool result shows at most ${byteCount(TOOL_RESULT_IMAGES_MAX_TOTAL_BYTES)} bytes of images.`
  if (input.turn.count >= TURN_IMAGES_MAX)
    return `${input.label} was not shown: one turn shows at most ${TURN_IMAGES_MAX} images, and this turn has shown ${input.turn.count}. Show it in a later turn, or ask for fewer images.`
  if (input.turn.bytes + input.bytes > TURN_IMAGES_MAX_TOTAL_BYTES)
    return `${input.label} was not shown: one turn shows at most ${byteCount(TURN_IMAGES_MAX_TOTAL_BYTES)} bytes of images, and this turn has shown ${byteCount(input.turn.bytes)}. Show it in a later turn, or ask for smaller images.`
  return undefined
}

function counted(budgets: ReadonlyArray<ShownImages>, change: ShownImages) {
  for (const budget of budgets) {
    budget.count += change.count
    budget.bytes += change.bytes
  }
}

function notShown(text: string): ReadonlyArray<Schema.Json> {
  return [{ type: "text", text }]
}

function scaleFactor(value: number) {
  return String(Number(value.toFixed(4)))
}

function resizeSentence(input: {
  readonly label: string
  readonly source: ImageSize
  readonly shown: ImageSize
  readonly positionsFor: string
}) {
  return `${input.label} is ${input.source.width}x${input.source.height} pixels and was shown resized to ${input.shown.width}x${input.shown.height}. To use a position you read in it ${input.positionsFor}, multiply x by ${scaleFactor(input.source.width / input.shown.width)} and y by ${scaleFactor(input.source.height / input.shown.height)}.`
}

export function resizeNotice(input: {
  readonly label: string
  readonly source: ImageSize
  readonly shown: ImageSize
}): Schema.Json {
  return {
    type: "text",
    text: resizeSentence({
      ...input,
      positionsFor: "with the tool that made it",
    }),
  }
}

export const ATTACHED_IMAGES_FULL_SIZE_MAX = 8

export function attachedImagesPlan(total: number) {
  return {
    full: Math.min(total, ATTACHED_IMAGES_FULL_SIZE_MAX),
    shown: Math.min(total, TURN_IMAGES_MAX),
  }
}

export function attachedGlanceSentence(full: number, shown: number) {
  return `Images ${full + 1} to ${shown} of this message are shown as previews of at most ${GLANCE_IMAGE_MAX_SIDE} pixels a side, since one message shows at most ${ATTACHED_IMAGES_FULL_SIZE_MAX} at full size. Open an image's file to see it in full.`
}

export function attachedNotShownSentence(paths: ReadonlyArray<string>) {
  return `${paths.length} of the attached images were not shown, since one message shows at most ${TURN_IMAGES_MAX}: ${paths.join(", ")}. Open any of them to see it.`
}

export function attachedImageResizeSentence(
  path: string,
  prepared: PromptImage,
) {
  return resizeSentence({
    label: `Attached image ${path}`,
    source: prepared.source,
    shown: prepared.shown,
    positionsFor: "on the original file",
  })
}

async function shownStoredImage(
  path: string,
  store: ToolFileStore,
  shown: ShownImages,
  turn: ShownImages,
): Promise<ReadonlyArray<Schema.Json>> {
  const file = await store.describe(path)
  if (file === undefined) return notShown(await store.unreadable(path))
  if (!IMAGE_MEDIA_TYPES.has(file.mimeType))
    return notShown(
      `The image ${path} is not a PNG, JPEG, GIF or WebP image, so it was not shown.`,
    )
  const prepared = await store.prepareImage(file)
  const sent = prepared?.file ?? file
  const refusal = imageRefusal({
    label: `The image ${path}`,
    bytes: sent.bytes,
    shown,
    turn,
  })
  if (refusal !== undefined) return notShown(refusal)
  counted([shown, turn], { count: 1, bytes: sent.bytes })
  const data = await store.readImage(sent.path)
  if (data === undefined) {
    counted([shown, turn], { count: -1, bytes: -sent.bytes })
    return notShown(await store.unreadable(path))
  }
  return [
    {
      type: "text",
      text: `Image ${path} (${file.mimeType}, ${byteCount(file.bytes)} bytes):`,
    },
    { type: "image", data, mimeType: sent.mimeType },
    ...(prepared === undefined
      ? []
      : [resizeNotice({ label: `Image ${path}`, ...prepared })]),
  ]
}

function inlineImageOf(item: Schema.Json) {
  const inline = decodeInlineImage(item)
  if (Option.isSome(inline))
    return { base64: inline.value.data, mimeType: inline.value.mimeType }
  const reference = decodeImageReference(item)
  const parts = Option.isSome(reference)
    ? INLINE_IMAGE_URL.exec(reference.value.imageUrl)
    : null
  return parts === null
    ? undefined
    : { base64: parts[2] ?? "", mimeType: parts[1] ?? "" }
}

function resizedInline(base64: string) {
  return Effect.fromResult(Base64.decode(base64)).pipe(
    Effect.flatMap(resizedForPrompt),
    Effect.map((resized) =>
      resized === undefined
        ? undefined
        : {
            base64: Base64.encode(resized.bytes),
            mimeType: resized.mimeType,
            source: resized.source,
            shown: resized.shown,
          },
    ),
    Effect.orElseSucceed(() => undefined),
    Effect.runPromise,
  )
}

async function shownContent(
  item: Schema.Json,
  store: ToolFileStore,
  shown: ShownImages,
  turn: ShownImages,
): Promise<ReadonlyArray<Schema.Json>> {
  const reference = decodeImageReference(item)
  const path = Option.isSome(reference)
    ? toolFileReferencePath(reference.value.imageUrl)
    : undefined
  if (path !== undefined) return shownStoredImage(path, store, shown, turn)
  const inline = inlineImageOf(item)
  if (inline === undefined) return [item]
  const resized = await resizedInline(inline.base64)
  const bytes = inlineByteLength(resized?.base64 ?? inline.base64)
  const label = `An ${inline.mimeType} image`
  const refusal = imageRefusal({ label, bytes, shown, turn })
  if (refusal !== undefined) return notShown(refusal)
  counted([shown, turn], { count: 1, bytes })
  if (resized === undefined) return [item]
  return [
    Option.isSome(decodeInlineImage(item))
      ? { type: "image", data: resized.base64, mimeType: resized.mimeType }
      : {
          type: "input_image",
          imageUrl: `data:${resized.mimeType};base64,${resized.base64}`,
        },
    resizeNotice({ label: "This image", ...resized }),
  ]
}

export function shownToolResult(
  result: Schema.Json,
  store: ToolFileStore,
  turn: ShownImages,
): Promise<Schema.Json> {
  return Option.match(decodeContentRecord(result), {
    onNone: () => Promise.resolve(result),
    onSome: async (record) => {
      const shown = noImagesShown()
      const content: Array<Schema.Json> = []
      for (const item of record.content)
        content.push(...(await shownContent(item, store, shown, turn)))
      return { ...record, content }
    },
  })
}
