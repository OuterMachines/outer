import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto"
import { Data, Effect } from "effect"

const SEAL_INFO = "outer.place-relay-launch.v1"
const SEAL_ALGORITHM = "aes-256-gcm"
const SEAL_NONCE_BYTES = 12
const SEAL_TAG_BYTES = 16

export class PlaceRelaySealBroken extends Data.TaggedError(
  "PlaceRelaySealBroken",
)<{ readonly message: string }> {}

export const placeRelaySealKey = (credential: string) =>
  Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(credential, "utf8"),
      Buffer.alloc(0),
      SEAL_INFO,
      32,
    ),
  )

export const sealPlaceRelayLaunch = (key: Buffer, text: string) =>
  Effect.sync(() => {
    const nonce = randomBytes(SEAL_NONCE_BYTES)
    const cipher = createCipheriv(SEAL_ALGORITHM, key, nonce)
    const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()])
    return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString(
      "base64",
    )
  })

export const unsealPlaceRelayLaunch = (key: Buffer, sealed: string) =>
  Effect.try({
    try: () => {
      const bytes = Buffer.from(sealed, "base64")
      const nonce = bytes.subarray(0, SEAL_NONCE_BYTES)
      const tag = bytes.subarray(
        SEAL_NONCE_BYTES,
        SEAL_NONCE_BYTES + SEAL_TAG_BYTES,
      )
      const decipher = createDecipheriv(SEAL_ALGORITHM, key, nonce)
      decipher.setAuthTag(tag)
      const opened = Buffer.concat([
        decipher.update(bytes.subarray(SEAL_NONCE_BYTES + SEAL_TAG_BYTES)),
        decipher.final(),
      ])
      return opened.toString("utf8")
    },
    catch: () =>
      new PlaceRelaySealBroken({
        message:
          "A launch this place kept could not be opened with its credential.",
      }),
  })
