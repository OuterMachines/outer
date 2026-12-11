import { createHash } from "node:crypto"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import {
  assertWebhookTables,
  outerWebhookDeliveryFailures,
  outerWebhookEndpoints,
  outerWebhookProbeAlerts,
} from "#outer/database/webhook-schema"
import { timingSafeEqualBytes } from "./security.js"

const WebhookEndpointSchema = Schema.Struct({
  id: Schema.String,
  personId: Schema.String,
  tenantId: Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1))),
  displayName: Schema.String,
  spaceId: Schema.NullOr(Schema.String),
  eventType: Schema.String,
  providerKind: Schema.String,
  secretHash: Schema.String,
  signingSecret: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  createdAt: Schema.String,
  updatedAt: Schema.String,
  rotatedAt: Schema.NullOr(Schema.String),
  lastTriggeredAt: Schema.NullOr(Schema.String),
})

export const WebhookSecurityFailureReasonSchema = Schema.Literals([
  "failed_secret",
  "failed_signature",
  "failed_ip_allowlist",
])
export type WebhookSecurityFailureReason = Schema.Schema.Type<
  typeof WebhookSecurityFailureReasonSchema
>

const WebhookSourceHeadersSchema = Schema.Record(Schema.String, Schema.String)

export const WebhookSecurityFailureSchema = Schema.Struct({
  id: Schema.String,
  endpointId: Schema.String,
  personId: Schema.String,
  reason: WebhookSecurityFailureReasonSchema,
  occurredAt: Schema.String,
  sourceAddress: Schema.NullOr(Schema.String),
  sourceHeaders: WebhookSourceHeadersSchema,
})
export type WebhookSecurityFailure = Schema.Schema.Type<
  typeof WebhookSecurityFailureSchema
>

export const WebhookProbeAlertSchema = Schema.Struct({
  id: Schema.String,
  endpointId: Schema.String,
  personId: Schema.String,
  reason: WebhookSecurityFailureReasonSchema,
  triggeredAt: Schema.String,
  countAtTrigger: Schema.Number,
  sourceAddresses: Schema.Array(Schema.String),
})
export type WebhookProbeAlert = Schema.Schema.Type<
  typeof WebhookProbeAlertSchema
>

export type OuterWebhookEndpoint = Schema.Schema.Type<
  typeof WebhookEndpointSchema
>

type OuterWebhookEndpointPublic = Omit<
  OuterWebhookEndpoint,
  "secretHash" | "signingSecret"
> & {
  readonly hasSigningSecret: boolean
}

type CreateOuterWebhookEndpointInput = {
  readonly personId: string
  readonly tenantId: string | null
  readonly displayName?: string | null
  readonly spaceId?: string | null
  readonly eventType?: string | null
  readonly providerKind?: string | null
  readonly signingSecret?: string | null
  readonly enabled?: boolean | null
}

type UpdateOuterWebhookEndpointInput = {
  readonly personId: string
  readonly endpointId: string
  readonly displayName?: string | null
  readonly spaceId?: string | null
  readonly eventType?: string | null
  readonly providerKind?: string | null
  readonly signingSecret?: string | null
  readonly enabled?: boolean | null
}

type RecordWebhookSecurityFailureInput = {
  readonly endpointId: string
  readonly personId: string
  readonly reason: WebhookSecurityFailureReason
  readonly occurredAt?: string | null
  readonly sourceAddress?: string | null
  readonly sourceHeaders?: Readonly<Record<string, string>> | null
  readonly alertThreshold?: number | null
}

export type RecordWebhookSecurityFailureResult = {
  readonly record: WebhookSecurityFailure
  readonly totalCount: number
  readonly streakCount: number
  readonly sourceAddresses: ReadonlyArray<string>
  readonly alertCreated: boolean
  readonly alert: WebhookProbeAlert | null
}

