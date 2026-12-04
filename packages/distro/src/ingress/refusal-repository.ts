import {
  IngressRefusalSchema,
  IngressRefusalInputSchema,
  INGRESS_REFUSAL_SCHEMA_VERSION,
  type IngressRefusal,
  type IngressRefusalInput,
} from "@outer/gate/contracts/ingress-refusal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { asc, eq } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema } from "effect"
import { PlatformError } from "effect/PlatformError"
import { durableIdentityDigest, sha256Hex } from "#outer/crypto/hash"
import { outerIngressRefusals } from "#outer/database/ingress-refusal-schema"
import { withSqliteTransaction } from "#outer/database/sqlite-transaction"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import * as Crypto from "@outer/utils/crypto"

export class IngressRefusalRepositoryError extends Schema.TaggedError<IngressRefusalRepositoryError>()(
  "IngressRefusalRepositoryError",
  {
    code: Schema.Literals([
      "schema_refused",
      "refusal_conflict",
      "stored_refusal_invalid",
      "persistence_failure",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export type IngressRefusalRepositoryApi = {
  readonly recordRefusal: (
    input: IngressRefusalInput,
  ) => Effect.Effect<
    IngressRefusal,
    IngressRefusalRepositoryError | PlatformError,
    Crypto.Crypto
  >
  readonly getRefusal: (input: {
    readonly refusalId: string
  }) => Effect.Effect<IngressRefusal | null, IngressRefusalRepositoryError>
  readonly listArrivalRefusals: (input: {
    readonly arrivalId: string
  }) => Effect.Effect<
    ReadonlyArray<IngressRefusal>,
    IngressRefusalRepositoryError
  >
  readonly listAttemptRefusals: (input: {
    readonly attemptRef: string
  }) => Effect.Effect<
    ReadonlyArray<IngressRefusal>,
    IngressRefusalRepositoryError
  >
}

export class IngressRefusalRepository extends EffectContext.Service<
  IngressRefusalRepository,
  IngressRefusalRepositoryApi
>()("@outer/distro/IngressRefusalRepository") {}

const strictDecodeOptions = { onExcessProperty: "error" as const }

function makeIngressRefusalRepository(
  database: SqliteGatewayDatabaseService,
): IngressRefusalRepositoryApi {
  const db = database.db

  const getRefusal: IngressRefusalRepositoryApi["getRefusal"] = (input) =>
    db
      .select({ refusalJson: outerIngressRefusals.refusalJson })
      .from(outerIngressRefusals)
      .where(eq(outerIngressRefusals.refusalId, input.refusalId))
      .limit(1)
      .get()
      .pipe(
        Effect.flatMap((row) =>
          row ? decodeStoredRefusal(row.refusalJson) : Effect.succeed(null),
        ),
        Effect.mapError(mapPersistenceError("read an ingress refusal")),
      )

  const recordRefusal: IngressRefusalRepositoryApi["recordRefusal"] = (
    rawInput,
  ) =>
    Effect.gen(function* () {
      const input = yield* decodeInput(rawInput)
      const refusalDigest = yield* durableIdentityDigest(
        "outer.ingress.refusal.v1",
        refusalIdentity(input),
      )
      const refusalId = `ingress-refusal:sha256:${refusalDigest}`
      const contentFingerprint = `sha256:${yield* sha256Hex([
        canonicalJson(input),
      ])}`
      const refusal = yield* Schema.decodeUnknownEffect(IngressRefusalSchema)(
        {
          ...input,
          schemaVersion: INGRESS_REFUSAL_SCHEMA_VERSION,
          refusalId,
          contentFingerprint,
        },
        strictDecodeOptions,
      )

      return yield* withSqliteTransaction(
        Effect.gen(function* () {
          const existing = yield* db
            .select({
              contentFingerprint: outerIngressRefusals.contentFingerprint,
              refusalJson: outerIngressRefusals.refusalJson,
            })
            .from(outerIngressRefusals)
            .where(eq(outerIngressRefusals.refusalId, refusalId))
            .limit(1)
            .get()
          if (existing) {
            if (existing.contentFingerprint !== contentFingerprint) {
              return yield* repositoryError(
                "refusal_conflict",
                "The same refusal identity was replayed with divergent content.",
              )
            }
            return yield* decodeStoredRefusal(existing.refusalJson)
          }
          yield* db.insert(outerIngressRefusals).values({
            refusalId: refusal.refusalId,
            kind: refusal.kind,
            ownerPrincipalRef: ownerPrincipalRef(refusal),
            arrivalId:
              refusal.kind === "identity_conflict"
                ? refusal.existingArrivalId
                : null,
            attemptRef:
              refusal.kind === "authentication" ||
              refusal.kind === "schema" ||
              refusal.kind === "size"
                ? refusal.attemptRef
                : null,
            sourceInstanceRef:
              refusal.kind === "schema" ||
              refusal.kind === "size" ||
              refusal.kind === "identity_conflict"
                ? refusal.sourceInstanceRef
                : null,
            payloadDigest:
              refusal.kind === "schema" || refusal.kind === "size"
                ? refusal.payloadDigest
                : refusal.kind === "identity_conflict"
                  ? refusal.candidatePayloadDigest
                  : null,
            contentFingerprint: refusal.contentFingerprint,
            recordedAt: refusal.recordedAt,
            refusalJson: canonicalJson(refusal),
          })
          return refusal
        }),
        database,
      )
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof IngressRefusalRepositoryError ||
        cause instanceof PlatformError
          ? cause
          : repositoryError(
              "persistence_failure",
              "Failed to record an ingress refusal.",
              cause,
            ),
      ),
    )

  const listArrivalRefusals: IngressRefusalRepositoryApi["listArrivalRefusals"] =
    (input) =>
      db
        .select({ refusalJson: outerIngressRefusals.refusalJson })
        .from(outerIngressRefusals)
        .where(eq(outerIngressRefusals.arrivalId, input.arrivalId))
        .orderBy(asc(outerIngressRefusals.recordedAt))
        .all()
        .pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) => decodeStoredRefusal(row.refusalJson)),
          ),
          Effect.mapError(mapPersistenceError("list arrival refusals")),
        )

  const listAttemptRefusals: IngressRefusalRepositoryApi["listAttemptRefusals"] =
    (input) =>
      db
        .select({ refusalJson: outerIngressRefusals.refusalJson })
        .from(outerIngressRefusals)
        .where(eq(outerIngressRefusals.attemptRef, input.attemptRef))
        .orderBy(asc(outerIngressRefusals.recordedAt))
        .all()
        .pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(rows, (row) => decodeStoredRefusal(row.refusalJson)),
          ),
          Effect.mapError(mapPersistenceError("list pre-arrival refusals")),
        )

  return {
    recordRefusal,
    getRefusal,
    listArrivalRefusals,
    listAttemptRefusals,
  }
}

