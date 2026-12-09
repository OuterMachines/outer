type TrackKinds = {
  readonly video: boolean
  readonly audio: boolean
}

const EBML_MAGIC = [0x1a, 0x45, 0xdf, 0xa3]
const EBML_SEGMENT = 0x18538067
const EBML_TRACKS = 0x1654ae6b
const EBML_TRACK_ENTRY = 0xae
const EBML_TRACK_TYPE = 0x83
const EBML_CLUSTER = 0x1f43b675
const EBML_VIDEO_TRACK = 1
const EBML_AUDIO_TRACK = 2
const EBML_HOLDERS: ReadonlySet<number> = new Set([
  EBML_SEGMENT,
  EBML_TRACKS,
  EBML_TRACK_ENTRY,
])

const MP4_HOLDERS: ReadonlySet<string> = new Set(["moov", "trak", "mdia"])

function vintLength(first: number) {
  for (let length = 1; length <= 8; length += 1)
    if ((first & (0x80 >> (length - 1))) !== 0) return length
  return 0
}

function ebmlId(bytes: Uint8Array, at: number) {
  const first = bytes[at]
  const length = first === undefined ? 0 : vintLength(first)
  if (length === 0 || length > 4 || at + length > bytes.length) return undefined
  let value = 0
  for (let index = 0; index < length; index += 1)
    value = value * 256 + (bytes[at + index] ?? 0)
  return { value, length }
}

function ebmlSize(bytes: Uint8Array, at: number) {
  const first = bytes[at]
  const length = first === undefined ? 0 : vintLength(first)
  if (length === 0 || at + length > bytes.length) return undefined
  let value = (first ?? 0) & (0xff >> length)
  let unknown = value === 0xff >> length
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[at + index] ?? 0
    value = value * 256 + byte
    unknown = unknown && byte === 0xff
  }
  return { value: unknown ? undefined : value, length }
}

function ebmlTrackKinds(bytes: Uint8Array): TrackKinds | undefined {
  if (!EBML_MAGIC.every((byte, index) => bytes[index] === byte))
    return undefined
  const kinds = { video: false, audio: false }
  let tracksSeen = false
  const pending: Array<{ readonly from: number; readonly to: number }> = [
    { from: 0, to: bytes.length },
  ]
  while (pending.length > 0) {
    const span = pending.shift()
    if (span === undefined) break
    let at = span.from
    while (at < span.to) {
      const id = ebmlId(bytes, at)
      const size =
        id === undefined ? undefined : ebmlSize(bytes, at + id.length)
      if (id === undefined || size === undefined) break
      const body = at + id.length + size.length
      const end =
        size.value === undefined
          ? span.to
          : Math.min(span.to, body + size.value)
      if (id.value === EBML_CLUSTER) break
      if (id.value === EBML_TRACKS) tracksSeen = true
      if (id.value === EBML_TRACK_TYPE && size.value === 1) {
        const type = bytes[body]
        if (type === EBML_VIDEO_TRACK) kinds.video = true
        if (type === EBML_AUDIO_TRACK) kinds.audio = true
      }
      if (EBML_HOLDERS.has(id.value)) pending.push({ from: body, to: end })
      if (size.value === undefined) break
      at = body + size.value
    }
  }
  return tracksSeen && (kinds.video || kinds.audio) ? kinds : undefined
}

function boxType(bytes: Uint8Array, at: number) {
  return String.fromCharCode(...bytes.subarray(at, at + 4))
}

function boxSize(bytes: Uint8Array, at: number) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const short = view.getUint32(at)
  if (short === 1 && at + 16 <= bytes.length)
    return { size: Number(view.getBigUint64(at + 8)), header: 16 }
  return { size: short, header: 8 }
}

function mp4TrackKinds(bytes: Uint8Array): TrackKinds | undefined {
  if (bytes.length < 12 || boxType(bytes, 4) !== "ftyp") return undefined
  const kinds = { video: false, audio: false }
  const pending: Array<{ readonly from: number; readonly to: number }> = [
    { from: 0, to: bytes.length },
  ]
  while (pending.length > 0) {
    const span = pending.shift()
    if (span === undefined) break
    let at = span.from
    while (at + 8 <= span.to) {
      const { size, header } = boxSize(bytes, at)
      const end = size === 0 ? span.to : at + size
      if (size !== 0 && size < header) break
      const type = boxType(bytes, at + 4)
      if (type === "hdlr" && at + header + 12 <= bytes.length) {
        const handler = boxType(bytes, at + header + 8)
        if (handler === "vide") kinds.video = true
        if (handler === "soun") kinds.audio = true
      }
      if (MP4_HOLDERS.has(type))
        pending.push({ from: at + header, to: Math.min(end, span.to) })
      at = end
    }
  }
  return kinds.video || kinds.audio ? kinds : undefined
}

const SNIFFED: ReadonlyArray<{
  readonly types: ReadonlySet<string>
  readonly kinds: (bytes: Uint8Array) => TrackKinds | undefined
  readonly video: string
  readonly audio: string
}> = [
  {
    types: new Set(["video/webm", "audio/webm"]),
    kinds: ebmlTrackKinds,
    video: "video/webm",
    audio: "audio/webm",
  },
  {
    types: new Set(["video/mp4", "audio/mp4"]),
    kinds: mp4TrackKinds,
    video: "video/mp4",
    audio: "audio/mp4",
  },
]

export function mediaTypeOfTracks(input: {
  readonly mediaType: string
  readonly head: Uint8Array
}) {
  const sniffed = SNIFFED.find((entry) => entry.types.has(input.mediaType))
  if (sniffed === undefined) return input.mediaType
  const kinds = sniffed.kinds(input.head)
  return kinds === undefined
    ? input.mediaType
    : kinds.video
      ? sniffed.video
      : sniffed.audio
}
