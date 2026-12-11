import type {
  ExecutionDestinationDecision,
  ExecutionDestinationPolicy,
  ExecutionInternalDestinationGrant,
  ExecutionPeerValidation,
  ExecutionSemanticEgressReceipt,
} from "@outer/gate/contracts/execution-egress"
import {
  ExecutionSemanticEgressReceiptSchema,
  EXECUTION_EGRESS_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-egress"
import { Cause, Context, Data, Effect, Layer, Option, Schema } from "effect"
import {
  PolicyHttpClient,
  type PolicyHttpClientError,
  type PolicyHttpHop,
  type PolicyHttpRequest,
  type PolicyHttpRequestLimits,
  type PolicyHttpResponse,
} from "#outer/egress/policy-http-client"
import { SemanticEgressRepository } from "#outer/egress/semantic-egress-repository"

export type HostHttpFetchRequest = {
  readonly taskId?: string
  readonly attemptId: string
  readonly cellId: string
  readonly egressAttemptId: string
  readonly url: string
  readonly method: string
  readonly headers?: Readonly<Record<string, string>>
  /** Populated only by an enrolled host credential authority. */
  readonly credentialHeaders?: Readonly<Record<string, string>>
  readonly credentialed?: boolean
  readonly body?: Uint8Array
  readonly policy: ExecutionDestinationPolicy
  readonly internalGrant?: ExecutionInternalDestinationGrant | null
  /** Host-authority-only additional upstream TLS trust; never cell-supplied. */
  readonly upstreamTrust?: PolicyHttpRequest["upstreamTrust"]
  readonly credentialSlotIds?: ReadonlyArray<string>
  readonly credentialGrantIds?: ReadonlyArray<string>
  readonly enforcement: "cooperative" | "enforced"
  readonly limits: PolicyHttpRequestLimits
  readonly allowCompressedResponse?: boolean
  readonly signal?: AbortSignal
}

type HostHttpFetchResult = PolicyHttpResponse & {
  readonly receiptIds: ReadonlyArray<string>
}

export class HostHttpFetchError extends Data.TaggedError("HostHttpFetchError")<{
  readonly code: PolicyHttpClientError["code"] | "receipt_failed"
  readonly message: string
  readonly receiptIds: ReadonlyArray<string>
  readonly cause?: unknown
}> {}

type HostHttpFetchApi = {
  readonly fetch: (
    input: HostHttpFetchRequest,
  ) => Effect.Effect<HostHttpFetchResult, HostHttpFetchError>
}

export class HostHttpFetch extends Context.Service<
  HostHttpFetch,
  HostHttpFetchApi
>()("@outer/distro/HostHttpFetch") {}

const decodeReceipt = Schema.decodeUnknownSync(
  ExecutionSemanticEgressReceiptSchema,
  { onExcessProperty: "error" },
)

function failureClass(
  code: PolicyHttpClientError["code"],
): ExecutionSemanticEgressReceipt["failureClass"] {
  switch (code) {
    case "cancelled":
      return "cancelled"
    case "destination_denied":
    case "redirect_denied":
      return "policy_refusal"
    case "limit_exceeded":
      return "limit_failure"
    case "peer_refused":
      return "peer_validation_failure"
    case "content_encoding_denied":
    case "invalid_request":
      return "protocol_failure"
    case "transport_failed":
      return "connection_failure"
    case "authority_failed":
      return "unknown"
  }
  return code satisfies never
}

function outcomeFor(
  code: PolicyHttpClientError["code"],
): ExecutionSemanticEgressReceipt["outcome"] {
  switch (code) {
    case "cancelled":
      return "cancelled"
    case "destination_denied":
    case "redirect_denied":
      return "denied_before_connect"
    case "limit_exceeded":
      return "limit_exceeded"
    case "peer_refused":
      return "peer_refused"
    case "authority_failed":
      return "outcome_unknown"
    default:
      return "transport_failed"
  }
}

function receipt(input: {
  readonly request: HostHttpFetchRequest
  readonly decision: ExecutionDestinationDecision
  readonly peerValidation: ExecutionPeerValidation | null
  readonly redirectAncestry: ReadonlyArray<string>
  readonly observed: {
    readonly requestBytes: number
    readonly responseBytes: number
    readonly durationMilliseconds: number
  }
  readonly outcome: ExecutionSemanticEgressReceipt["outcome"]
  readonly failureClass: ExecutionSemanticEgressReceipt["failureClass"]
  readonly completedAt: string
}) {
  return decodeReceipt({
    schemaVersion: EXECUTION_EGRESS_SCHEMA_VERSION,
    receiptId: `egress-receipt:${input.decision.decisionId}`,
    egressAttemptId: input.decision.egressAttemptId,
    attemptId: input.request.attemptId,
    cellId: input.request.cellId,
    preconnectDecision: input.decision,
    peerValidation: input.peerValidation,
    credentialSlotIds: [...(input.request.credentialSlotIds ?? [])],
    credentialGrantIds: [...(input.request.credentialGrantIds ?? [])],
    redirectAncestry: input.redirectAncestry,
    limits: input.request.limits,
    observed: input.observed,
    enforcement: input.request.enforcement,
    outcome: input.outcome,
    failureClass: input.failureClass,
    startedAt: input.decision.decidedAt,
    completedAt: input.completedAt,
  })
}

export const hostHttpFetchLayer = Layer.effect(
  HostHttpFetch,
  Effect.gen(function* () {
    const client = yield* PolicyHttpClient
    const repository = yield* SemanticEgressRepository
    return HostHttpFetch.of({
      fetch: (request) =>
        Effect.gen(function* () {
          const receiptIds: string[] = []
          const settledDecisionIds = new Set<string>()
          const redirectAncestry: string[] = []
          const recordReceipt = (
            semanticReceipt: ExecutionSemanticEgressReceipt,
          ) =>
            repository.recordReceipt(semanticReceipt).pipe(
              Effect.tap((persisted) =>
                Effect.sync(() => {
                  settledDecisionIds.add(
                    persisted.preconnectDecision.decisionId,
                  )
                  if (!receiptIds.includes(persisted.receiptId)) {
                    receiptIds.push(persisted.receiptId)
                  }
                }),
              ),
            )
          const onDecision = (decision: ExecutionDestinationDecision) =>
            Effect.runPromise(
              repository
                .recordDecision({
                  attemptId: request.attemptId,
                  cellId: request.cellId,
                  decision,
                })
                .pipe(
                  Effect.flatMap((persisted) => {
                    redirectAncestry.push(persisted.destination.redirectHopId)
                    return persisted.decision === "deny"
                      ? recordReceipt(
                          receipt({
                            request,
                            decision: persisted,
                            peerValidation: null,
                            redirectAncestry: [...redirectAncestry],
                            observed: {
                              requestBytes: 0,
                              responseBytes: 0,
                              durationMilliseconds: 0,
                            },
                            outcome: "denied_before_connect",
                            failureClass: "policy_refusal",
                            completedAt: persisted.decidedAt,
                          }),
                        )
                      : Effect.void
                  }),
                ),
            )
          const onHop = (hop: PolicyHttpHop) =>
            Effect.runPromise(
              recordReceipt(
                receipt({
                  request,
                  decision: hop.decision,
                  peerValidation: hop.peerValidation,
                  redirectAncestry: [...redirectAncestry],
                  observed: {
                    requestBytes: hop.requestBytes,
                    responseBytes: hop.responseBytes,
                    durationMilliseconds: hop.durationMilliseconds,
                  },
                  outcome: "completed",
                  failureClass: null,
                  completedAt: new Date().toISOString(),
                }),
              ).pipe(Effect.asVoid),
            )
          const exit = yield* client
            .request({
              ...request,
              egressAttemptId: request.egressAttemptId,
              onDecision,
              onHop,
            })
            .pipe(Effect.exit)
          if (exit._tag === "Success") {
            return { ...exit.value, receiptIds }
          }
          const cause = Option.getOrNull(Cause.findErrorOption(exit.cause))
          if (!cause || cause._tag !== "PolicyHttpClientError") {
            return yield* Effect.fail(
              new HostHttpFetchError({
                code: "receipt_failed",
                message: "Host HTTP authority failed without a safe result.",
                receiptIds,
                cause: exit.cause,
              }),
            )
          }
          const lastDecision = cause.decisions.at(-1)
          if (
            lastDecision &&
            !settledDecisionIds.has(lastDecision.decisionId)
          ) {
            const matchingPeer = cause.peerValidations.find(
              (validation) => validation.decisionId === lastDecision.decisionId,
            )
            const terminal = receipt({
              request,
              decision: lastDecision,
              peerValidation: matchingPeer ?? null,
              redirectAncestry: [...redirectAncestry],
              observed: {
                requestBytes: request.body?.byteLength ?? 0,
                responseBytes: 0,
                durationMilliseconds: Math.min(
                  request.limits.durationMilliseconds,
                  Math.max(0, Date.now() - Date.parse(lastDecision.decidedAt)),
                ),
              },
              outcome: outcomeFor(cause.code),
              failureClass: failureClass(cause.code),
              completedAt: new Date().toISOString(),
            })
            yield* recordReceipt(terminal).pipe(
              Effect.mapError(
                (receiptCause) =>
                  new HostHttpFetchError({
                    code: "receipt_failed",
                    message:
                      "Host HTTP terminal evidence could not be committed.",
                    receiptIds,
                    cause: receiptCause,
                  }),
              ),
            )
          }
          return yield* Effect.fail(
            new HostHttpFetchError({
              code: cause.code,
              message: cause.message,
              receiptIds,
            }),
          )
        }).pipe(
          Effect.mapError((cause) =>
            cause instanceof HostHttpFetchError
              ? cause
              : new HostHttpFetchError({
                  code: "receipt_failed",
                  message: "Host HTTP authority failed safely.",
                  receiptIds: [],
                  cause,
                }),
          ),
        ),
    })
  }),
)
