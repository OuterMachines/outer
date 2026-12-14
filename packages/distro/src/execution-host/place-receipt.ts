import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { leadDigest } from "@outer/gate/contracts/lead"
import { PlaceCallResultSchema } from "@outer/gate/contracts/place-call"
import type {
  PlacePeerAction,
  PlacePeerReply,
} from "@outer/gate/contracts/place-peer"
import {
  RecipientEnvelopeParametersSchema,
  RecipientEnvelopeCiphertextSchema,
} from "@outer/gate/contracts/recipient-envelope"
import type { PlaceCallResult } from "@outer/services/place"
import { and, eq, isNull } from "drizzle-orm"
import { Clock, Context, Effect, Schema } from "effect"
import type { ComputerKeyApi } from "#outer/computers/computer-key"
import {
  openForRecipient,
  sealForRecipient,
} from "#outer/crypto/recipient-sealed-envelope"
import { outerHostedPlaceReceipts as receipts } from "#outer/database/joined-place-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"

export const ReceiptAttempt = Context.Reference<string | undefined>(
  "outer/ReceiptAttempt",
  { defaultValue: () => undefined },
)

type Call = Extract<PlacePeerAction, { kind: "call" }>
type Scope = {
  readonly personId: string
  readonly taskId: string
  readonly placeId: string
  readonly fromComputer: string
}
const binding = (scope: Scope, computer: string) => [
  scope.personId,
  scope.taskId,
  scope.placeId,
  scope.fromComputer,
  computer,
]
export function placeReceiptId(
  scope: Scope,
  computer: string,
  action: Pick<Call, "operation" | "toolCallId">,
  attemptId: string,
) {
  const offset =
    action.operation.kind === "file.write" ? action.operation.offset : undefined
  return leadDigest(
    JSON.stringify([
      ...binding(scope, computer),
      attemptId,
      action.toolCallId,
      action.operation.kind,
      offset,
    ]),
  )
}
export const samePlaceCaller = (scope: Scope, caller: Scope) =>
  scope.personId === caller.personId &&
  scope.taskId === caller.taskId &&
  scope.placeId === caller.placeId &&
  scope.fromComputer === caller.fromComputer
const resultSchema = Schema.fromJsonString(PlaceCallResultSchema)
const envelopes = Schema.fromJsonString(
  Schema.NonEmptyArray(
    Schema.Struct({
      parameters: RecipientEnvelopeParametersSchema,
      ciphertext: RecipientEnvelopeCiphertextSchema,
    }),
  ),
)
const encoder = new TextEncoder()
const keyDerivationInfo = encoder.encode("outer.place-receipt.v1")
const bindingBytes = (id: string, index: number, count: number) =>
  encoder.encode(JSON.stringify([id, index, count]))
const chunkBytes = 24 * 1024
const refused = (message: string) =>
  ({ kind: "refused", message }) satisfies PlacePeerReply
const uncertain = {
  kind: "answered",
  result: {
    ok: false,
    code: "interrupted",
    message:
      "Needs review. This computer admitted the operation but cannot confirm its result. It will not run it again.",
  },
} satisfies PlacePeerReply

