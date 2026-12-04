import {
  type ExecutionDestinationDecision,
  ExecutionDestinationDecisionSchema,
  type ExecutionSemanticEgressReceipt,
  ExecutionSemanticEgressReceiptSchema,
} from "@outer/gate/contracts/execution-egress"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, asc, eq } from "drizzle-orm"
import { Context, Data, Effect, Layer, Schema } from "effect"
import {
  outerExecutionEgressDecisions,
  outerExecutionEgressReceipts,
} from "#outer/database/ambient-execution-schema"

export class SemanticEgressRepositoryError extends Data.TaggedError(
  "SemanticEgressRepositoryError",
)<{
  readonly code:
    | "conflict"
    | "invalid_decision"
    | "invalid_receipt"
    | "io"
    | "missing_decision"
  readonly message: string
  readonly cause?: unknown
}> {}

type RecordExecutionDestinationDecisionInput = {
  readonly attemptId: string
  readonly cellId: string
  readonly decision: ExecutionDestinationDecision
}

type SemanticEgressRepositoryApi = {
  readonly recordDecision: (
    input: RecordExecutionDestinationDecisionInput,
  ) => Effect.Effect<
    ExecutionDestinationDecision,
    SemanticEgressRepositoryError
  >
  readonly recordReceipt: (
    receipt: ExecutionSemanticEgressReceipt,
  ) => Effect.Effect<
    ExecutionSemanticEgressReceipt,
    SemanticEgressRepositoryError
  >
  readonly getReceiptForEgressAttempt: (
    egressAttemptId: string,
  ) => Effect.Effect<
    ExecutionSemanticEgressReceipt | null,
    SemanticEgressRepositoryError
  >
  readonly listReceiptsForAttempt: (
    attemptId: string,
  ) => Effect.Effect<
    ReadonlyArray<ExecutionSemanticEgressReceipt>,
    SemanticEgressRepositoryError
  >
}

export class SemanticEgressRepository extends Context.Service<
  SemanticEgressRepository,
  SemanticEgressRepositoryApi
>()("@outer/distro/SemanticEgressRepository") {}

const decodeDecision = Schema.decodeUnknownSync(
  ExecutionDestinationDecisionSchema,
  { onExcessProperty: "error" },
)
const decodeReceipt = Schema.decodeUnknownSync(
  ExecutionSemanticEgressReceiptSchema,
  { onExcessProperty: "error" },
)

