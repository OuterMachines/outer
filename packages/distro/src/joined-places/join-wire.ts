import { Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"

const JOIN_PROTOCOL = "outer.place-join.v1"
const JOIN_TOKEN_PREFIX = "outerjoin1_"
const JOIN_CONTROL_FRAME_BYTES = 65_536
export const JOIN_NAME_CHARACTERS = 64
const JOIN_LABELS = 32
const JOIN_LABEL_CHARACTERS = 256
export const JOIN_REASON_CHARACTERS = 200
export const FOLDER_REOPEN_CAPABILITY = "folder-reopen"
export const FOLDER_TAKE_OVER_CAPABILITY = "folder-take-over"
const JOIN_WORKSPACE_ROOT_CHARACTERS = 4_096
const JOIN_RUNTIME_ROOT_CHARACTERS = 200
const JOIN_RUNTIME_ROOT = /^(?:\/(?!\.\.?(?:\/|$))[A-Za-z0-9._+-]+)+$/u
const JOIN_LABEL_KEY = /^[A-Za-z_][A-Za-z0-9_.-]{0,63}$/u
const JOIN_UNSHOWN_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u
const JOIN_UNSHOWN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\s]+/gu

const Text = (characters: number) =>
  Schema.String.check(Schema.isMaxLength(characters))

const InFrame = Text(JOIN_CONTROL_FRAME_BYTES)

const JOIN_HELD_RUNTIMES = 8
const RuntimeDigest = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
const JoinRuntimesSchema = Schema.optional(
  Schema.Array(RuntimeDigest).check(Schema.isMaxLength(JOIN_HELD_RUNTIMES)),
)
const JoinRuntimeFetchSchema = Schema.optional(
  Schema.NullOr(
    Schema.Struct({
      digest: RuntimeDigest,
      from: Text(2_048),
      ms: Schema.optional(Schema.Number),
      reason: Schema.optional(Text(JOIN_REASON_CHARACTERS)),
    }),
  ),
)

const JoinHelloSchema = Schema.Struct({
  protocol: Schema.Literal(JOIN_PROTOCOL),
  kind: Schema.Literal("hello"),
  tokenId: Text(128),
  secret: Text(256),
  name: InFrame,
  hostname: InFrame,
  labels: Schema.NullOr(Schema.Record(InFrame, InFrame)),
  ephemeral: Schema.Boolean,
  platform: InFrame,
  architecture: InFrame,
  root: Schema.Boolean,
  workspaceRoot: InFrame,
  runtimeRoot: InFrame,
  capabilities: Schema.optional(Schema.Array(Text(64))),
  runtimes: JoinRuntimesSchema,
  runtimeFetch: JoinRuntimeFetchSchema,
})
export type JoinHello = typeof JoinHelloSchema.Type

const JoinResumeSchema = Schema.Struct({
  protocol: Schema.Literal(JOIN_PROTOCOL),
  kind: Schema.Literal("resume"),
  instanceId: Text(128),
  credential: Text(256),
  fence: Schema.NullOr(
    Schema.Struct({ leaseId: Text(256), epoch: Schema.Number }),
  ),
  runtimeRoot: InFrame,
  capabilities: Schema.optional(Schema.Array(Text(64))),
  runtimes: JoinRuntimesSchema,
  runtimeFetch: JoinRuntimeFetchSchema,
})
export type JoinResume = typeof JoinResumeSchema.Type

const JoinStreamSchema = Schema.Struct({
  protocol: Schema.Literal(JOIN_PROTOCOL),
  kind: Schema.Literal("stream"),
  instanceId: Text(128),
  credential: Text(256),
  streamId: Text(128),
})
export type JoinStream = typeof JoinStreamSchema.Type

const JoinRelaySchema = Schema.Struct({
  protocol: Schema.Literal(JOIN_PROTOCOL),
  kind: Schema.Literal("relay"),
  instanceId: Text(128),
  credential: Text(256),
  relayId: Text(128),
})
export type JoinRelay = typeof JoinRelaySchema.Type

const JoinOpeningSchema = Schema.Union([
  JoinHelloSchema,
  JoinResumeSchema,
  JoinStreamSchema,
  JoinRelaySchema,
])

const JoinControlFromPlaceSchema = Schema.Struct({
  kind: Schema.Literals([
    "ping",
    "pong",
    "leaving",
    "relay_listening",
    "relay_refused",
    "relay_handed",
    "relay_kept",
  ]),
  reason: Schema.optional(Schema.String),
  relayId: Schema.optional(Text(128)),
  nonce: Schema.optional(Text(128)),
  port: Schema.optional(Schema.Number),
})

const characterCount = (text: string) => Array.from(text).length

const joinTextShowable = (text: string) => !JOIN_UNSHOWN_CHARACTER.test(text)

export const shownJoinText = (text: string, characters: number) =>
  Array.from(text.replace(JOIN_UNSHOWN_CHARACTERS, " ").trim())
    .slice(0, characters)
    .join("")
    .trim()

const UNSHOWABLE =
  "holds a control, formatting or line-break character, which Outer does not show to people or agents"

