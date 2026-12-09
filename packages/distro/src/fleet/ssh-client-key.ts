import { Effect, Redacted, Result, Schema } from "effect"
import { FleetRosterCrypto } from "#outer/fleet/roster-crypto"
import * as Crypto from "@outer/utils/crypto"
import * as Base64 from "effect/encoding/Base64"
import * as Base64Url from "effect/encoding/Base64Url"

export type FleetSshClientKey = {
  readonly privateKey: Redacted.Redacted
  readonly publicKey: string
}

export const FLEET_SSH_CLIENT_KEY_SCHEMA_VERSION =
  "outer.fleet-ssh-client-key.v1" as const

export const FleetSshClientKeyRecordJson = Schema.fromJsonString(
  Schema.Struct({
    schemaVersion: Schema.Literal(FLEET_SSH_CLIENT_KEY_SCHEMA_VERSION),
    privateKey: Schema.NonEmptyString,
    publicKey: Schema.NonEmptyString,
  }),
)

const ED25519 = "ssh-ed25519"
const COMMENT = "outer"

const text = new TextEncoder()

const uint32 = (value: number) => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value, false)
  return bytes
}

const join = (parts: ReadonlyArray<Uint8Array>) => {
  const joined = new Uint8Array(
    parts.reduce((total, part) => total + part.byteLength, 0),
  )
  let at = 0
  for (const part of parts) {
    joined.set(part, at)
    at += part.byteLength
  }
  return joined
}

const field = (bytes: Uint8Array) => join([uint32(bytes.byteLength), bytes])

const lastBytes = (encoded: string, prefix: string, length: number) => {
  const decoded = Result.getOrUndefined(
    Base64Url.decode(encoded.slice(prefix.length)),
  )
  return decoded === undefined || decoded.byteLength < length
    ? null
    : decoded.slice(decoded.byteLength - length)
}

export const makeFleetSshClientKey = Effect.gen(function* () {
  const roster = yield* FleetRosterCrypto
  const crypto = yield* Crypto.Crypto
  const pair = yield* roster.generateEd25519KeyPair()
  const seed = lastBytes(pair.privateKeyPkcs8Base64Url, "", 32)
  const publicKey = lastBytes(pair.publicKeyMultibase, "u", 32)
  if (seed === null || publicKey === null)
    return yield* Effect.die("An Ed25519 key pair carries 32-byte keys.")
  const publicBlob = join([field(text.encode(ED25519)), field(publicKey)])
  const check = yield* crypto.randomBytes(4)
  const unpadded = join([
    check,
    check,
    field(text.encode(ED25519)),
    field(publicKey),
    field(join([seed, publicKey])),
    field(text.encode(COMMENT)),
  ])
  const padding = Uint8Array.from(
    { length: (8 - (unpadded.byteLength % 8)) % 8 },
    (_, index) => index + 1,
  )
  const body = join([
    text.encode("openssh-key-v1\0"),
    field(text.encode("none")),
    field(text.encode("none")),
    field(new Uint8Array(0)),
    uint32(1),
    field(publicBlob),
    field(join([unpadded, padding])),
  ])
  const armored = Base64.encode(body).match(/.{1,70}/gu) ?? []
  const key: FleetSshClientKey = {
    privateKey: Redacted.make(
      [
        "-----BEGIN OPENSSH PRIVATE KEY-----",
        ...armored,
        "-----END OPENSSH PRIVATE KEY-----",
        "",
      ].join("\n"),
    ),
    publicKey: `${ED25519} ${Base64.encode(publicBlob)} ${COMMENT}`,
  }
  return key
})
