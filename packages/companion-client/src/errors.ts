import { OuterContractUpdateRequired } from "@outer/sdk/apps"
import { Data, Option, Predicate, Schema } from "effect"

const CompanionErrorRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
type CompanionErrorRecord = Schema.Schema.Type<
  typeof CompanionErrorRecordSchema
>

export const CompanionClientErrorCodeSchema = Schema.Literals([
  "offline_unreachable",
  "timeout_unknown_acceptance",
  "not_paired",
  "revoked",
  "scope_denied",
  "space_not_approved",
  "not_found_or_not_disclosed",
  "conflict_or_stale_precondition",
  "rate_limited",
  "schema_or_version_incompatible",
  "cursor_gap_requires_snapshot",
  "invalid_input",
  "server_unavailable",
  "internal_failure",
])
export type CompanionClientErrorCode = Schema.Schema.Type<
  typeof CompanionClientErrorCodeSchema
>

export const CompanionClientErrorSchema = Schema.Struct({
  _tag: Schema.Literal("CompanionClientError"),
  code: CompanionClientErrorCodeSchema,
  message: Schema.String,
  requestId: Schema.optional(Schema.String),
  retryAfterMs: Schema.optional(
    Schema.Number.check(
      Schema.isFinite(),
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(0),
    ),
  ),
})

const SAFE_MESSAGES = {
  offline_unreachable: "Outer is currently unreachable.",
  timeout_unknown_acceptance:
    "The request timed out and may already have been accepted.",
  not_paired: "This companion is not paired with Outer.",
  revoked: "This companion connection has been revoked.",
  scope_denied: "This companion is not authorized for that action.",
  space_not_approved: "That Space is not approved for this companion.",
  not_found_or_not_disclosed: "The requested item is unavailable.",
  conflict_or_stale_precondition:
    "The request conflicts with newer authoritative state.",
  rate_limited: "Outer is temporarily limiting requests.",
  schema_or_version_incompatible:
    "This companion and Outer use incompatible contract versions.",
  cursor_gap_requires_snapshot:
    "Live activity must be reconciled from a fresh snapshot.",
  invalid_input: "The request input is invalid.",
  server_unavailable: "Outer is not ready to serve this request.",
  internal_failure: "Outer could not complete the request.",
} as const satisfies Record<CompanionClientErrorCode, string>

export class CompanionClientError extends Data.TaggedError(
  "CompanionClientError",
)<{
  readonly code: CompanionClientErrorCode
  readonly message: string
  readonly requestId?: string
  readonly retryAfterMs?: number
}> {}

export type CompanionErrorClassificationContext = {
  readonly acceptanceMayBeUnknown?: boolean
  readonly fallbackCode?: CompanionClientErrorCode
}
type CompanionErrorOptions = {
  requestId?: string
  retryAfterMs?: number
}

const CompanionErrorCauseSchema = Schema.Unknown
type CompanionErrorCause = Schema.Schema.Type<typeof CompanionErrorCauseSchema>

function errorRecord(error: CompanionErrorCause): CompanionErrorRecord | null {
  return Option.getOrNull(
    Schema.decodeUnknownOption(CompanionErrorRecordSchema)(error),
  )
}

function safeRequestId(record: CompanionErrorRecord | null) {
  const value = record?.requestId ?? record?.requestID
  return Predicate.isString(value) && /^[A-Za-z0-9._:-]{1,128}$/.test(value)
    ? value
    : undefined
}

function safeRetryAfterMs(record: CompanionErrorRecord | null) {
  const value = record?.retryAfterMs
  return Predicate.isNumber(value) && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined
}

function statusCode(record: CompanionErrorRecord | null) {
  const value = record?.status ?? record?.statusCode
  return Predicate.isNumber(value) && Number.isSafeInteger(value)
    ? value
    : undefined
}

function errorName(
  error: CompanionErrorCause,
  record: CompanionErrorRecord | null,
) {
  if (Predicate.isError(error)) return error.name
  return Predicate.isString(record?.name) ? record.name : ""
}

function errorMessage(
  error: CompanionErrorCause,
  record: CompanionErrorRecord | null,
) {
  if (Predicate.isError(error)) return error.message.toLowerCase()
  return Predicate.isString(record?.message) ? record.message.toLowerCase() : ""
}

function pointerCode(record: CompanionErrorRecord | null) {
  return Predicate.isString(record?.code) &&
    record.name === "GatewayPointerRemoteError"
    ? record.code
    : undefined
}

const AUTH_REVOCATION_CODES = new Set([
  "revoked",
  "expired",
  "authentication_revoked",
  "device_key_revoked",
  "fleet_authority_revoked",
  "credential_revoked",
])

const PRE_DELIVERY_ENDPOINT_CODES = new Set([
  "no_available_entry",
  "pinned_entry_unavailable",
  "required_entry_unavailable",
])

