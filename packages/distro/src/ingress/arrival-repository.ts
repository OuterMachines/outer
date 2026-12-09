import {
  decodeIngressArrival,
  decodeIngressArrivalAdmissionInput,
  INGRESS_ARRIVAL_SCHEMA_VERSION,
  type IngressArrival,
  type IngressArrivalAdmissionInput,
} from "@outer/gate/contracts/ingress-arrival"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  extractTriggerPayloadPath,
  extractTriggerRoutingKeys,
  type NormalizedTriggerPayload,
  NormalizedTriggerPayloadSchema,
  type ProviderTriggerCandidate,
  type TriggerJsonValue,
  type TriggerSource,
} from "@outer/services/trigger"
import { and, asc, eq, isNull, max } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Schema, Struct } from "effect"
import { PlatformError } from "effect/PlatformError"
import { durableIdentityDigest, sha256Hex } from "#outer/crypto/hash"
import { outerIngressArrivals } from "#outer/database/ingress-arrival-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import {
  IngressRefusalRepository,
  type IngressRefusalRepositoryApi,
} from "#outer/ingress/refusal-repository"
import { canonicalJson } from "#outer/space-lanes/canonical-json"
import { INGRESS_REFUSAL_SCHEMA_VERSION } from "@outer/gate/contracts/ingress-refusal"
import * as Crypto from "@outer/utils/crypto"

const ReferenceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const FingerprintSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
const PositiveSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const TimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "Expected a canonical UTC ISO timestamp."
  }),
)

export const AuthenticatedIngressArrivalContextSchema = Schema.Struct({
  authenticated: Schema.Literal(true),
  ownerPrincipalRef: ReferenceSchema,
  sourceInstanceRef: ReferenceSchema,
  connectionRef: Schema.NullOr(ReferenceSchema),
  sourceAuthenticationRef: ReferenceSchema,
  artifact: Schema.Struct({
    publisher: ReferenceSchema,
    publisherGeneration: PositiveSafeIntegerSchema,
    artifactFingerprint: Schema.NullOr(FingerprintSchema),
  }),
  source: Schema.Struct({
    bundle: ReferenceSchema,
    event: ReferenceSchema,
    surfaceFingerprint: FingerprintSchema,
    payloadSchemaFingerprint: FingerprintSchema,
  }),
  receivedAt: TimestampSchema,
  configuration: Schema.Struct({
    artifactGeneration: PositiveSafeIntegerSchema,
    runtimeGeneration: PositiveSafeIntegerSchema,
    subscription: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("host"),
      }),
      Schema.Struct({
        kind: Schema.Literal("provider_effective"),
        generation: PositiveSafeIntegerSchema,
        fingerprint: FingerprintSchema,
        state: Schema.Literal("effective"),
      }),
    ]),
  }),
  causation: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("exact"),
      rootArrivalId: ReferenceSchema,
      parentArrivalId: ReferenceSchema,
      sourceTaskRef: Schema.Struct({
        kind: Schema.Literal("task"),
        taskId: ReferenceSchema,
      }),
      depth: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("provider_correlated"),
      rootArrivalId: ReferenceSchema,
      parentArrivalId: ReferenceSchema,
      sourceTaskRef: Schema.Struct({
        kind: Schema.Literal("task"),
        taskId: ReferenceSchema,
      }),
      providerIdNamespace: ReferenceSchema,
      providerId: ReferenceSchema,
      depth: Schema.Number.check(
        Schema.isInt(),
        Schema.isGreaterThanOrEqualTo(1),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("external_root"),
      depth: Schema.Literal(0),
    }),
    Schema.Struct({
      kind: Schema.Literal("unknown"),
      depth: Schema.Literal(0),
    }),
  ]),
})
export type AuthenticatedIngressArrivalContext = Schema.Schema.Type<
  typeof AuthenticatedIngressArrivalContextSchema
>

