import {
  type WorkspaceAccessGrant,
  WorkspaceAccessGrantSchema,
  type WorkspaceGrantListInput,
  WorkspaceGrantListInputSchema,
} from "@outer/gate/contracts/workspace"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, isNull, ne, type SQL } from "drizzle-orm"
import { Effect, Context as EffectContext, Layer, Option, Schema } from "effect"
import {
  type GatewayRecord,
  GatewayRecordSchema,
} from "@outer/gate/contracts/common"
import { outerWorkspaceAccessGrants } from "#outer/database/workspace-schema"

const decodeGrant = Schema.decodeUnknownSync(WorkspaceAccessGrantSchema)
const decodeGrantListInput = Schema.decodeUnknownSync(
  WorkspaceGrantListInputSchema,
)

type OuterWorkspaceRepositoryApi = {
  readonly upsertGrant: (
    grant: WorkspaceAccessGrant,
  ) => Effect.Effect<WorkspaceAccessGrant>
  readonly getGrant: (
    grantId: string,
  ) => Effect.Effect<WorkspaceAccessGrant | null>
  readonly listGrants: (
    input: WorkspaceGrantListInput,
  ) => Effect.Effect<readonly WorkspaceAccessGrant[]>
  readonly revokeGrant: (input: {
    readonly grantId: string
    readonly revokedAt: string
  }) => Effect.Effect<WorkspaceAccessGrant | null>
}

export class OuterWorkspaceRepository extends EffectContext.Service<
  OuterWorkspaceRepository,
  OuterWorkspaceRepositoryApi
>()("@outer/distro/OuterWorkspaceRepository") {}

const decodeMetadataOption = Schema.decodeUnknownOption(
  Schema.fromJsonString(GatewayRecordSchema),
)

function parseJsonRecord(value: string | null): GatewayRecord | null {
  if (!value) return null
  return Option.getOrNull(decodeMetadataOption(value))
}

function stringifyMetadata(
  value: GatewayRecord | null | undefined,
): string | null {
  return value == null ? null : JSON.stringify(value)
}

function grantFromRow(
  row: typeof outerWorkspaceAccessGrants.$inferSelect,
): WorkspaceAccessGrant {
  return decodeGrant({
    id: row.id,
    personId: row.personId,
    spaceId: row.spaceId,
    siteRef: parseJsonRecord(row.siteRefJson),
    threadId: row.threadId,
    runId: row.runId,
    scope: row.scope,
    rootRole: row.rootRole,
    sourceKind: row.sourceKind,
    sourceId: row.sourceId,
    producerKind: row.producerKind,
    producerId: row.producerId,
    hostPath: row.hostPath,
    canonicalHostPath: row.canonicalHostPath,
    targetPath: row.targetPath,
    accessMode: row.accessMode,
    permissionPattern: row.permissionPattern,
    restartRequired: row.restartRequired === 1,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    metadata: parseJsonRecord(row.metadataJson),
  })
}

function isExpiredAt(grant: WorkspaceAccessGrant, nowMs: number): boolean {
  if (grant.status === "expired") return true
  if (grant.expiresAt === null) return false
  const expiresAtMs = Date.parse(grant.expiresAt)
  return !Number.isFinite(expiresAtMs) || expiresAtMs <= nowMs
}

function matchesGrantListInput(
  grant: WorkspaceAccessGrant,
  input: WorkspaceGrantListInput,
  nowMs: number,
): boolean {
  if (input.personId && grant.personId !== input.personId) return false
  if (input.spaceId && grant.spaceId !== input.spaceId) return false
  if (input.siteRef !== undefined) {
    if (input.siteRef === null && grant.siteRef !== null) return false
    if (
      input.siteRef !== null &&
      grant.siteRef?.computerId !== input.siteRef.computerId
    ) {
      return false
    }
  }
  if (input.threadId !== undefined && grant.threadId !== input.threadId) {
    return false
  }
  if (input.runId !== undefined && grant.runId !== input.runId) return false
  if (input.scope && grant.scope !== input.scope) return false
  if (input.sourceKind && grant.sourceKind !== input.sourceKind) return false
  if (input.status && grant.status !== input.status) return false
  if (!input.includeExpired && isExpiredAt(grant, nowMs)) {
    return false
  }
  return true
}

