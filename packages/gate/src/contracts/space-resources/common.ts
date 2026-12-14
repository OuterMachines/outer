import { sha256 } from "@noble/hashes/sha2.js"
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema } from "effect"
import type {
  DeclaredJobPolicy,
  DeclaredJobRequest,
} from "#space-resources/jobs.js"

export const Id = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
  Schema.makeFilter((value) =>
    value.trim() === value && !value.includes("\0")
      ? undefined
      : "Expected a canonical identifier.",
  ),
)
export const Digest = Schema.String.check(
  Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
)
export const Size = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
export const Positive = Schema.Int.check(Schema.isGreaterThan(0))
export const Path = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4096),
  Schema.makeFilter((value) =>
    !/[\\\0]/u.test(value) &&
    value
      .split("/")
      .every((part) => part !== "" && part !== "." && part !== "..")
      ? undefined
      : "Expected a canonical relative path.",
  ),
)

export function sortedUnique(values: readonly string[]) {
  return values.every((value, i) => i === 0 || values[i - 1]! < value)
    ? undefined
    : "Values must be sorted and unique."
}
export const Actions = Schema.Array(Id).check(
  Schema.isMaxLength(256),
  Schema.makeFilter(sortedUnique),
)
type DigestInput =
  | DeclaredJobPolicy
  | DeclaredJobRequest
  | { readonly requestDigest: string; readonly key: string }

export function digest(domain: string, value: DigestInput) {
  return (
    "sha256:" +
    bytesToHex(sha256(utf8ToBytes(canonicalJson({ domain, value }))))
  )
}

const failureFields = {
  message: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2048)),
}
export const SpaceResourceFailureSchema = Schema.Union([
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literal("invalid_request"),
    next: Schema.Literal("correct"),
  }),
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literals([
      "not_found",
      "denied",
      "unsupported",
      "identity_mismatch",
      "canceled",
    ]),
    next: Schema.Literal("stop"),
  }),
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literal("unavailable"),
    next: Schema.Literal("wait"),
    retryAfterMs: Schema.optional(Positive),
    missingRequirement: Schema.optional(Id),
  }),
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literal("stale_revision"),
    next: Schema.Literal("refresh"),
  }),
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literals(["conflict", "needs_review"]),
    next: Schema.Literal("reconcile"),
    candidateStageId: Schema.optional(Id),
  }),
  Schema.TaggedStruct("SpaceResourceFailure", {
    ...failureFields,
    code: Schema.Literal("interrupted"),
    next: Schema.Literal("resume"),
  }),
])
export type SpaceResourceFailure = Schema.Schema.Type<
  typeof SpaceResourceFailureSchema
>
