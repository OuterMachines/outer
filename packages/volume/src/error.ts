import { Data, Schema } from "effect"
import { createHash } from "node:crypto"

export class VolumeError extends Data.TaggedError("VolumeError")<{
  readonly code:
    | "invalid"
    | "mismatch"
    | "missing"
    | "storage"
    | "unavailable"
    | "conflict"
    | "canceled"
    | "stale"
    | "denied"
    | "quota"
  readonly message: string
  readonly cause?: unknown
}> {}

export const invalid = (message = "Check the volume, path and range.") =>
  new VolumeError({ code: "invalid", message })
export const mismatch = (message = "The content did not match its digest.") =>
  new VolumeError({ code: "mismatch", message })
export const storageError = (cause: unknown) =>
  cause instanceof VolumeError
    ? cause
    : new VolumeError({
        code: "storage",
        message: "The volume store is unavailable.",
        cause,
      })
export const stale = () =>
  new VolumeError({
    code: "stale",
    message: "Reload the volume and its current writer.",
  })
export const missing = () =>
  new VolumeError({
    code: "missing",
    message: "The requested item is unavailable.",
  })
export const quota = () =>
  new VolumeError({
    code: "quota",
    message: "The volume requires more storage.",
  })
export const digestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
)
export const isDigest = Schema.is(digestSchema)
export const digest = (value: string | Uint8Array) =>
  "sha256:" + createHash("sha256").update(value).digest("hex")
