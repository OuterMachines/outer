import type {
  ModelEgressRoutePolicy,
  ModelEgressUsageObservation,
} from "@outer/services/model"
import { Option, Predicate, Schema, type Types } from "effect"
const MAX_MODEL_ID_LENGTH = 256
const MAX_BINARY_USAGE_FRAME_BYTES = 4 * 1024 * 1024
const STREAMED = { stream: true }
const isTokenCount = Schema.is(
  Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(0)),
)
const USAGE_FIELDS = [
  "inputTokens",
  "uncachedInputTokens",
  "outputTokens",
  "reasoningTokens",
  "cacheReadTokens",
  "cacheWriteTokens",
  "totalTokens",
] as const
type UsageField = (typeof USAGE_FIELDS)[number]
const noUsage = () =>
  ({
    inputTokens: 0,
    uncachedInputTokens: 0,
    outputTokens: 0,
    reasoningTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    totalTokens: 0,
  }) satisfies Record<UsageField, number>
type UsageCounts = ReturnType<typeof noUsage>
type UsageEventObserver = {
  readonly eventTypes: ReadonlyArray<string>
  readonly event: (event: Schema.Json) => void
}
export type UsageState = UsageCounts & {
  readonly extractor: ModelEgressRoutePolicy["usageExtractor"]
  readonly decoder: TextDecoder
  readonly observeEvent: ((event: Schema.Json) => void) | undefined
  readonly mayMatter: ((candidate: string) => boolean) | undefined
  framing: "json" | "sse" | "json_lines" | "binary"
  finishedResponses: UsageCounts
  observed: boolean
  model: string | undefined
  terminalResponseObserved: boolean
  failedResponseObserved: boolean
  pending: Array<string>
  binaryHeader: Uint8Array
  binaryChunks: Array<Uint8Array>
  binaryChunkBytes: number
  binaryFrameSize: number | null
  skippedBytes: number
  cacheWriteSeconds: number | undefined
}
const LITERAL_JSON_TEXT = /^[^"\\/\u0000-\u001f]+$/u

function eventWords(
  extractor: Exclude<ModelEgressRoutePolicy["usageExtractor"], "none">,
  observer: UsageEventObserver | undefined,
) {
  return [
    ...extractor.fields.flatMap((field) =>
      field.paths.map((path) => path.at(-1)),
    ),
    ...(extractor.cacheLifetimes ?? []).flatMap((lifetime) =>
      lifetime.paths.map((path) => path.at(-1)),
    ),
    ...(extractor.model?.paths ?? []).map((path) => path.at(-1)),
    ...(extractor.terminal?.values ?? []),
    ...(extractor.terminal?.failed ?? []).map((entry) =>
      typeof entry === "string" ? entry : entry.present.at(-1),
    ),
    ...(observer?.eventTypes ?? []),
  ]
}

function usageCandidateFilter(
  extractor: ModelEgressRoutePolicy["usageExtractor"],
  observer: UsageEventObserver | undefined,
) {
  if (extractor === "none") return undefined
  const endingsByFirst = new Map<string, Array<string>>()
  for (const word of new Set(eventWords(extractor, observer))) {
    if (word === undefined || !LITERAL_JSON_TEXT.test(word)) return undefined
    const first = word.charAt(0)
    endingsByFirst.set(first, [
      ...(endingsByFirst.get(first) ?? []),
      `${word}"`,
    ])
  }
  return (candidate: string) => {
    if (candidate.includes("\\u")) return true
    for (
      let quote = candidate.indexOf('"');
      quote !== -1;
      quote = candidate.indexOf('"', quote + 1)
    ) {
      const endings = endingsByFirst.get(candidate.charAt(quote + 1))
      if (endings?.some((ending) => candidate.startsWith(ending, quote + 1)))
        return true
    }
    return false
  }
}

export function usageState(
  extractor: ModelEgressRoutePolicy["usageExtractor"],
  observer?: UsageEventObserver,
): UsageState {
  return {
    extractor,
    decoder: new TextDecoder(),
    observeEvent: observer?.event,
    mayMatter: usageCandidateFilter(extractor, observer),
    framing: extractor === "none" ? "json" : extractor.framing,
    ...noUsage(),
    finishedResponses: noUsage(),
    observed: false,
    model: undefined,
    terminalResponseObserved: false,
    failedResponseObserved: false,
    pending: [],
    binaryHeader: new Uint8Array(0),
    binaryChunks: [],
    binaryChunkBytes: 0,
    binaryFrameSize: null,
    skippedBytes: 0,
    cacheWriteSeconds: undefined,
  }
}

function updateUsageMaximum(
  state: UsageState,
  key: UsageField,
  value: Schema.Json | undefined,
) {
  if (
    !Predicate.isNumber(value) ||
    !isTokenCount(value) ||
    !Number.isSafeInteger(value)
  )
    return
  state[key] = Math.max(state[key], value)
  state.observed = true
}

function isJsonArray(
  value: Schema.JsonArray | Schema.JsonObject,
): value is Schema.JsonArray {
  return Array.isArray(value)
}

function usagePath(
  value: Schema.Json | undefined,
  path: ReadonlyArray<string>,
): Schema.Json | undefined {
  let current = value
  for (const key of path) {
    if (
      typeof current !== "object" ||
      current === null ||
      isJsonArray(current) ||
      !Object.hasOwn(current, key)
    )
      return undefined
    current = current[key]
  }
  return current
}

function observeUsageObject(state: UsageState, value: Schema.Json) {
  const declaration = state.extractor
  if (declaration === "none") return false
  const terminal = declaration.terminal
  let responseEnded = false
  if (terminal !== undefined) {
    const marker = usagePath(value, terminal.path)
    const ended = typeof marker === "string" && terminal.values.includes(marker)
    const failed =
      terminal.failed?.some((entry) =>
        typeof entry === "string"
          ? ended && entry === marker
          : (usagePath(value, entry.present) ?? null) !== null,
      ) === true
    responseEnded = ended || failed
    if (responseEnded) state.terminalResponseObserved = true
    if (failed) state.failedResponseObserved = true
  }
  for (const field of declaration.fields) {
    for (const path of field.paths)
      updateUsageMaximum(state, field.field, usagePath(value, path))
  }
  for (const lifetime of declaration.cacheLifetimes ?? [])
    if (
      lifetime.paths.some((path) => {
        const written = usagePath(value, path)
        return Predicate.isNumber(written) && written > 0
      })
    )
      state.cacheWriteSeconds = Math.max(
        state.cacheWriteSeconds ?? 0,
        lifetime.seconds,
      )
  for (const path of declaration.model?.paths ?? []) {
    const served = usagePath(value, path)
    if (
      state.model === undefined &&
      typeof served === "string" &&
      served.trim() !== "" &&
      served.length <= MAX_MODEL_ID_LENGTH
    )
      state.model = served.trim()
  }
  return responseEnded
}

const parseUsageJson = Option.liftThrowable(
  (text: string): Schema.Json => JSON.parse(text),
)

function parseUsageCandidate(state: UsageState, candidate: string) {
  if (state.mayMatter !== undefined && !state.mayMatter(candidate)) return false
  const decoded = parseUsageJson(candidate.trim())
  if (Option.isNone(decoded)) return false
  state.observeEvent?.(decoded.value)
  return observeUsageObject(state, decoded.value)
}

export function observeUsageMessage(state: UsageState, bytes: Uint8Array) {
  if (state.extractor === "none" || state.framing === "binary") {
    observeUsageBytes(state, bytes)
    return
  }
  if (!parseUsageCandidate(state, new TextDecoder().decode(bytes))) return
  for (const field of USAGE_FIELDS) {
    state.finishedResponses[field] += state[field]
    state[field] = 0
  }
}

export function observeUsageBytes(state: UsageState, bytes: Uint8Array) {
  if (state.extractor === "none") return
  if (state.framing === "binary") {
    observeBinaryUsage(state, bytes)
    return
  }
  const text = state.decoder.decode(bytes, STREAMED)
  if (state.framing === "json") {
    state.pending.push(text)
    return
  }
  const lines = text.split("\n")
  const unfinished = lines.pop() ?? ""
  for (let index = 0; index < lines.length; index += 1) {
    const piece = lines[index] ?? ""
    const line =
      index === 0 && state.pending.length > 0
        ? state.pending.join("") + piece
        : piece
    if (state.framing === "sse") {
      if (line.startsWith("data:")) parseUsageCandidate(state, line.slice(5))
    } else parseUsageCandidate(state, line)
  }
  if (lines.length > 0) state.pending = []
  state.pending.push(unfinished)
}

export function usageObservation(
  state: UsageState,
  observedAt: string,
): ModelEgressUsageObservation | undefined {
  const rest = [...state.pending, state.decoder.decode()].join("")
  state.pending = []
  parseUsageCandidate(
    state,
    rest.startsWith("data:") ? rest.slice("data:".length) : rest,
  )
  if (!state.observed) return undefined
  const total = (field: UsageField) =>
    state[field] + state.finishedResponses[field]
  const cacheBesideInput =
    state.extractor !== "none" &&
    state.extractor.fields.some(
      (field) => field.field === "uncachedInputTokens",
    )
  const inputTokens = cacheBesideInput
    ? Math.max(
        total("inputTokens"),
        total("uncachedInputTokens") +
          total("cacheReadTokens") +
          total("cacheWriteTokens"),
      )
    : total("inputTokens")
  const observation: Types.Mutable<ModelEgressUsageObservation> = {
    extractor: state.extractor,
    extractorVersion:
      state.extractor === "none" ? "none" : state.extractor.version,
    inputTokens,
    outputTokens: total("outputTokens"),
    reasoningTokens: total("reasoningTokens"),
    cacheReadTokens: total("cacheReadTokens"),
    cacheWriteTokens: total("cacheWriteTokens"),
    totalTokens: Math.max(
      total("totalTokens"),
      inputTokens + total("outputTokens"),
    ),
    observedAt,
  }
  if (state.cacheWriteSeconds !== undefined)
    observation.cacheWriteSeconds = state.cacheWriteSeconds
  if (state.model !== undefined) observation.model = state.model
  return observation
}

function protobufVarint(bytes: Uint8Array, offset: number) {
  let value = 0
  let multiplier = 1
  for (
    let index = offset;
    index < Math.min(bytes.length, offset + 10);
    index += 1
  ) {
    const byte = bytes[index]!
    value += (byte & 127) * multiplier
    if (!Number.isSafeInteger(value)) return undefined
    if ((byte & 128) === 0) return { value, end: index + 1 }
    multiplier *= 128
  }
  return undefined
}

function protobufValue(
  bytes: Uint8Array,
  path: ReadonlyArray<string>,
): number | undefined {
  const field = Number(path[0])
  let offset = 0
  while (offset < bytes.length) {
    const key = protobufVarint(bytes, offset)
    if (key === undefined) return undefined
    offset = key.end
    const tag = Math.floor(key.value / 8)
    const kind = key.value % 8
    if (kind === 0) {
      const value = protobufVarint(bytes, offset)
      if (value === undefined) return undefined
      if (tag === field && path.length === 1) return value.value
      offset = value.end
    } else if (kind === 2) {
      const size = protobufVarint(bytes, offset)
      if (size === undefined || size.value > bytes.length - size.end)
        return undefined
      if (tag === field && path.length > 1)
        return protobufValue(
          bytes.subarray(size.end, size.end + size.value),
          path.slice(1),
        )
      offset = size.end + size.value
    } else if (kind === 1) offset += 8
    else if (kind === 5) offset += 4
    else return undefined
  }
  return undefined
}

function concatChunks(chunks: ReadonlyArray<Uint8Array>, totalBytes: number) {
  if (chunks.length === 1) return chunks[0]!
  const combined = new Uint8Array(totalBytes)
  let position = 0
  for (const chunk of chunks) {
    combined.set(chunk, position)
    position += chunk.length
  }
  return combined
}

function observeBinaryUsage(state: UsageState, input: Uint8Array) {
  const declaration = state.extractor
  if (declaration === "none" || declaration.binary === undefined) return
  const framing = declaration.binary
  let offset = 0
  while (offset < input.length) {
    if (state.skippedBytes > 0) {
      const skip = Math.min(state.skippedBytes, input.length - offset)
      offset += skip
      state.skippedBytes -= skip
      continue
    }
    if (state.binaryFrameSize === null) {
      const need = framing.headerBytes - state.binaryHeader.length
      const take = Math.min(need, input.length - offset)
      const nextHeader = new Uint8Array(state.binaryHeader.length + take)
      nextHeader.set(state.binaryHeader)
      nextHeader.set(
        input.subarray(offset, offset + take),
        state.binaryHeader.length,
      )
      state.binaryHeader = nextHeader
      offset += take
      if (nextHeader.length < framing.headerBytes) return
      const length = new DataView(
        nextHeader.buffer,
        nextHeader.byteOffset,
        nextHeader.byteLength,
      ).getUint32(framing.lengthOffset)
      const flags =
        framing.flagsOffset === undefined ? 0 : nextHeader[framing.flagsOffset]
      const accepted =
        flags !== undefined &&
        (framing.acceptedFlags.includes(flags) ||
          framing.endFlags?.includes(flags) === true)
      if (!accepted || length > MAX_BINARY_USAGE_FRAME_BYTES) {
        state.skippedBytes = length
        state.binaryHeader = new Uint8Array(0)
        state.binaryChunks = []
        state.binaryChunkBytes = 0
        state.binaryFrameSize = null
        continue
      }
      state.binaryFrameSize = length
      state.binaryChunks = []
      state.binaryChunkBytes = 0
      if (length !== 0) continue
    }
    const remaining = state.binaryFrameSize - state.binaryChunkBytes
    if (remaining > 0) {
      const take = Math.min(remaining, input.length - offset)
      state.binaryChunks.push(input.slice(offset, offset + take))
      state.binaryChunkBytes += take
      offset += take
      if (state.binaryChunkBytes < state.binaryFrameSize) return
    }
    const message = concatChunks(state.binaryChunks, state.binaryChunkBytes)
    const flags =
      framing.flagsOffset === undefined
        ? 0
        : state.binaryHeader[framing.flagsOffset]
    if (flags !== undefined && framing.endFlags?.includes(flags) === true)
      parseUsageCandidate(state, new TextDecoder().decode(message))
    else
      for (const field of declaration.fields)
        for (const path of field.paths)
          updateUsageMaximum(state, field.field, protobufValue(message, path))
    state.binaryHeader = new Uint8Array(0)
    state.binaryChunks = []
    state.binaryChunkBytes = 0
    state.binaryFrameSize = null
  }
}