export const ingressRefusalRepositoryLayer = Layer.effect(
  IngressRefusalRepository,
  Effect.map(SqliteGatewayDatabase, makeIngressRefusalRepository),
)

function refusalIdentity(input: IngressRefusalInput): ReadonlyArray<string> {
  switch (input.kind) {
    case "authentication":
      return [input.kind, input.attemptRef]
    case "schema":
    case "size":
      return [
        input.kind,
        input.ownerPrincipalRef,
        input.sourceInstanceRef,
        input.source.surfaceFingerprint,
        input.source.event,
        input.attemptRef,
        input.payloadDigest,
      ]
    case "identity_conflict":
      return [
        input.kind,
        input.existingArrivalId,
        input.candidateContentFingerprint,
      ]
  }
  return input satisfies never
}

function ownerPrincipalRef(refusal: IngressRefusal): string | null {
  return refusal.kind === "authentication" ? null : refusal.ownerPrincipalRef
}

function decodeInput(
  value: IngressRefusalInput,
): Effect.Effect<IngressRefusalInput, IngressRefusalRepositoryError> {
  return Schema.decodeUnknownEffect(IngressRefusalInputSchema)(
    value,
    strictDecodeOptions,
  ).pipe(
    Effect.mapError((cause) =>
      repositoryError(
        "schema_refused",
        "Ingress refusal input was refused.",
        cause,
      ),
    ),
  )
}

function decodeStoredRefusal(
  value: string,
): Effect.Effect<IngressRefusal, IngressRefusalRepositoryError> {
  return Schema.decodeUnknownEffect(
    Schema.fromJsonString(IngressRefusalSchema),
  )(value, strictDecodeOptions).pipe(
    Effect.mapError((cause) =>
      repositoryError(
        "stored_refusal_invalid",
        "Stored ingress refusal JSON is invalid.",
        cause,
      ),
    ),
  )
}

function mapPersistenceError(action: string) {
  return (cause: unknown) =>
    cause instanceof IngressRefusalRepositoryError
      ? cause
      : repositoryError("persistence_failure", `Failed to ${action}.`, cause)
}

function repositoryError(
  code: IngressRefusalRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new IngressRefusalRepositoryError({ code, message, cause })
}