export class IngressArrivalNormalizationError extends Schema.TaggedError<IngressArrivalNormalizationError>()(
  "IngressArrivalNormalizationError",
  {
    code: Schema.Literals([
      "authentication_required",
      "source_mismatch",
      "artifact_mismatch",
      "identity_mismatch",
      "extraction_refused",
      "schema_refused",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export type IngressArrivalAdmissionResult =
  | { readonly status: "inserted"; readonly arrival: IngressArrival }
  | { readonly status: "duplicate"; readonly arrival: IngressArrival }
  | {
      readonly status: "identity_conflict"
      readonly refusalId: string
      readonly existingArrivalId: string
    }

export class IngressArrivalRepositoryError extends Schema.TaggedError<IngressArrivalRepositoryError>()(
  "IngressArrivalRepositoryError",
  {
    code: Schema.Literals([
      "schema_refused",
      "stored_arrival_invalid",
      "persistence_failure",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export type IngressArrivalRepositoryApi = {
  readonly admitArrival: (
    input: IngressArrivalAdmissionInput,
    options?: {
      readonly afterCommit?: (() => Effect.Effect<void>) | undefined
    },
  ) => Effect.Effect<
    IngressArrivalAdmissionResult,
    IngressArrivalRepositoryError | PlatformError,
    Crypto.Crypto
  >
  readonly getArrival: (input: {
    readonly arrivalId: string
  }) => Effect.Effect<IngressArrival | null, IngressArrivalRepositoryError>
  readonly markDelivered: (input: {
    readonly arrivalId: string
    readonly deliveredAt: string
  }) => Effect.Effect<void, IngressArrivalRepositoryError>
  readonly listUndelivered: () => Effect.Effect<
    ReadonlyArray<IngressArrival>,
    IngressArrivalRepositoryError
  >
}

export class IngressArrivalRepository extends EffectContext.Service<
  IngressArrivalRepository,
  IngressArrivalRepositoryApi
>()("@outer/distro/IngressArrivalRepository") {}

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeAuthenticatedContext = Schema.decodeUnknownSync(
  AuthenticatedIngressArrivalContextSchema,
)
const decodeNormalizedPayload = Schema.decodeUnknownSync(
  NormalizedTriggerPayloadSchema,
)

export function normalizeAuthenticatedProviderArrival(input: {
  readonly context: AuthenticatedIngressArrivalContext
  readonly candidate: ProviderTriggerCandidate
  readonly source: TriggerSource
  readonly decodedPayload: TriggerJsonValue
  readonly payload: NormalizedTriggerPayload
  readonly taint?: IngressArrivalAdmissionInput["trust"]["taint"]
}): Effect.Effect<
  IngressArrivalAdmissionInput,
  IngressArrivalNormalizationError
> {
  return Effect.gen(function* () {
    const context = yield* Effect.try({
      try: () => decodeAuthenticatedContext(input.context, strictDecodeOptions),
      catch: (cause) =>
        normalizationError(
          "authentication_required",
          "A host-authenticated ingress context is required before normalization.",
          cause,
        ),
    })
    if (
      context.source.bundle !== input.source.bundle ||
      context.source.event !== input.source.event ||
      context.source.surfaceFingerprint !==
        input.candidate.source.surfaceFingerprint ||
      input.candidate.source.bundle !== input.source.bundle ||
      input.candidate.source.event !== input.source.event
    ) {
      return yield* normalizationError(
        "source_mismatch",
        "Authenticated context, candidate, and prepared source must match exactly.",
      )
    }
    if (
      context.artifact.artifactFingerprint !==
        input.candidate.artifactFingerprint ||
      context.configuration.runtimeGeneration !==
        input.candidate.runtimeGeneration
    ) {
      return yield* normalizationError(
        "artifact_mismatch",
        "Candidate artifact/runtime generation does not match authenticated host state.",
      )
    }
    const payload = yield* Effect.try({
      try: () => decodeNormalizedPayload(input.payload, strictDecodeOptions),
      catch: (cause) =>
        normalizationError(
          "schema_refused",
          "Normalized payload contract was refused.",
          cause,
        ),
    })
    const routing = yield* extractTriggerRoutingKeys({
      source: input.source,
      payload: input.decodedPayload,
    }).pipe(
      Effect.mapError((cause) =>
        normalizationError(
          "extraction_refused",
          "Subject or exchange extraction failed after payload validation.",
          cause,
        ),
      ),
    )
    const externalEventId = yield* extractIdentity(
      input.decodedPayload,
      input.source.identity.externalEventId,
      "external event",
    )
    if (externalEventId !== String(input.candidate.identity.externalEventId)) {
      return yield* normalizationError(
        "identity_mismatch",
        "Candidate external identity does not match the prepared payload path.",
      )
    }
    const revisionId = input.source.identity.revisionId
      ? yield* extractIdentity(
          input.decodedPayload,
          input.source.identity.revisionId,
          "revision",
        )
      : "original"
    if (
      (input.source.identity.revisionId === undefined &&
        input.candidate.identity.revisionId !== undefined) ||
      (input.candidate.identity.revisionId !== undefined &&
        revisionId !== String(input.candidate.identity.revisionId))
    ) {
      return yield* normalizationError(
        "identity_mismatch",
        "Candidate revision does not match the prepared payload path.",
      )
    }
    const actor = input.source.actor
      ? {
          id: yield* extractIdentity(
            input.decodedPayload,
            input.source.actor.id,
            "actor",
          ),
          ...(input.source.actor.name
            ? {
                name: yield* extractIdentity(
                  input.decodedPayload,
                  input.source.actor.name,
                  "actor name",
                ),
              }
            : {}),
        }
      : null
    const occurredAt = new Date(
      input.candidate.occurredAt ?? context.receivedAt,
    ).toISOString()
    return yield* Effect.try({
      try: () =>
        decodeIngressArrivalAdmissionInput(
          {
            schemaVersion: INGRESS_ARRIVAL_SCHEMA_VERSION,
            ownerPrincipalRef: context.ownerPrincipalRef,
            sourceInstanceRef: context.sourceInstanceRef,
            connectionRef: context.connectionRef,
            artifact: context.artifact,
            source: {
              ...context.source,
              delivery: input.source.forwarding ?? "day",
            },
            identity: {
              namespace: input.source.identity.namespace,
              externalEventId,
              revisionId,
            },
            occurredAt,
            receivedAt: context.receivedAt,
            subject: routing.subject,
            exchange: routing.exchange,
            actor,
            payload,
            trust: {
              sourceAuthenticationRef: context.sourceAuthenticationRef,
              providerProofRef: input.candidate.providerProofRef ?? null,
              taint: input.taint ?? "external",
            },
            configuration: context.configuration,
            causation: context.causation,
          },
          strictDecodeOptions,
        ),
      catch: (cause) =>
        normalizationError(
          "schema_refused",
          "Host-stamped arrival input was refused.",
          cause,
        ),
    })
  })
}

function makeIngressArrivalRepository(input: {
  readonly database: SqliteGatewayDatabaseService
  readonly refusals: IngressRefusalRepositoryApi
}): IngressArrivalRepositoryApi {
  const db = input.database.db

  const getArrival: IngressArrivalRepositoryApi["getArrival"] = (query) =>
    db
      .select()
      .from(outerIngressArrivals)
      .where(eq(outerIngressArrivals.arrivalId, query.arrivalId))
      .limit(1)
      .get()
      .pipe(
        Effect.flatMap((row) =>
          row
            ? decodeStoredArrival(row.arrivalJson).pipe(
                Effect.map((value) => value),
              )
            : Effect.succeed(null),
        ),
        Effect.mapError((cause) =>
          cause instanceof IngressArrivalRepositoryError
            ? cause
            : repositoryError(
                "persistence_failure",
                "Failed to read an ingress arrival.",
                cause,
              ),
        ),
      )

  const admitArrival: IngressArrivalRepositoryApi["admitArrival"] = (
    rawInput,
    options,
  ) =>
    Effect.gen(function* () {
      const admission = yield* decodeAdmissionInput(rawInput)
      const bindingScopeRef = `source:${admission.sourceInstanceRef}`
      const sourceRevisionDigest = yield* durableIdentityDigest(
        "outer.ingress.source-revision.v1",
        [admission.identity.namespace, admission.identity.revisionId],
      )
      const sourceRevisionFingerprint = `sha256:${sourceRevisionDigest}`
      return yield* withSqliteTransaction(
        Effect.gen(function* () {
          const existingRow = yield* db
            .select()
            .from(outerIngressArrivals)
            .where(
              and(
                eq(
                  outerIngressArrivals.ownerPrincipalRef,
                  admission.ownerPrincipalRef,
                ),
                eq(
                  outerIngressArrivals.sourceInstanceRef,
                  admission.sourceInstanceRef,
                ),
                eq(outerIngressArrivals.bindingScopeRef, bindingScopeRef),
                eq(
                  outerIngressArrivals.surfaceFingerprint,
                  admission.source.surfaceFingerprint,
                ),
                eq(outerIngressArrivals.event, admission.source.event),
                eq(
                  outerIngressArrivals.identityNamespace,
                  admission.identity.namespace,
                ),
                eq(
                  outerIngressArrivals.externalEventId,
                  admission.identity.externalEventId,
                ),
                eq(
                  outerIngressArrivals.sourceRevisionFingerprint,
                  sourceRevisionFingerprint,
                ),
              ),
            )
            .limit(1)
            .get()
          const existing = existingRow
            ? yield* decodeStoredArrival(existingRow.arrivalJson)
            : null
          const priorRow =
            existing === null
              ? yield* db
                  .select({ arrivalId: outerIngressArrivals.arrivalId })
                  .from(outerIngressArrivals)
                  .where(
                    and(
                      eq(
                        outerIngressArrivals.ownerPrincipalRef,
                        admission.ownerPrincipalRef,
                      ),
                      eq(
                        outerIngressArrivals.sourceInstanceRef,
                        admission.sourceInstanceRef,
                      ),
                      eq(outerIngressArrivals.bindingScopeRef, bindingScopeRef),
                      eq(
                        outerIngressArrivals.surfaceFingerprint,
                        admission.source.surfaceFingerprint,
                      ),
                      eq(outerIngressArrivals.event, admission.source.event),
                      eq(
                        outerIngressArrivals.identityNamespace,
                        admission.identity.namespace,
                      ),
                      eq(
                        outerIngressArrivals.externalEventId,
                        admission.identity.externalEventId,
                      ),
                    ),
                  )
                  .limit(1)
                  .get()
              : null
          const canonicalRevisionDigest = priorRow
            ? yield* durableIdentityDigest(
                "outer.ingress.canonical-revision.v1",
                [admission.identity.namespace, admission.identity.revisionId],
              )
            : null
          const revisionId =
            existing?.identity.revisionId ??
            (canonicalRevisionDigest === null
              ? "original"
              : `revision:sha256:${canonicalRevisionDigest}`)
          const canonicalAdmission = {
            ...admission,
            identity: {
              ...admission.identity,
              revisionId,
            },
          }
          const identityParts = [
            canonicalAdmission.ownerPrincipalRef,
            canonicalAdmission.sourceInstanceRef,
            bindingScopeRef,
            canonicalAdmission.source.surfaceFingerprint,
            canonicalAdmission.source.event,
            canonicalAdmission.identity.namespace,
            canonicalAdmission.identity.externalEventId,
            canonicalAdmission.identity.revisionId,
          ] as const
          const arrivalIdentityDigest = yield* durableIdentityDigest(
            "outer.ingress.arrival.v1",
            identityParts,
          )
          const arrivalId = `ingress-arrival:sha256:${arrivalIdentityDigest}`
          const contentFingerprint = `sha256:${yield* sha256Hex([
            canonicalJson(arrivalContent(canonicalAdmission)),
          ])}`
          const arrival = decodeIngressArrival({
            ...canonicalAdmission,
            arrivalId,
            contentFingerprint,
          })
          if (existingRow) {
            if (!existing) {
              return yield* repositoryError(
                "stored_arrival_invalid",
                "Existing ingress revision could not be decoded.",
              )
            }
            if (existing.contentFingerprint === contentFingerprint) {
              yield* registerAfterCommit(
                input.database,
                existing.arrivalId,
                options?.afterCommit,
              )
              return {
                status: "duplicate" as const,
                arrival: existing,
              }
            }
            const refusal = yield* input.refusals
              .recordRefusal({
                schemaVersion: INGRESS_REFUSAL_SCHEMA_VERSION,
                kind: "identity_conflict",
                recordedAt: arrival.receivedAt,
                existingArrivalId: existing.arrivalId,
                ownerPrincipalRef: arrival.ownerPrincipalRef,
                sourceInstanceRef: arrival.sourceInstanceRef,
                source: arrival.source,
                identity: arrival.identity,
                existingContentFingerprint: existing.contentFingerprint,
                candidateContentFingerprint: contentFingerprint,
                existingPayloadDigest: existing.payload.digest,
                candidatePayloadDigest: arrival.payload.digest,
              })
              .pipe(
                Effect.mapError((cause) =>
                  repositoryError(
                    "persistence_failure",
                    "Failed to record an ingress identity conflict.",
                    cause,
                  ),
                ),
              )
            yield* registerAfterCommit(
              input.database,
              refusal.refusalId,
              options?.afterCommit,
            )
            return {
              status: "identity_conflict" as const,
              refusalId: refusal.refusalId,
              existingArrivalId: existing.arrivalId,
            }
          }

          const ordinalRow = yield* db
            .select({ maximum: max(outerIngressArrivals.arrivalOrdinal) })
            .from(outerIngressArrivals)
            .get()
          const arrivalOrdinal = (ordinalRow?.maximum ?? 0) + 1
          yield* db.insert(outerIngressArrivals).values({
            arrivalId: arrival.arrivalId,
            ownerPrincipalRef: arrival.ownerPrincipalRef,
            sourceInstanceRef: arrival.sourceInstanceRef,
            bindingScopeRef,
            surfaceFingerprint: arrival.source.surfaceFingerprint,
            event: arrival.source.event,
            identityNamespace: arrival.identity.namespace,
            externalEventId: arrival.identity.externalEventId,
            revisionId: arrival.identity.revisionId,
            sourceRevisionFingerprint,
            arrivalOrdinal,
            contentFingerprint: arrival.contentFingerprint,
            payloadDigest: arrival.payload.digest,
            subject: arrival.subject,
            receivedAt: arrival.receivedAt,
            arrivalJson: canonicalJson(arrival),
          })
          yield* registerAfterCommit(
            input.database,
            arrival.arrivalId,
            options?.afterCommit,
          )
          return {
            status: "inserted" as const,
            arrival,
          }
        }),
        input.database,
      )
    }).pipe(
      Effect.mapError((cause) =>
        cause instanceof IngressArrivalRepositoryError ||
        cause instanceof PlatformError
          ? cause
          : repositoryError(
              "persistence_failure",
              "Failed to admit an ingress arrival.",
              cause,
            ),
      ),
    )

  const markDelivered: IngressArrivalRepositoryApi["markDelivered"] = (
    marked,
  ) =>
    db
      .update(outerIngressArrivals)
      .set({ deliveredAt: marked.deliveredAt })
      .where(
        and(
          eq(outerIngressArrivals.arrivalId, marked.arrivalId),
          isNull(outerIngressArrivals.deliveredAt),
        ),
      )
      .run()
      .pipe(
        Effect.asVoid,
        Effect.mapError((cause) =>
          repositoryError(
            "persistence_failure",
            "Failed to mark an ingress arrival delivered.",
            cause,
          ),
        ),
      )

  const listUndelivered: IngressArrivalRepositoryApi["listUndelivered"] = () =>
    db
      .select({ arrivalJson: outerIngressArrivals.arrivalJson })
      .from(outerIngressArrivals)
      .where(isNull(outerIngressArrivals.deliveredAt))
      .orderBy(asc(outerIngressArrivals.arrivalOrdinal))
      .all()
      .pipe(
        Effect.mapError((cause) =>
          repositoryError(
            "persistence_failure",
            "Failed to list undelivered ingress arrivals.",
            cause,
          ),
        ),
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) => decodeStoredArrival(row.arrivalJson)),
        ),
      )

  return {
    admitArrival,
    getArrival,
    markDelivered,
    listUndelivered,
  }
}

export const ingressArrivalRepositoryLayer = Layer.effect(
  IngressArrivalRepository,
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const refusals = yield* IngressRefusalRepository
    return IngressArrivalRepository.of(
      makeIngressArrivalRepository({ database, refusals }),
    )
  }),
)

function extractIdentity(
  payload: TriggerJsonValue,
  path: { readonly path: string; readonly type: string },
  label: string,
): Effect.Effect<string, IngressArrivalNormalizationError> {
  const extracted = extractTriggerPayloadPath(payload, path.path)
  if (!extracted.present || extracted.values.length !== 1) {
    return Effect.fail(
      normalizationError(
        "extraction_refused",
        `Prepared ${label} path must extract exactly one value: ${path.path}`,
      ),
    )
  }
  const value = extracted.values[0]
  const valid =
    path.type === "integer"
      ? typeof value === "number" && Number.isInteger(value)
      : typeof value === path.type
  if (!valid || value === null || typeof value === "object") {
    return Effect.fail(
      normalizationError(
        "extraction_refused",
        `Prepared ${label} path did not produce ${path.type}: ${path.path}`,
      ),
    )
  }
  return Effect.succeed(String(value))
}

function arrivalContent(input: IngressArrivalAdmissionInput) {
  return {
    source: Struct.omit(input.source, ["delivery"]),
    identity: input.identity,
    occurredAt: input.occurredAt,
    subject: input.subject,
    exchange: input.exchange,
    actor: input.actor,
    payload: {
      kind: input.payload.kind,
      digest: input.payload.digest,
      sizeBytes: input.payload.sizeBytes,
      ...(input.payload.kind === "object_ref"
        ? { objectRef: input.payload.objectRef }
        : {}),
    },
  }
}

function decodeAdmissionInput(
  value: IngressArrivalAdmissionInput,
): Effect.Effect<IngressArrivalAdmissionInput, IngressArrivalRepositoryError> {
  return Effect.try({
    try: () => decodeIngressArrivalAdmissionInput(value, strictDecodeOptions),
    catch: (cause) =>
      repositoryError(
        "schema_refused",
        cause instanceof Error ? cause.message : "Arrival input was refused.",
        cause,
      ),
  })
}

function decodeStoredArrival(
  value: string,
): Effect.Effect<IngressArrival, IngressArrivalRepositoryError> {
  return Effect.try({
    try: () => decodeIngressArrival(JSON.parse(value)),
    catch: (cause) =>
      repositoryError(
        "stored_arrival_invalid",
        "Stored ingress arrival JSON is invalid.",
        cause,
      ),
  })
}

function registerAfterCommit(
  database: SqliteGatewayDatabaseService,
  key: string,
  callback: (() => Effect.Effect<void>) | undefined,
) {
  return callback
    ? afterSqliteTransactionCommit(
        callback(),
        database,
        `ingress-arrival-ack:${key}`,
      )
    : Effect.void
}

function normalizationError(
  code: IngressArrivalNormalizationError["code"],
  message: string,
  cause?: unknown,
) {
  return new IngressArrivalNormalizationError({ code, message, cause })
}

function repositoryError(
  code: IngressArrivalRepositoryError["code"],
  message: string,
  cause?: unknown,
) {
  return new IngressArrivalRepositoryError({ code, message, cause })
}