type OuterWebhookRepositoryApi = {
  readonly createEndpoint: (
    input: CreateOuterWebhookEndpointInput,
  ) => Effect.Effect<{
    readonly endpoint: OuterWebhookEndpoint
    readonly secret: string
  }>
  readonly listEndpoints: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<OuterWebhookEndpoint>>
  readonly getEndpoint: (
    endpointId: string,
  ) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly getEndpointForUser: (input: {
    readonly personId: string
    readonly endpointId: string
  }) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly updateEndpoint: (
    input: UpdateOuterWebhookEndpointInput,
  ) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly rotateEndpointSecret: (input: {
    readonly personId: string
    readonly endpointId: string
  }) => Effect.Effect<{
    readonly endpoint: OuterWebhookEndpoint
    readonly secret: string
  } | null>
  readonly setSigningSecret: (input: {
    readonly personId: string
    readonly endpointId: string
    readonly signingSecret: string
  }) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly clearSigningSecret: (input: {
    readonly personId: string
    readonly endpointId: string
  }) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly recordEndpointTriggered: (input: {
    readonly endpointId: string
    readonly triggeredAt?: string | null
  }) => Effect.Effect<OuterWebhookEndpoint | null>
  readonly deleteEndpoint: (input: {
    readonly personId: string
    readonly endpointId: string
  }) => Effect.Effect<boolean>
  readonly verifyEndpointSecret: (input: {
    readonly endpoint: OuterWebhookEndpoint
    readonly secret: string
  }) => Effect.Effect<boolean>
  readonly recordSecurityFailure: (
    input: RecordWebhookSecurityFailureInput,
  ) => Effect.Effect<RecordWebhookSecurityFailureResult>
  readonly listSecurityFailures: (input: {
    readonly endpointId: string
    readonly reason?: WebhookSecurityFailureReason | null
  }) => Effect.Effect<ReadonlyArray<WebhookSecurityFailure>>
  readonly getProbeAlert: (input: {
    readonly endpointId: string
    readonly reason: WebhookSecurityFailureReason
  }) => Effect.Effect<WebhookProbeAlert | null>
}

export class OuterWebhookRepository extends EffectContext.Service<
  OuterWebhookRepository,
  OuterWebhookRepositoryApi
>()("@outer/distro/OuterWebhookRepository") {}

function nowIso(): string {
  return new Date().toISOString()
}

function nullableString(value: string | null | undefined): string | null {
  return value?.trim() || null
}

function stringRecord(
  value: Readonly<Record<string, string>> | null | undefined,
) {
  return { ...value }
}

function parseJsonObject(
  value: string | null | undefined,
): Record<string, string> {
  if (!value) return {}
  const parsed = Option.getOrElse(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
    )(value),
    () => ({}),
  )
  return Object.fromEntries(
    Object.entries(parsed).flatMap(([key, entry]) =>
      Schema.is(Schema.String)(entry) ? [[key, entry]] : [],
    ),
  )
}

function parseJsonStringArray(value: string | null | undefined): string[] {
  if (!value) return []
  const parsed = Option.getOrElse(
    Schema.decodeUnknownOption(
      Schema.fromJsonString(Schema.Array(Schema.Unknown)),
    )(value),
    () => [],
  )
  return parsed.flatMap((entry) => {
    const decoded = Schema.decodeUnknownOption(Schema.String)(entry)
    return Option.isSome(decoded) ? [decoded.value] : []
  })
}

function normalizeDisplayName(value: string | null | undefined): string {
  return nullableString(value)?.slice(0, 120) ?? "Webhook"
}

function normalizeProviderKind(value: string | null | undefined): string {
  const normalized = nullableString(value)?.toLowerCase() ?? "generic"
  return /^[a-z][a-z0-9._:-]{0,63}$/.test(normalized) ? normalized : "generic"
}

function normalizeEventType(value: string | null | undefined): string {
  const normalized = nullableString(value)?.toLowerCase() ?? "webhook.received"
  if (/^[a-z0-9][a-z0-9._:-]{1,127}$/.test(normalized)) {
    return normalized
  }
  return "webhook.received"
}

function normalizeSigningSecret(
  value: string | null | undefined,
): string | null {
  return nullableString(value)
}

