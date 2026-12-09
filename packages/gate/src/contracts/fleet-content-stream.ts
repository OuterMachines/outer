const OBJECT_FRAME = 1
const ABSENT_FRAME = 2
const END_FRAME = 3
const TREE_EDIT_FRAME = 4
const DIGEST_PREFIX = "sha256:"
const DIGEST_BYTES = 32
const OBJECT_HEADER_BYTES = 1 + DIGEST_BYTES + 8 + 8
const ABSENT_HEADER_BYTES = 1 + DIGEST_BYTES
const TREE_EDIT_HEADER_BYTES = 1 + DIGEST_BYTES + DIGEST_BYTES + 8

export type FleetContentStreamEvent =
  | {
      readonly kind: "object"
      readonly contentDigest: string
      readonly totalBytes: number
      readonly offset: number
    }
  | {
      readonly kind: "tree-edit"
      readonly contentDigest: string
      readonly baseDigest: string
      readonly totalBytes: number
    }
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "absent"; readonly contentDigest: string }
  | { readonly kind: "end" }
  | { readonly kind: "malformed" }

function writeDigest(target: Uint8Array, contentDigest: string, at = 1) {
  const hex = contentDigest.slice(DIGEST_PREFIX.length)
  for (let index = 0; index < DIGEST_BYTES; index += 1)
    target[index + at] = Number.parseInt(
      hex.slice(index * 2, index * 2 + 2),
      16,
    )
}

function readDigest(source: Uint8Array, at = 1) {
  let hex = ""
  for (let index = 0; index < DIGEST_BYTES; index += 1)
    hex += (source[index + at] ?? 0).toString(16).padStart(2, "0")
  return `${DIGEST_PREFIX}${hex}`
}

export function fleetContentObjectFrame(input: {
  readonly contentDigest: string
  readonly totalBytes: number
  readonly offset: number
}) {
  const frame = new Uint8Array(OBJECT_HEADER_BYTES)
  frame[0] = OBJECT_FRAME
  writeDigest(frame, input.contentDigest)
  const view = new DataView(frame.buffer)
  view.setBigUint64(1 + DIGEST_BYTES, BigInt(input.totalBytes))
  view.setBigUint64(1 + DIGEST_BYTES + 8, BigInt(input.offset))
  return frame
}

export function fleetContentTreeEditFrame(input: {
  readonly contentDigest: string
  readonly baseDigest: string
  readonly totalBytes: number
}) {
  const frame = new Uint8Array(TREE_EDIT_HEADER_BYTES)
  frame[0] = TREE_EDIT_FRAME
  writeDigest(frame, input.contentDigest)
  writeDigest(frame, input.baseDigest, 1 + DIGEST_BYTES)
  new DataView(frame.buffer).setBigUint64(
    1 + DIGEST_BYTES + DIGEST_BYTES,
    BigInt(input.totalBytes),
  )
  return frame
}

export function fleetContentAbsentFrame(contentDigest: string) {
  const frame = new Uint8Array(ABSENT_HEADER_BYTES)
  frame[0] = ABSENT_FRAME
  writeDigest(frame, contentDigest)
  return frame
}

export function fleetContentEndFrame() {
  return Uint8Array.of(END_FRAME)
}

function headerBytesOf(kind: number | undefined) {
  return kind === OBJECT_FRAME
    ? OBJECT_HEADER_BYTES
    : kind === ABSENT_FRAME
      ? ABSENT_HEADER_BYTES
      : kind === END_FRAME
        ? 1
        : kind === TREE_EDIT_FRAME
          ? TREE_EDIT_HEADER_BYTES
          : null
}

export function makeFleetContentStreamReader() {
  const header = new Uint8Array(
    Math.max(OBJECT_HEADER_BYTES, TREE_EDIT_HEADER_BYTES),
  )
  let headerHeld = 0
  let bytesLeft = 0
  return (chunk: Uint8Array): ReadonlyArray<FleetContentStreamEvent> => {
    const events: Array<FleetContentStreamEvent> = []
    let at = 0
    while (at < chunk.byteLength) {
      if (bytesLeft > 0) {
        const taken = Math.min(bytesLeft, chunk.byteLength - at)
        events.push({ kind: "bytes", bytes: chunk.subarray(at, at + taken) })
        bytesLeft -= taken
        at += taken
        continue
      }
      const size = headerBytesOf(headerHeld === 0 ? chunk[at] : header[0])
      if (size === null) {
        events.push({ kind: "malformed" })
        return events
      }
      const taken = Math.min(size - headerHeld, chunk.byteLength - at)
      header.set(chunk.subarray(at, at + taken), headerHeld)
      headerHeld += taken
      at += taken
      if (headerHeld < size) continue
      headerHeld = 0
      if (header[0] === END_FRAME) {
        events.push({ kind: "end" })
        continue
      }
      if (header[0] === ABSENT_FRAME) {
        events.push({ kind: "absent", contentDigest: readDigest(header) })
        continue
      }
      const view = new DataView(header.buffer)
      if (header[0] === TREE_EDIT_FRAME) {
        const editBytes = Number(
          view.getBigUint64(1 + DIGEST_BYTES + DIGEST_BYTES),
        )
        bytesLeft = editBytes
        events.push({
          kind: "tree-edit",
          contentDigest: readDigest(header),
          baseDigest: readDigest(header, 1 + DIGEST_BYTES),
          totalBytes: editBytes,
        })
        continue
      }
      const totalBytes = Number(view.getBigUint64(1 + DIGEST_BYTES))
      const offset = Number(view.getBigUint64(1 + DIGEST_BYTES + 8))
      if (offset > totalBytes) {
        events.push({ kind: "malformed" })
        return events
      }
      bytesLeft = totalBytes - offset
      events.push({
        kind: "object",
        contentDigest: readDigest(header),
        totalBytes,
        offset,
      })
    }
    return events
  }
}
