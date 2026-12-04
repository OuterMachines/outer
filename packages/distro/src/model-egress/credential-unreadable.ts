import type {
  RunnerError,
  RunnerHostRpcStreamEvent,
} from "@outer/invocation-runtime-protocol"
import { classifySchedulerFailure } from "@outer/settlement"
import { Predicate, Schema } from "effect"

export const MODEL_CREDENTIAL_UNREADABLE = "model_credential_unreadable"

export const SIGN_IN_UNREADABLE = classifySchedulerFailure({
  kind: "authority_denial",
})

const BRIEFLY_UNREADABLE: ReadonlySet<string> = new Set([
  "model_egress_credential_unavailable",
  "model_egress_credential_refresh_failed",
  "harness_egress_credential_unavailable",
  "harness_egress_credential_missing",
])

const MODEL_CREDENTIAL_RETRY_MS: ReadonlyArray<number> = [2_000, 5_000, 15_000]

const SIGN_IN_UNREADABLE_PATIENCE_MS = MODEL_CREDENTIAL_RETRY_MS.reduce(
  (total, waitMs) => total + waitMs,
  0,
)

export type SignInWatch = { unreadableSince: number | undefined }

export function signInUnreadableTooLong(
  watch: SignInWatch,
  input: {
    readonly unreadable: boolean
    readonly readable: boolean
    readonly now: number
  },
) {
  if (input.readable) watch.unreadableSince = undefined
  if (!input.unreadable) return false
  watch.unreadableSince ??= input.now
  return input.now - watch.unreadableSince >= SIGN_IN_UNREADABLE_PATIENCE_MS
}

const SIGN_IN_REFUSED = "model_egress_sign_in_refused"

export function refusedForGood(error: RunnerError): RunnerError {
  return {
    ...error,
    retryable: false,
    details: { ...error.details, transportCode: SIGN_IN_REFUSED },
  }
}

export function modelStreamRefusedForGood(
  event: RunnerHostRpcStreamEvent["event"],
): RunnerHostRpcStreamEvent["event"] {
  return isFailedModelStream(event)
    ? {
        ...event,
        error: { ...event.error, code: SIGN_IN_REFUSED, retryable: false },
      }
    : event
}

export function credentialBrieflyUnreadable(error: RunnerError) {
  if (error.retryable !== true) return false
  const code = error.details?.transportCode ?? error.details?.refusal
  return Predicate.isString(code) && BRIEFLY_UNREADABLE.has(code)
}

const FailedModelStreamSchema = Schema.Struct({
  type: Schema.Literal("failed"),
  error: Schema.Struct({
    code: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean,
  }),
})

const isFailedModelStream = Schema.is(FailedModelStreamSchema)

const isOpenedModelStream = Schema.is(
  Schema.Struct({ type: Schema.Literal("opened") }),
)

export function modelStreamOpened(event: RunnerHostRpcStreamEvent["event"]) {
  return isOpenedModelStream(event)
}

export function modelStreamSignInUnreadable(
  event: RunnerHostRpcStreamEvent["event"],
) {
  return isFailedModelStream(event) &&
    event.error.retryable &&
    BRIEFLY_UNREADABLE.has(event.error.code)
    ? event.error.message
    : undefined
}

export function credentialCause(error: RunnerError) {
  const detail = error.details?.cause
  const message = error.message.replace(/\.$/u, "")
  return Predicate.isString(detail) && detail !== "typed failure"
    ? `${message}: ${detail}`
    : `${message}.`
}

export function credentialWasUnreadable(result: {
  readonly diagnostics?: ReadonlyArray<{ readonly code: string }>
}) {
  return (
    result.diagnostics?.some(
      (diagnostic) => diagnostic.code === MODEL_CREDENTIAL_UNREADABLE,
    ) === true
  )
}

export function credentialUnreadableCause(result: {
  readonly summary: string
  readonly diagnostics?: ReadonlyArray<{
    readonly code: string
    readonly summary: string
  }>
}) {
  return (
    result.diagnostics?.find(
      (diagnostic) => diagnostic.code === MODEL_CREDENTIAL_UNREADABLE,
    )?.summary ?? result.summary
  )
}

const CREDENTIAL_MISSES_KEPT_MS = 10 * 60 * 1_000

export type CredentialMisses = Map<
  string,
  { readonly misses: number; readonly at: number }
>

type CredentialRetry =
  | { readonly kind: "again"; readonly retry: number; readonly waitMs: number }
  | { readonly kind: "gave_up"; readonly tries: number }

export function nextCredentialRetry(input: {
  readonly misses: CredentialMisses
  readonly taskId: string
  readonly now: number
}): CredentialRetry {
  for (const [taskId, missed] of input.misses)
    if (input.now - missed.at > CREDENTIAL_MISSES_KEPT_MS)
      input.misses.delete(taskId)
  const misses = input.misses.get(input.taskId)?.misses ?? 0
  const waitMs = MODEL_CREDENTIAL_RETRY_MS[misses]
  if (waitMs === undefined) {
    input.misses.delete(input.taskId)
    return { kind: "gave_up", tries: misses + 1 }
  }
  input.misses.set(input.taskId, { misses: misses + 1, at: input.now })
  return { kind: "again", retry: misses + 1, waitMs }
}

export function credentialRetryReason(input: {
  readonly cause: string
  readonly retry: number
  readonly waitMs: number
}) {
  return `This Task's model sign-in could not be read on this computer just now (${input.cause}), so it starts again in ${Math.round(input.waitMs / 1_000)} s (retry ${input.retry} of ${MODEL_CREDENTIAL_RETRY_MS.length}).`
}

export function credentialLostMidTurnSummary(cause: string) {
  return `This Task's model sign-in could not be read on this computer in the middle of its turn, so the turn stopped: ${cause}`
}

export function credentialGaveUpSummary(input: {
  readonly cause: string
  readonly tries: number
}) {
  return `This Task's model sign-in could not be read on this computer after ${input.tries} tries, so the Task stopped: ${input.cause}`
}