function createEndpointId(): string {
  return `whk_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
}

function createEndpointSecret(): string {
  return `whsec_${crypto.randomUUID().replaceAll("-", "")}${crypto
    .randomUUID()
    .replaceAll("-", "")}`
}

export function hashWebhookSecret(secret: string): string {
  return `sha256:${createHash("sha256").update(secret).digest("hex")}`
}

function secretHashMatches(input: {
  readonly hash: string
  readonly secret: string
}): boolean {
  return timingSafeEqualBytes({
    actual: Buffer.from(hashWebhookSecret(input.secret)),
    expected: Buffer.from(input.hash),
  })
}

function decodeEndpoint(value: unknown): OuterWebhookEndpoint {
  return Schema.decodeUnknownSync(WebhookEndpointSchema)(value)
}

function decodeSecurityFailure(value: unknown): WebhookSecurityFailure {
  return Schema.decodeUnknownSync(WebhookSecurityFailureSchema)(value)
}

function decodeProbeAlert(value: unknown): WebhookProbeAlert {
  return Schema.decodeUnknownSync(WebhookProbeAlertSchema)(value)
}

function toEndpoint(
  row: typeof outerWebhookEndpoints.$inferSelect,
): OuterWebhookEndpoint {
  return decodeEndpoint({
    id: row.id,
    personId: row.personId,
    tenantId: row.tenantId,
    displayName: row.displayName,
    spaceId: nullableString(row.spaceId),
    eventType: row.eventType,
    providerKind: row.providerKind,
    secretHash: row.secretHash,
    signingSecret: normalizeSigningSecret(row.signingSecret),
    enabled: row.enabled === "true",
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    rotatedAt: nullableString(row.rotatedAt),
    lastTriggeredAt: nullableString(row.lastTriggeredAt),
  })
}

function toSecurityFailure(
  row: typeof outerWebhookDeliveryFailures.$inferSelect,
): WebhookSecurityFailure {
  return decodeSecurityFailure({
    id: row.id,
    endpointId: row.endpointId,
    personId: row.personId,
    reason: row.reason,
    occurredAt: row.occurredAt,
    sourceAddress: nullableString(row.sourceAddress),
    sourceHeaders: parseJsonObject(row.sourceHeadersJson),
  })
}

function toProbeAlert(
  row: typeof outerWebhookProbeAlerts.$inferSelect,
): WebhookProbeAlert {
  return decodeProbeAlert({
    id: row.id,
    endpointId: row.endpointId,
    personId: row.personId,
    reason: row.reason,
    triggeredAt: row.triggeredAt,
    countAtTrigger: row.countAtTrigger,
    sourceAddresses: parseJsonStringArray(row.sourceAddressesJson),
  })
}

function probeAlertId(input: {
  readonly endpointId: string
  readonly reason: WebhookSecurityFailureReason
}) {
  return `${input.endpointId}:${input.reason}`
}

function createSecurityFailureId(): string {
  return `whfail_${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`
}

function uniqueSourceAddresses(
  failures: ReadonlyArray<WebhookSecurityFailure>,
): ReadonlyArray<string> {
  return [
    ...new Set(
      failures.flatMap((failure) =>
        failure.sourceAddress ? [failure.sourceAddress] : [],
      ),
    ),
  ].sort()
}

export function publicWebhookEndpoint(
  endpoint: OuterWebhookEndpoint,
): OuterWebhookEndpointPublic {
  const {
    secretHash: _secretHash,
    signingSecret: _signingSecret,
    ...publicEndpoint
  } = endpoint
  return {
    ...publicEndpoint,
    hasSigningSecret: _signingSecret !== null,
  }
}

export const outerWebhookRepositoryLayer = Layer.effect(
  OuterWebhookRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db
    let webhookTablesAsserted = false
    const assertWebhookTablesReady = Effect.suspend(() =>
      webhookTablesAsserted
        ? Effect.void
        : assertWebhookTables({ database: sqlite }).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                webhookTablesAsserted = true
              }),
            ),
          ),
    )
    const afterWebhookTableAssertion = <A, E, R>(
      effect: Effect.Effect<A, E, R>,
    ) => assertWebhookTablesReady.pipe(Effect.orDie, Effect.andThen(effect))

    return OuterWebhookRepository.of({
      createEndpoint: (input) =>
        Effect.gen(function* () {
          const now = nowIso()
          const secret = createEndpointSecret()
          const endpoint = decodeEndpoint({
            id: createEndpointId(),
            personId: input.personId,
            tenantId: input.tenantId,
            displayName: normalizeDisplayName(input.displayName),
            spaceId: nullableString(input.spaceId),
            eventType: normalizeEventType(input.eventType),
            providerKind: normalizeProviderKind(input.providerKind),
            secretHash: hashWebhookSecret(secret),
            signingSecret: normalizeSigningSecret(input.signingSecret),
            enabled: input.enabled ?? true,
            createdAt: now,
            updatedAt: now,
            rotatedAt: now,
            lastTriggeredAt: null,
          })
          yield* db
            .insert(outerWebhookEndpoints)
            .values({
              id: endpoint.id,
              personId: endpoint.personId,
              tenantId: endpoint.tenantId,
              displayName: endpoint.displayName,
              spaceId: endpoint.spaceId,
              eventType: endpoint.eventType,
              providerKind: endpoint.providerKind,
              secretHash: endpoint.secretHash,
              signingSecret: endpoint.signingSecret,
              enabled: String(endpoint.enabled),
              createdAt: endpoint.createdAt,
              updatedAt: endpoint.updatedAt,
              rotatedAt: endpoint.rotatedAt,
              lastTriggeredAt: endpoint.lastTriggeredAt,
            })
            .run()
          return { endpoint, secret }
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      listEndpoints: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(eq(outerWebhookEndpoints.personId, input.personId))
            .all()
          return rows
            .map(toEndpoint)
            .sort((left, right) =>
              right.createdAt.localeCompare(left.createdAt),
            )
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      getEndpoint: (endpointId) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(eq(outerWebhookEndpoints.id, endpointId))
            .limit(1)
            .get()
          return row ? toEndpoint(row) : null
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      getEndpointForUser: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .limit(1)
            .get()
          return row ? toEndpoint(row) : null
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      updateEndpoint: (input) =>
        Effect.gen(function* () {
          const existing = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .limit(1)
            .get()
          if (!existing) return null
          const current = toEndpoint(existing)
          const update = {
            ...current,
            updatedAt: nowIso(),
          }
          if (input.displayName !== undefined)
            Object.assign(update, {
              displayName: normalizeDisplayName(input.displayName),
            })
          if (input.spaceId !== undefined)
            Object.assign(update, {
              spaceId: nullableString(input.spaceId),
            })
          if (input.eventType !== undefined)
            Object.assign(update, {
              eventType: normalizeEventType(input.eventType),
            })
          if (input.providerKind !== undefined)
            Object.assign(update, {
              providerKind: normalizeProviderKind(input.providerKind),
            })
          if (input.signingSecret !== undefined)
            Object.assign(update, {
              signingSecret: normalizeSigningSecret(input.signingSecret),
            })
          if (input.enabled !== undefined)
            Object.assign(update, { enabled: input.enabled === true })
          const updated = decodeEndpoint(update)
          yield* db
            .update(outerWebhookEndpoints)
            .set({
              displayName: updated.displayName,
              spaceId: updated.spaceId,
              eventType: updated.eventType,
              providerKind: updated.providerKind,
              signingSecret: updated.signingSecret,
              enabled: String(updated.enabled),
              updatedAt: updated.updatedAt,
            })
            .where(eq(outerWebhookEndpoints.id, updated.id))
            .run()
          return updated
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      rotateEndpointSecret: (input) =>
        Effect.gen(function* () {
          const existing = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .limit(1)
            .get()
          if (!existing) return null
          const secret = createEndpointSecret()
          const now = nowIso()
          const updated = decodeEndpoint({
            ...toEndpoint(existing),
            secretHash: hashWebhookSecret(secret),
            rotatedAt: now,
            updatedAt: now,
          })
          yield* db
            .update(outerWebhookEndpoints)
            .set({
              secretHash: updated.secretHash,
              signingSecret: updated.signingSecret,
              rotatedAt: updated.rotatedAt,
              updatedAt: updated.updatedAt,
            })
            .where(eq(outerWebhookEndpoints.id, updated.id))
            .run()
          return { endpoint: updated, secret }
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      setSigningSecret: (input) =>
        Effect.gen(function* () {
          const signingSecret = normalizeSigningSecret(input.signingSecret)
          if (!signingSecret) return null
          const existing = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .limit(1)
            .get()
          if (!existing) return null
          const updated = decodeEndpoint({
            ...toEndpoint(existing),
            signingSecret,
            updatedAt: nowIso(),
          })
          yield* db
            .update(outerWebhookEndpoints)
            .set({
              signingSecret: updated.signingSecret,
              updatedAt: updated.updatedAt,
            })
            .where(eq(outerWebhookEndpoints.id, updated.id))
            .run()
          return updated
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      clearSigningSecret: (input) =>
        Effect.gen(function* () {
          const existing = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .limit(1)
            .get()
          if (!existing) return null
          const updated = decodeEndpoint({
            ...toEndpoint(existing),
            signingSecret: null,
            updatedAt: nowIso(),
          })
          yield* db
            .update(outerWebhookEndpoints)
            .set({
              signingSecret: null,
              updatedAt: updated.updatedAt,
            })
            .where(eq(outerWebhookEndpoints.id, updated.id))
            .run()
          return updated
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      recordEndpointTriggered: (input) =>
        Effect.gen(function* () {
          const existing = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(eq(outerWebhookEndpoints.id, input.endpointId))
            .limit(1)
            .get()
          if (!existing) return null
          const now = nowIso()
          const updated = decodeEndpoint({
            ...toEndpoint(existing),
            lastTriggeredAt: nullableString(input.triggeredAt) ?? now,
            updatedAt: now,
          })
          yield* db
            .update(outerWebhookEndpoints)
            .set({
              lastTriggeredAt: updated.lastTriggeredAt,
              updatedAt: updated.updatedAt,
            })
            .where(eq(outerWebhookEndpoints.id, updated.id))
            .run()
          return updated
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      deleteEndpoint: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .delete(outerWebhookEndpoints)
            .where(
              and(
                eq(outerWebhookEndpoints.id, input.endpointId),
                eq(outerWebhookEndpoints.personId, input.personId),
              ),
            )
            .returning({ id: outerWebhookEndpoints.id })
          return rows.length > 0
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      verifyEndpointSecret: (input) =>
        Effect.sync(() =>
          secretHashMatches({
            hash: input.endpoint.secretHash,
            secret: input.secret,
          }),
        ),
      recordSecurityFailure: (input) =>
        Effect.gen(function* () {
          const occurredAt = nullableString(input.occurredAt) ?? nowIso()
          const sourceHeaders = stringRecord(input.sourceHeaders)
          const record = decodeSecurityFailure({
            id: createSecurityFailureId(),
            endpointId: input.endpointId,
            personId: input.personId,
            reason: input.reason,
            occurredAt,
            sourceAddress: nullableString(input.sourceAddress),
            sourceHeaders,
          })
          yield* db
            .insert(outerWebhookDeliveryFailures)
            .values({
              id: record.id,
              endpointId: record.endpointId,
              personId: record.personId,
              reason: record.reason,
              occurredAt: record.occurredAt,
              sourceAddress: record.sourceAddress,
              sourceHeadersJson: JSON.stringify(record.sourceHeaders),
            })
            .run()

          const MAX_RETAINED_FAILURES_PER_BUCKET = 100
          const overflowIds = yield* db
            .select({ id: outerWebhookDeliveryFailures.id })
            .from(outerWebhookDeliveryFailures)
            .where(
              and(
                eq(outerWebhookDeliveryFailures.endpointId, record.endpointId),
                eq(outerWebhookDeliveryFailures.reason, record.reason),
              ),
            )
            .orderBy(desc(outerWebhookDeliveryFailures.occurredAt))
            .offset(MAX_RETAINED_FAILURES_PER_BUCKET)
            .all()
          if (overflowIds.length > 0) {
            yield* db
              .delete(outerWebhookDeliveryFailures)
              .where(
                inArray(
                  outerWebhookDeliveryFailures.id,
                  overflowIds.map((row) => row.id),
                ),
              )
              .run()
          }

          const endpointRow = yield* db
            .select()
            .from(outerWebhookEndpoints)
            .where(eq(outerWebhookEndpoints.id, record.endpointId))
            .limit(1)
            .get()
          const endpoint = endpointRow ? toEndpoint(endpointRow) : null
          const totalCountRow = yield* db
            .select({ count: sql<number>`count(*)` })
            .from(outerWebhookDeliveryFailures)
            .where(
              and(
                eq(outerWebhookDeliveryFailures.endpointId, record.endpointId),
                eq(outerWebhookDeliveryFailures.reason, record.reason),
              ),
            )
            .get()
          const totalCount = totalCountRow?.count ?? 0
          const streakCondition =
            endpoint?.lastTriggeredAt != null
              ? and(
                  eq(
                    outerWebhookDeliveryFailures.endpointId,
                    record.endpointId,
                  ),
                  eq(outerWebhookDeliveryFailures.reason, record.reason),
                  gt(
                    outerWebhookDeliveryFailures.occurredAt,
                    endpoint.lastTriggeredAt,
                  ),
                )
              : and(
                  eq(
                    outerWebhookDeliveryFailures.endpointId,
                    record.endpointId,
                  ),
                  eq(outerWebhookDeliveryFailures.reason, record.reason),
                )
          const streakRows = yield* db
            .select()
            .from(outerWebhookDeliveryFailures)
            .where(streakCondition)
            .orderBy(desc(outerWebhookDeliveryFailures.occurredAt))
            .limit(MAX_RETAINED_FAILURES_PER_BUCKET)
            .all()
          const currentStreakFailures = streakRows
            .map(toSecurityFailure)
            .reverse()
          const sourceAddresses = uniqueSourceAddresses(currentStreakFailures)
          const alertThreshold = Math.max(
            1,
            Math.trunc(input.alertThreshold ?? 3),
          )
          if (currentStreakFailures.length < alertThreshold) {
            return {
              record,
              totalCount,
              streakCount: currentStreakFailures.length,
              sourceAddresses,
              alertCreated: false,
              alert: null,
            }
          }

          const alert = decodeProbeAlert({
            id: probeAlertId({
              endpointId: record.endpointId,
              reason: record.reason,
            }),
            endpointId: record.endpointId,
            personId: record.personId,
            reason: record.reason,
            triggeredAt: occurredAt,
            countAtTrigger: currentStreakFailures.length,
            sourceAddresses,
          })
          const inserted = yield* db
            .insert(outerWebhookProbeAlerts)
            .values({
              id: alert.id,
              endpointId: alert.endpointId,
              personId: alert.personId,
              reason: alert.reason,
              triggeredAt: alert.triggeredAt,
              countAtTrigger: alert.countAtTrigger,
              sourceAddressesJson: JSON.stringify(alert.sourceAddresses),
            })
            .onConflictDoNothing({
              target: [
                outerWebhookProbeAlerts.endpointId,
                outerWebhookProbeAlerts.reason,
              ],
            })
            .returning({ id: outerWebhookProbeAlerts.id })

          return {
            record,
            totalCount,
            streakCount: currentStreakFailures.length,
            sourceAddresses,
            alertCreated: inserted.length > 0,
            alert: inserted.length > 0 ? alert : null,
          }
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      listSecurityFailures: (input) =>
        Effect.gen(function* () {
          const rows = yield* db
            .select()
            .from(outerWebhookDeliveryFailures)
            .where(
              input.reason
                ? and(
                    eq(
                      outerWebhookDeliveryFailures.endpointId,
                      input.endpointId,
                    ),
                    eq(outerWebhookDeliveryFailures.reason, input.reason),
                  )
                : eq(outerWebhookDeliveryFailures.endpointId, input.endpointId),
            )
            .all()
          return rows
            .map(toSecurityFailure)
            .sort((left, right) =>
              left.occurredAt.localeCompare(right.occurredAt),
            )
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
      getProbeAlert: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerWebhookProbeAlerts)
            .where(
              and(
                eq(outerWebhookProbeAlerts.endpointId, input.endpointId),
                eq(outerWebhookProbeAlerts.reason, input.reason),
              ),
            )
            .limit(1)
            .get()
          return row ? toProbeAlert(row) : null
        }).pipe(Effect.orDie, afterWebhookTableAssertion),
    })
  }),
)
