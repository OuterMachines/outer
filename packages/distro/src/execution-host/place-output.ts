import type {
  PlaceOutputOffsets,
  PlaceOutputPiece,
} from "@outer/gate/contracts/place-call"

const PLACE_OUTPUT_HELD_MAX_BYTES = 8_388_608
const PLACE_OUTPUT_STORE_BYTES = 65_536
const PLACE_OUTPUT_SMALL_BYTES = 4_096
const PLACE_OUTPUT_SEGMENT_COST_BYTES = 256
const PLACE_OUTPUT_STORED_MAX_BYTES = 2 * PLACE_OUTPUT_HELD_MAX_BYTES

type PlaceOutputStream = "stdout" | "stderr"

type HeldSegment = {
  readonly stream: PlaceOutputStream
  offset: number
  bytes: Uint8Array
  store?: Uint8Array
  stored: number
  allocated: number
}

export type HeldPlaceOutput = {
  readonly segments: Array<HeldSegment>
  readonly starts: { stdout: number; stderr: number }
  readonly ends: { stdout: number; stderr: number }
  allocated: number
}

export const makeHeldPlaceOutput = (): HeldPlaceOutput => ({
  segments: [],
  starts: { stdout: 0, stderr: 0 },
  ends: { stdout: 0, stderr: 0 },
  allocated: 0,
})

export const holdPlaceOutput = (
  held: HeldPlaceOutput,
  stream: PlaceOutputStream,
  bytes: Uint8Array,
) => {
  if (bytes.byteLength === 0) return
  const offset = held.ends[stream]
  held.ends[stream] += bytes.byteLength
  if (bytes.byteLength > PLACE_OUTPUT_SMALL_BYTES) {
    const allocated = bytes.byteLength + PLACE_OUTPUT_SEGMENT_COST_BYTES
    held.segments.push({ stream, offset, bytes, stored: 0, allocated })
    held.allocated += allocated
    return
  }
  const last = held.segments.at(-1)
  if (
    last !== undefined &&
    last.store !== undefined &&
    last.stream === stream &&
    last.bytes.byteOffset - last.store.byteOffset + last.bytes.byteLength ===
      last.stored &&
    last.bytes.byteLength + bytes.byteLength <= PLACE_OUTPUT_STORE_BYTES
  ) {
    if (last.stored + bytes.byteLength > last.store.byteLength) {
      const grown = new Uint8Array(
        Math.min(
          PLACE_OUTPUT_STORE_BYTES,
          Math.max(
            last.store.byteLength * 2,
            last.bytes.byteLength + bytes.byteLength,
          ),
        ),
      )
      grown.set(last.bytes)
      held.allocated += grown.byteLength - last.store.byteLength
      last.allocated += grown.byteLength - last.store.byteLength
      last.store = grown
      last.stored = last.bytes.byteLength
    }
    last.store.set(bytes, last.stored)
    const start = last.stored - last.bytes.byteLength
    last.stored += bytes.byteLength
    last.bytes = last.store.subarray(start, last.stored)
    return
  }
  const fresh = new Uint8Array(bytes.byteLength)
  fresh.set(bytes)
  const allocated = fresh.byteLength + PLACE_OUTPUT_SEGMENT_COST_BYTES
  held.segments.push({
    stream,
    offset,
    bytes: fresh,
    store: fresh,
    stored: bytes.byteLength,
    allocated,
  })
  held.allocated += allocated
}

export const placeOutputFull = (held: HeldPlaceOutput) =>
  held.allocated >= PLACE_OUTPUT_STORED_MAX_BYTES ||
  held.ends.stdout - held.starts.stdout >= PLACE_OUTPUT_HELD_MAX_BYTES ||
  held.ends.stderr - held.starts.stderr >= PLACE_OUTPUT_HELD_MAX_BYTES

const placeOutputHeldBytes = (held: HeldPlaceOutput) =>
  held.ends.stdout - held.starts.stdout + held.ends.stderr - held.starts.stderr

export const placeOutputHeld = (held: HeldPlaceOutput) =>
  held.ends.stdout > held.starts.stdout || held.ends.stderr > held.starts.stderr

export const acknowledgePlaceOutput = (
  held: HeldPlaceOutput,
  from: PlaceOutputOffsets,
): string | null => {
  for (const stream of ["stdout", "stderr"] as const) {
    if (from[stream] > held.ends[stream])
      return `asks for ${stream} from byte ${String(from[stream])}, but the process has written ${String(held.ends[stream])} bytes there`
    if (from[stream] < held.starts[stream])
      return `asks for ${stream} from byte ${String(from[stream])}, but its reader already said it holds the first ${String(held.starts[stream])}`
  }
  let kept = 0
  for (const segment of held.segments) {
    const through = from[segment.stream]
    const end = segment.offset + segment.bytes.byteLength
    if (end <= through) {
      held.allocated -= segment.allocated
      continue
    }
    if (segment.offset < through) {
      segment.bytes = segment.bytes.subarray(through - segment.offset)
      segment.offset = through
    }
    held.segments[kept] = segment
    kept += 1
  }
  held.segments.length = kept
  held.starts.stdout = from.stdout
  held.starts.stderr = from.stderr
  return null
}