function unwrapError(error: CompanionErrorCause): CompanionErrorCause {
  let current: CompanionErrorCause = error
  for (let depth = 0; depth < 4; depth += 1) {
    const record = errorRecord(current)
    const name = errorName(current, record)
    if (
      (name === "UnknownError" || name === "FiberFailure") &&
      record !== null &&
      "cause" in record &&
      record.cause !== undefined &&
      record.cause !== current
    ) {
      current = record.cause
      continue
    }
    break
  }
  return current
}

function classifyCode(
  rawError: CompanionErrorCause,
  context: CompanionErrorClassificationContext,
): CompanionClientErrorCode {
  const error = unwrapError(rawError)
  if (error instanceof OuterContractUpdateRequired)
    return "schema_or_version_incompatible"
  const record = errorRecord(error)
  const status = statusCode(record)
  const name = errorName(error, record)
  const message = errorMessage(error, record)
  const structuredCode =
    record !== null && typeof record.code === "string"
      ? record.code.toLowerCase()
      : undefined
  const gatewayPointerCode = pointerCode(record)

  if (name === "AbortError" || name === "OuterAppSocketCallTimedOut")
    return "timeout_unknown_acceptance"
  if (name === "OuterTaskCommandBuildError")
    return "conflict_or_stale_precondition"
  if (name === "SchemaError") return "invalid_input"
  if (
    name === "FleetEndpointResolutionError" ||
    (structuredCode !== undefined &&
      PRE_DELIVERY_ENDPOINT_CODES.has(structuredCode))
  ) {
    return "offline_unreachable"
  }
  if (
    name === "OuterFleetTransportError" &&
    structuredCode !== undefined &&
    AUTH_REVOCATION_CODES.has(structuredCode)
  ) {
    return "revoked"
  }
  if (gatewayPointerCode === "gateway_remote_pointer_token_missing") {
    return "not_paired"
  }
  if (gatewayPointerCode === "gateway_remote_pointer_document_invalid") {
    return "schema_or_version_incompatible"
  }
  if (gatewayPointerCode === "gateway_pointer_stale") {
    return "server_unavailable"
  }
  if (gatewayPointerCode === "gateway_remote_pointer_fetch_unavailable") {
    return "offline_unreachable"
  }

  if (
    structuredCode !== undefined &&
    AUTH_REVOCATION_CODES.has(structuredCode) &&
    (status === undefined || status === 401 || status === 403)
  ) {
    return "revoked"
  }
  if (
    message.includes("revoked") &&
    (status === undefined || status === 401 || status === 403)
  ) {
    return "revoked"
  }
  if (status === 401) return "not_paired"
  if (status === 404) return "not_found_or_not_disclosed"
  if (status === 408) return "timeout_unknown_acceptance"
  if (status === 409 || status === 412) {
    return "conflict_or_stale_precondition"
  }
  if (status === 422 || status === 400) return "invalid_input"
  if (status === 429) return "rate_limited"
  if (status !== undefined && status >= 500) return "server_unavailable"

  if (message.includes("space") && message.includes("approved")) {
    return "space_not_approved"
  }
  if (status === 403 || message.includes("scope")) return "scope_denied"
  if (gatewayPointerCode === "gateway_remote_pointer_http_failed") {
    return "offline_unreachable"
  }
  if (message.includes("not paired") || message.includes("credential")) {
    return "not_paired"
  }
  if (message.includes("cursor") && message.includes("gap")) {
    return "cursor_gap_requires_snapshot"
  }
  if (
    message.includes("schema") ||
    message.includes("version") ||
    message.includes("response was invalid")
  ) {
    return "schema_or_version_incompatible"
  }
  if (message.includes("rate") && message.includes("limit")) {
    return "rate_limited"
  }
  if (message.includes("timeout") || context.acceptanceMayBeUnknown) {
    return "timeout_unknown_acceptance"
  }
  if (
    message.includes("fetch failed") ||
    message.includes("network") ||
    message.includes("unreachable") ||
    message.includes("connection refused")
  ) {
    return "offline_unreachable"
  }
  if (message.includes("invalid") || name === "ParseError") {
    return "invalid_input"
  }
  return context.fallbackCode ?? "internal_failure"
}

export function companionClientError(
  code: CompanionClientErrorCode,
  options: {
    readonly requestId?: string
    readonly retryAfterMs?: number
  } = {},
) {
  const errorOptions = {
    code,
    message: SAFE_MESSAGES[code],
  }
  if (options.requestId)
    Object.assign(errorOptions, { requestId: options.requestId })
  if (options.retryAfterMs !== undefined) {
    Object.assign(errorOptions, { retryAfterMs: options.retryAfterMs })
  }
  return new CompanionClientError(errorOptions)
}

export function classifyCompanionClientError(
  error: CompanionErrorCause,
  context: CompanionErrorClassificationContext = {},
): CompanionClientError {
  if (error instanceof CompanionClientError) return error
  const record = errorRecord(error)
  const requestId = safeRequestId(record)
  const retryAfterMs = safeRetryAfterMs(record)
  const options: CompanionErrorOptions = {}
  if (requestId) Object.assign(options, { requestId })
  if (retryAfterMs !== undefined) Object.assign(options, { retryAfterMs })
  return companionClientError(classifyCode(error, context), options)
}