export const outerWorkspaceRepositoryLayer = Layer.effect(
  OuterWorkspaceRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    return OuterWorkspaceRepository.of({
      upsertGrant: (grant) =>
        Effect.gen(function* () {
          const decoded = decodeGrant(grant)
          yield* db
            .insert(outerWorkspaceAccessGrants)
            .values({
              id: decoded.id,
              personId: decoded.personId,
              spaceId: decoded.spaceId,
              siteRefJson: stringifyMetadata(decoded.siteRef),
              threadId: decoded.threadId,
              runId: decoded.runId,
              scope: decoded.scope,
              rootRole: decoded.rootRole,
              sourceKind: decoded.sourceKind,
              sourceId: decoded.sourceId,
              producerKind: decoded.producerKind,
              producerId: decoded.producerId,
              hostPath: decoded.hostPath,
              canonicalHostPath: decoded.canonicalHostPath,
              targetPath: decoded.targetPath,
              accessMode: decoded.accessMode,
              permissionPattern: decoded.permissionPattern,
              restartRequired: decoded.restartRequired ? 1 : 0,
              status: decoded.status,
              createdAt: decoded.createdAt,
              updatedAt: decoded.updatedAt,
              expiresAt: decoded.expiresAt,
              revokedAt: decoded.revokedAt,
              metadataJson: stringifyMetadata(decoded.metadata),
            })
            .onConflictDoUpdate({
              target: outerWorkspaceAccessGrants.id,
              set: {
                personId: decoded.personId,
                spaceId: decoded.spaceId,
                siteRefJson: stringifyMetadata(decoded.siteRef),
                threadId: decoded.threadId,
                runId: decoded.runId,
                scope: decoded.scope,
                rootRole: decoded.rootRole,
                sourceKind: decoded.sourceKind,
                sourceId: decoded.sourceId,
                producerKind: decoded.producerKind,
                producerId: decoded.producerId,
                hostPath: decoded.hostPath,
                canonicalHostPath: decoded.canonicalHostPath,
                targetPath: decoded.targetPath,
                accessMode: decoded.accessMode,
                permissionPattern: decoded.permissionPattern,
                restartRequired: decoded.restartRequired ? 1 : 0,
                status: decoded.status,
                updatedAt: decoded.updatedAt,
                expiresAt: decoded.expiresAt,
                revokedAt: decoded.revokedAt,
                metadataJson: stringifyMetadata(decoded.metadata),
              },
            })
            .run()
          return decoded
        }).pipe(Effect.orDie),
      getGrant: (grantId) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerWorkspaceAccessGrants)
            .where(eq(outerWorkspaceAccessGrants.id, grantId))
            .limit(1)
            .get()
          return row ? grantFromRow(row) : null
        }).pipe(Effect.orDie),
      listGrants: (input) =>
        Effect.gen(function* () {
          const decoded = decodeGrantListInput(input)
          const predicates: Array<SQL> = []
          if (decoded.personId)
            predicates.push(
              eq(outerWorkspaceAccessGrants.personId, decoded.personId),
            )
          if (decoded.spaceId)
            predicates.push(
              eq(outerWorkspaceAccessGrants.spaceId, decoded.spaceId),
            )
          if (decoded.threadId !== undefined)
            predicates.push(
              decoded.threadId === null
                ? isNull(outerWorkspaceAccessGrants.threadId)
                : eq(outerWorkspaceAccessGrants.threadId, decoded.threadId),
            )
          if (decoded.runId !== undefined)
            predicates.push(
              decoded.runId === null
                ? isNull(outerWorkspaceAccessGrants.runId)
                : eq(outerWorkspaceAccessGrants.runId, decoded.runId),
            )
          if (decoded.scope)
            predicates.push(eq(outerWorkspaceAccessGrants.scope, decoded.scope))
          if (decoded.sourceKind)
            predicates.push(
              eq(outerWorkspaceAccessGrants.sourceKind, decoded.sourceKind),
            )
          if (decoded.status)
            predicates.push(
              eq(outerWorkspaceAccessGrants.status, decoded.status),
            )
          else if (!decoded.includeExpired)
            predicates.push(ne(outerWorkspaceAccessGrants.status, "expired"))
          const query = db.select().from(outerWorkspaceAccessGrants)
          const rows =
            predicates.length === 0
              ? yield* query.all()
              : yield* query.where(and(...predicates)).all()
          const nowMs = Date.now()
          const grants: Array<WorkspaceAccessGrant> = []
          for (const row of rows) {
            try {
              const grant = grantFromRow(row)
              if (matchesGrantListInput(grant, decoded, nowMs)) {
                grants.push(grant)
              }
            } catch {
              // Skip malformed/legacy grant rows rather than crashing all queries
            }
          }
          return grants
        }).pipe(Effect.orDie),
      revokeGrant: (input) =>
        Effect.gen(function* () {
          const row = yield* db
            .select()
            .from(outerWorkspaceAccessGrants)
            .where(eq(outerWorkspaceAccessGrants.id, input.grantId))
            .limit(1)
            .get()
          if (!row) return null
          yield* db
            .update(outerWorkspaceAccessGrants)
            .set({
              status: "revoked",
              updatedAt: input.revokedAt,
              revokedAt: input.revokedAt,
            })
            .where(eq(outerWorkspaceAccessGrants.id, input.grantId))
            .run()
          return grantFromRow({
            ...row,
            status: "revoked",
            updatedAt: input.revokedAt,
            revokedAt: input.revokedAt,
          })
        }).pipe(Effect.orDie),
    })
  }),
)