export const readPlaceOutput = (held: HeldPlaceOutput, maxBytes: number) => {
  const output: Array<PlaceOutputPiece> = []
  let room = maxBytes
  for (const segment of held.segments) {
    if (room === 0) break
    const bytes =
      segment.bytes.byteLength > room
        ? segment.bytes.subarray(0, room)
        : segment.bytes
    room -= bytes.byteLength
    output.push({
      stream: segment.stream,
      offset: segment.offset,
      data: Buffer.from(
        bytes.buffer,
        bytes.byteOffset,
        bytes.byteLength,
      ).toString("base64"),
    })
  }
  const read = maxBytes - room
  const whole = read === placeOutputHeldBytes(held)
  return { output, whole, bytes: read }
}

export const takePlaceOutput = (held: HeldPlaceOutput) => {
  const taken = {
    stdout: new Array<Uint8Array>(),
    stderr: new Array<Uint8Array>(),
  }
  for (const segment of held.segments) taken[segment.stream].push(segment.bytes)
  held.segments.length = 0
  held.allocated = 0
  held.starts.stdout = held.ends.stdout
  held.starts.stderr = held.ends.stderr
  return taken
}

const NEWLINE = 0x0a
const KEPT_FIRST_BYTES = 65_536

const countNewlines = (bytes: Uint8Array) => {
  let count = 0
  let at = bytes.indexOf(NEWLINE)
  while (at !== -1) {
    count += 1
    at = bytes.indexOf(NEWLINE, at + 1)
  }
  return count
}

export type KeptPlaceOutput = {
  readonly tailBytes: number
  readonly overBytes: number
  readonly overNewlines: number
  buffer: Uint8Array
  start: number
  length: number
  bytes: number
  newlines: number
}

export const makeKeptPlaceOutput = (limits: {
  readonly tailBytes: number
  readonly overBytes: number
  readonly overNewlines: number
}): KeptPlaceOutput => ({
  tailBytes: limits.tailBytes,
  overBytes: limits.overBytes,
  overNewlines: limits.overNewlines,
  buffer: new Uint8Array(0),
  start: 0,
  length: 0,
  bytes: 0,
  newlines: 0,
})

const growKeptPlaceOutput = (kept: KeptPlaceOutput, wanted: number) => {
  if (wanted <= kept.buffer.byteLength) return
  const grown = new Uint8Array(
    Math.min(
      kept.tailBytes,
      Math.max(wanted, kept.buffer.byteLength * 2, KEPT_FIRST_BYTES),
    ),
  )
  grown.set(kept.buffer.subarray(0, kept.length))
  kept.buffer = grown
}

export const keepPlaceOutput = (kept: KeptPlaceOutput, bytes: Uint8Array) => {
  if (bytes.byteLength === 0 || kept.tailBytes === 0) return
  kept.bytes += bytes.byteLength
  kept.newlines += countNewlines(bytes)
  const piece = bytes.subarray(Math.max(0, bytes.byteLength - kept.tailBytes))
  if (kept.buffer.byteLength < kept.tailBytes)
    growKeptPlaceOutput(kept, kept.length + piece.byteLength)
  const capacity = kept.buffer.byteLength
  const end = (kept.start + kept.length) % capacity
  const first = Math.min(piece.byteLength, capacity - end)
  kept.buffer.set(piece.subarray(0, first), end)
  kept.buffer.set(piece.subarray(first), 0)
  const overflow = Math.max(0, kept.length + piece.byteLength - capacity)
  kept.length = Math.min(capacity, kept.length + piece.byteLength)
  kept.start = (kept.start + overflow) % capacity
}

export const keptPlaceOutputDue = (kept: KeptPlaceOutput) =>
  kept.bytes > kept.overBytes || kept.newlines >= kept.overNewlines

export const keptPlaceOutputTail = (kept: KeptPlaceOutput) => {
  const tail = new Uint8Array(kept.length)
  const first = Math.min(kept.length, kept.buffer.byteLength - kept.start)
  tail.set(kept.buffer.subarray(kept.start, kept.start + first))
  tail.set(kept.buffer.subarray(0, kept.length - first), first)
  return tail
}