export function placeReceipts(
  database: SqliteGatewayDatabaseService,
  keys: ComputerKeyApi,
  computer: string,
) {
  const bound = (scope: Scope, id: string) =>
    and(
      eq(receipts.id, id),
      eq(receipts.personId, scope.personId),
      eq(receipts.origin, scope.fromComputer),
      eq(receipts.taskId, scope.taskId),
      eq(receipts.placeId, scope.placeId),
    )
  const closedId = (scope: Scope) =>
    leadDigest(JSON.stringify([...binding(scope, computer), "closed"]))
  const begin = (
    scope: Scope,
    id: string,
    attemptId: string,
    requestDigest: string,
    admittedAt: number,
  ) =>
    database.db
      .insert(receipts)
      .values({
        id,
        personId: scope.personId,
        origin: scope.fromComputer,
        taskId: scope.taskId,
        placeId: scope.placeId,
        attemptId,
        requestDigest,
        admittedAt,
      })
      .onConflictDoNothing()
      .returning({ id: receipts.id })
      .get()

  const replay = (
    scope: Scope,
    id: string,
    digest?: string,
  ): Effect.Effect<PlacePeerReply> =>
    Effect.gen(function* () {
      const row = yield* database.db
        .select()
        .from(receipts)
        .where(bound(scope, id))
        .get()
      if (!row || row.id === closedId(scope))
        return refused("This computer holds no such operation for this Task.")
      if (digest !== undefined && digest !== row.requestDigest)
        return refused("The recorded operation has different input.")
      if (row.resultJson === null) return uncertain
      const sealed = yield* Schema.decodeUnknownEffect(envelopes)(
        row.resultJson,
      )
      const key = yield* keys.recipientKeyPair()
      const chunks = yield* Effect.forEach(sealed, (part, index) =>
        openForRecipient({
          ...part,
          privateKey: key.privateKey,
          keyDerivationInfo,
          authenticatedData: bindingBytes(id, index, sealed.length),
        }),
      )
      const result = yield* Schema.decodeUnknownEffect(resultSchema)(
        new TextDecoder().decode(Buffer.concat(chunks)),
      )
      return { kind: "answered" as const, result }
    }).pipe(Effect.orElseSucceed(() => uncertain))

  const startedCommand = (scope: Scope, id: string) =>
    Effect.gen(function* () {
      const reply = yield* replay(scope, id)
      if (
        reply.kind !== "answered" ||
        !reply.result.ok ||
        reply.result.answer.kind !== "process.start"
      )
        return undefined
      const row = yield* database.db
        .select({ attemptId: receipts.attemptId })
        .from(receipts)
        .where(bound(scope, id))
        .get()
      if (!row) return undefined
      return {
        processId: reply.result.answer.processId,
        attemptId: row.attemptId,
        matches: (toolCallId: string | null) =>
          toolCallId !== null &&
          placeReceiptId(
            scope,
            computer,
            { toolCallId, operation: { kind: "process.start" } },
            row.attemptId,
          ) === id,
      }
    }).pipe(Effect.orElseSucceed(() => undefined))

  const complete = (scope: Scope, id: string, result: PlaceCallResult) =>
    Effect.gen(function* () {
      const key = yield* keys.recipientKeyPair()
      const bytes = encoder.encode(
        yield* Schema.encodeEffect(resultSchema)(result),
      )
      const count = Math.ceil(bytes.length / chunkBytes)
      const parts = yield* Effect.forEach(
        Array.from({ length: count }, (_, i) => i),
        (index) =>
          sealForRecipient({
            recipientKey: key.publicKey,
            plaintext: bytes.subarray(
              index * chunkBytes,
              (index + 1) * chunkBytes,
            ),
            keyDerivationInfo,
            authenticatedData: () => bindingBytes(id, index, count),
          }),
      )
      const completedAt = yield* Clock.currentTimeMillis
      yield* database.db
        .update(receipts)
        .set({ completedAt, resultJson: JSON.stringify(parts) })
        .where(and(bound(scope, id), isNull(receipts.completedAt)))
        .run()
      return result
    }).pipe(Effect.orElseSucceed(() => uncertain.result))

  const closed = (scope: Scope) =>
    database.db
      .select({ id: receipts.id })
      .from(receipts)
      .where(bound(scope, closedId(scope)))
      .get()
      .pipe(
        Effect.map((row) => row !== undefined),
        Effect.orElseSucceed(() => true),
      )
  const admit = (scope: Scope, action: Call, attemptId: string, at: number) => {
    const id = placeReceiptId(scope, computer, action, attemptId)
    const digest = leadDigest(JSON.stringify(action.operation))
    return withSqliteTransaction(
      Effect.gen(function* () {
        if (yield* closed(scope))
          return {
            kind: "stop" as const,
            reply: refused("This Task already closed its place."),
          }
        const admitted = yield* begin(scope, id, attemptId, digest, at)
        return admitted === undefined
          ? { kind: "duplicate" as const, id, digest }
          : { kind: "new" as const, id, digest }
      }),
      database,
    ).pipe(
      Effect.orElseSucceed(() => ({
        kind: "stop" as const,
        reply: refused(
          "This computer could not save the operation, so nothing ran.",
        ),
      })),
    )
  }
  const close = (scope: Scope, at: number) =>
    begin(scope, closedId(scope), "closed", "closed", at).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    )
  return { admit, close, closed, complete, replay, startedCommand }
}