export const joinHelloRefusal = (hello: JoinHello) => {
  if (characterCount(hello.name) > JOIN_NAME_CHARACTERS)
    return `A place's name is at most ${String(JOIN_NAME_CHARACTERS)} characters.`
  if (!joinTextShowable(hello.name)) return `The place's name ${UNSHOWABLE}.`
  const labels = Object.entries(hello.labels ?? {})
  if (labels.length > JOIN_LABELS)
    return `A place takes at most ${String(JOIN_LABELS)} labels.`
  for (const [key, value] of labels) {
    if (!JOIN_LABEL_KEY.test(key))
      return "A label's key is a letter or _ and then at most 63 letters, digits, _, . or -."
    if (characterCount(value) > JOIN_LABEL_CHARACTERS)
      return `The label ${key} is longer than ${String(JOIN_LABEL_CHARACTERS)} characters.`
    if (!joinTextShowable(value)) return `The label ${key} ${UNSHOWABLE}.`
  }
  if (
    !hello.workspaceRoot.startsWith("/") ||
    hello.workspaceRoot.length > JOIN_WORKSPACE_ROOT_CHARACTERS ||
    !joinTextShowable(hello.workspaceRoot)
  )
    return "The place's workspace folder is not an absolute path Outer can use."
  return joinRuntimeRootRefusal(hello.runtimeRoot)
}

export const joinRuntimeRootRefusal = (runtimeRoot: string) =>
  runtimeRoot.length <= JOIN_RUNTIME_ROOT_CHARACTERS &&
  JOIN_RUNTIME_ROOT.test(runtimeRoot)
    ? undefined
    : `The place's runtime folder is not an absolute path of at most ${String(JOIN_RUNTIME_ROOT_CHARACTERS)} letters, digits and . _ + - between its slashes, so Outer cannot copy runtime packs into it; start the exec server with a --state-path that is.`

export const decodeJoinOpening = Schema.decodeUnknownEffect(
  Schema.fromJsonString(JoinOpeningSchema),
)

export const decodeJoinControlFromPlace = Schema.decodeUnknownOption(
  Schema.fromJsonString(JoinControlFromPlaceSchema),
)

export type JoinToPlace =
  | {
      readonly kind: "welcome"
      readonly instanceId: string
      readonly credential: string | undefined
      readonly spares: number
      readonly placeId: string
      readonly name: string
      readonly epoch: number
      readonly refill?: "place"
      readonly runtime?: string
    }
  | { readonly kind: "refused"; readonly reason: string }
  | {
      readonly kind: "fetch"
      readonly digest: string
      readonly version: string
      readonly address: string
      readonly installCommand: string
    }
  | { readonly kind: "stream"; readonly streamId: string }
  | { readonly kind: "ping" }
  | { readonly kind: "pong" }
  | { readonly kind: "release"; readonly reason: string }
  | {
      readonly kind: "relay_listen"
      readonly relayId: string
      readonly network: "tcp" | "unix"
      readonly address: string
    }
  | { readonly kind: "relay_close"; readonly relayId: string }
  | {
      readonly kind: "relay_handover"
      readonly relayId: string
      readonly nonce: string
      readonly socket: string
    }
  | { readonly kind: "relay_accept"; readonly relayId: string }

export const encodeJoinFrame = (value: JoinToPlace) => {
  const payload = new TextEncoder().encode(JSON.stringify(value))
  const frame = new Uint8Array(4 + payload.byteLength)
  new DataView(frame.buffer).setUint32(0, payload.byteLength)
  frame.set(payload, 4)
  return frame
}

type JoinTokenContent = {
  readonly tokenId: string
  readonly addresses: ReadonlyArray<string>
  readonly pin: string
  readonly secret: string
}

export const encodeJoinToken = (content: JoinTokenContent) =>
  `${JOIN_TOKEN_PREFIX}${Base64Url.encode(
    new TextEncoder().encode(
      JSON.stringify({
        v: 1,
        i: content.tokenId,
        a: content.addresses,
        p: content.pin,
        s: content.secret,
      }),
    ),
  )}`

type FrameReader = {
  readonly push: (chunk: Uint8Array) => ReadonlyArray<Uint8Array> | "too_large"
  readonly rest: () => Uint8Array
}

export const takeFirstFrame = (bytes: Uint8Array) => {
  if (bytes.byteLength < 4) return undefined
  const length = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
  if (length === 0 || length > JOIN_CONTROL_FRAME_BYTES) return "too_large"
  if (bytes.byteLength < 4 + length) return undefined
  return {
    frame: bytes.subarray(4, 4 + length),
    rest: bytes.slice(4 + length),
  }
}

export const makeFrameReader = (): FrameReader => {
  let buffered = new Uint8Array(0)
  return {
    push: (chunk) => {
      const joined = new Uint8Array(buffered.byteLength + chunk.byteLength)
      joined.set(buffered)
      joined.set(chunk, buffered.byteLength)
      const view = new DataView(joined.buffer)
      const frames: Array<Uint8Array> = []
      let offset = 0
      while (joined.byteLength - offset >= 4) {
        const length = view.getUint32(offset)
        if (length === 0 || length > JOIN_CONTROL_FRAME_BYTES)
          return "too_large"
        if (joined.byteLength - offset < 4 + length) break
        frames.push(joined.subarray(offset + 4, offset + 4 + length))
        offset += 4 + length
      }
      buffered = joined.slice(offset)
      return frames
    },
    rest: () => buffered,
  }
}