function repositoryError(
  code: SemanticEgressRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new SemanticEgressRepositoryError({
    code,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

function decodeStoredReceipt(recordJson: string) {
  return Effect.try({
    try: () => decodeReceipt(JSON.parse(recordJson)),
    catch: (cause) =>
      repositoryError(
        "invalid_receipt",
        "Stored semantic egress receipt is malformed.",
        cause,
      ),
  })
}

export const semanticEgressRepositoryLayer = Layer.effect(
  SemanticEgressRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase

    const recordDecision: SemanticEgressRepositoryApi["recordDecision"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const decision = yield* Effect.try({
          try: () => decodeDecision(input.decision),
          catch: (cause) =>
            repositoryError(
              "invalid_decision",
              "Execution destination decision was refused.",
              cause,
            ),
        })
        const recordJson = JSON.stringify(decision)
        const existing = yield* database.db
          .select({
            attemptId: outerExecutionEgressDecisions.attemptId,
            cellId: outerExecutionEgressDecisions.cellId,
            recordJson: outerExecutionEgressDecisions.recordJson,
          })
          .from(outerExecutionEgressDecisions)
          .where(
            eq(
              outerExecutionEgressDecisions.egressAttemptId,
              decision.egressAttemptId,
            ),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "io",
                "Execution destination decision lookup failed.",
                cause,
              ),
            ),
          )
        if (existing) {
          if (
            existing.attemptId === input.attemptId &&
            existing.cellId === input.cellId &&
            existing.recordJson === recordJson
          ) {
            return decision
          }
          return yield* Effect.fail(
            repositoryError(
              "conflict",
              `Execution egress attempt ${decision.egressAttemptId} already has different durable authority.`,
            ),
          )
        }
        yield* database.db
          .insert(outerExecutionEgressDecisions)
          .values({
            decisionId: decision.decisionId,
            egressAttemptId: decision.egressAttemptId,
            attemptId: input.attemptId,
            cellId: input.cellId,
            policyId: decision.policyId,
            policyVersion: decision.policyVersion,
            decision: decision.decision,
            recordJson,
            decidedAt: decision.decidedAt,
          })
          .run()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "conflict",
                "Execution destination decision could not be persisted.",
                cause,
              ),
            ),
          )
        return decision
      })

    const recordReceipt: SemanticEgressRepositoryApi["recordReceipt"] = (
      input,
    ) =>
      Effect.gen(function* () {
        const receipt = yield* Effect.try({
          try: () => decodeReceipt(input),
          catch: (cause) =>
            repositoryError(
              "invalid_receipt",
              "Semantic egress receipt was refused.",
              cause,
            ),
        })
        const recordJson = JSON.stringify(receipt)
        const existing = yield* database.db
          .select({ recordJson: outerExecutionEgressReceipts.recordJson })
          .from(outerExecutionEgressReceipts)
          .where(
            eq(
              outerExecutionEgressReceipts.egressAttemptId,
              receipt.egressAttemptId,
            ),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "io",
                "Semantic egress receipt lookup failed.",
                cause,
              ),
            ),
          )
        if (existing) {
          if (existing.recordJson === recordJson) return receipt
          return yield* Effect.fail(
            repositoryError(
              "conflict",
              `Execution egress attempt ${receipt.egressAttemptId} already has a different terminal receipt.`,
            ),
          )
        }
        const decisionRow = yield* database.db
          .select({
            attemptId: outerExecutionEgressDecisions.attemptId,
            cellId: outerExecutionEgressDecisions.cellId,
            recordJson: outerExecutionEgressDecisions.recordJson,
          })
          .from(outerExecutionEgressDecisions)
          .where(
            and(
              eq(
                outerExecutionEgressDecisions.decisionId,
                receipt.preconnectDecision.decisionId,
              ),
              eq(
                outerExecutionEgressDecisions.egressAttemptId,
                receipt.egressAttemptId,
              ),
            ),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "io",
                "Semantic egress decision binding lookup failed.",
                cause,
              ),
            ),
          )
        if (!decisionRow) {
          return yield* Effect.fail(
            repositoryError(
              "missing_decision",
              "A semantic egress receipt cannot settle before its preconnect decision is durable.",
            ),
          )
        }
        if (
          decisionRow.attemptId !== receipt.attemptId ||
          decisionRow.cellId !== receipt.cellId ||
          decisionRow.recordJson !== JSON.stringify(receipt.preconnectDecision)
        ) {
          return yield* Effect.fail(
            repositoryError(
              "conflict",
              "Semantic egress receipt binding differs from its durable preconnect authority.",
            ),
          )
        }
        yield* database.db
          .insert(outerExecutionEgressReceipts)
          .values({
            receiptId: receipt.receiptId,
            egressAttemptId: receipt.egressAttemptId,
            decisionId: receipt.preconnectDecision.decisionId,
            attemptId: receipt.attemptId,
            cellId: receipt.cellId,
            outcome: receipt.outcome,
            recordJson,
            completedAt: receipt.completedAt,
          })
          .run()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "conflict",
                "Semantic egress receipt could not be persisted.",
                cause,
              ),
            ),
          )
        return receipt
      })

    return SemanticEgressRepository.of({
      recordDecision,
      recordReceipt,
      getReceiptForEgressAttempt: (egressAttemptId) =>
        database.db
          .select({ recordJson: outerExecutionEgressReceipts.recordJson })
          .from(outerExecutionEgressReceipts)
          .where(
            eq(outerExecutionEgressReceipts.egressAttemptId, egressAttemptId),
          )
          .limit(1)
          .get()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "io",
                "Semantic egress receipt lookup failed.",
                cause,
              ),
            ),
            Effect.flatMap((row) =>
              row ? decodeStoredReceipt(row.recordJson) : Effect.succeed(null),
            ),
          ),
      listReceiptsForAttempt: (attemptId) =>
        database.db
          .select({ recordJson: outerExecutionEgressReceipts.recordJson })
          .from(outerExecutionEgressReceipts)
          .where(eq(outerExecutionEgressReceipts.attemptId, attemptId))
          .orderBy(asc(outerExecutionEgressReceipts.completedAt))
          .all()
          .pipe(
            Effect.mapError((cause) =>
              repositoryError(
                "io",
                "Semantic egress receipts could not be listed.",
                cause,
              ),
            ),
            Effect.flatMap((rows) =>
              Effect.forEach(rows, (row) =>
                decodeStoredReceipt(row.recordJson),
              ),
            ),
          ),
    })
  }),
)
