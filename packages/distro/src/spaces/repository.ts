import { forgetTaskSpaces } from "#outer/task/persistence/task-space"
import { forgetSpaceIdentity } from "#outer/spaces/space-identity"
import { reviseProjectionData } from "#outer/spaces/services/space-projection-invalidation"
import { eraseSpaceFolderRecords } from "#outer/folders/retention"
import { SpaceMountRepository } from "#outer/spaces/space-mount-repository"
import { joinedSpaceIds, spaceStanders } from "#outer/spaces/space-standing"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { GatewayJsonObjectSchema } from "@outer/gate"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import {
  type OwnerPrincipalRef,
  OwnerPrincipalRefSchema,
  ownerPrincipalRefsEqual,
} from "@outer/gate/contracts/owner-principal"
import {
  compareCanonicalText,
  canonicalJson as sharedCanonicalJson,
} from "@outer/utils/canonical-json"
import { and, eq, inArray, or, sql } from "drizzle-orm"
import {
  Cause,
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Schema,
} from "effect"
import {
  outerDeletedSpaceReaders,
  outerSpaceBindings,
  outerUserSpaces,
} from "#outer/database/space-ownership-schema"
import { outerPluginLineIntents } from "#outer/database/plugin-store-schema"
import {
  afterSqliteTransactionCommit,
  withSqliteTransaction,
  withoutSqliteTransaction,
} from "#outer/database/sqlite-transaction"
import { publishRuntimeConfigurationUpdated } from "#outer/runtime/configuration-events"
import { tableReadFamily } from "#outer/database/table-read-cache"
import {
  RuntimeUserSpaceProvenanceSchema,
  type RuntimeUserSpaceRecord,
  RuntimeUserSpaceRecordSchema,
} from "#outer/gateway/http/types"

const decodeUserSpace = Schema.decodeUnknownSync(RuntimeUserSpaceRecordSchema)
const decodeOwnerPrincipal = Schema.decodeUnknownSync(OwnerPrincipalRefSchema)
const decodeJsonObject = Schema.decodeUnknownSync(
  Schema.fromJsonString(GatewayJsonObjectSchema),
)
const decodeUserSpaceProvenanceJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(RuntimeUserSpaceProvenanceSchema),
)
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)

const SpaceProviderSelectionRoleSchema = Schema.Literals([
  "execution_surface",
  "evidence_search_provider",
])

const SpaceProviderSelectionRecordSchema = Schema.Struct({
  key: Schema.String,
  spaceId: Schema.String,
  kind: Schema.Literal("provider_selection"),
  role: SpaceProviderSelectionRoleSchema,
  itemId: Schema.String,
  enabled: Schema.Boolean,
  settings: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  updatedAt: Schema.String,
})

const SpaceContributionBindingRecordSchema = Schema.Struct({
  key: Schema.String,
  spaceId: Schema.String,
  kind: Schema.Literals(["contribution", "skill", "tool"]),
  itemId: Schema.String,
  enabled: Schema.Boolean,
  settings: Schema.optional(Schema.NullOr(UnknownRecordSchema)),
  updatedAt: Schema.String,
})

export const SpaceBindingRecordSchema = Schema.Union([
  SpaceProviderSelectionRecordSchema,
  SpaceContributionBindingRecordSchema,
])
export type SpaceBindingRecord = Schema.Schema.Type<
  typeof SpaceBindingRecordSchema
>

const decodeSpaceBindingRecord = Schema.decodeUnknownSync(
  SpaceBindingRecordSchema,
)
const SpaceOwnerOperationFailureCodeSchema = Schema.Literals([
  "space_owner_required",
  "space_owner_kind_invalid",
  "space_owner_mismatch",
  "space_owner_slug_conflict",
  "space_access_visibility_managed",
  "own_place_attached_by_another",
])
type SpaceOwnerOperationFailureCode = Schema.Schema.Type<
  typeof SpaceOwnerOperationFailureCodeSchema
>

export class SpaceOwnerOperationError extends Data.TaggedError(
  "SpaceOwnerOperationError",
)<{
  readonly code: SpaceOwnerOperationFailureCode
  readonly message: string
  readonly spaceId?: string
  readonly spaceSlug?: string
  readonly expectedOwnerPrincipal?: OwnerPrincipalRef
  readonly actualOwnerPrincipal?: OwnerPrincipalRef
}> {}

export type RuntimeUserSpaceWriteRecord = Omit<
  RuntimeUserSpaceRecord,
  "ownerPrincipal"
>

export type ArrivingUserSpace = {
  readonly id: string
  readonly slug: string
  readonly createdAt: string
}

export type DisplacedUserSpace = {
  readonly spaceId: string
  readonly from: string
  readonly to: string
}

export type ArrivingSpaceSlugClaim = {
  readonly slug: string
  readonly held: boolean
  readonly displaced: DisplacedUserSpace | null
}

function displacedSpaceSlug(slug: string, spaceId: string) {
  return `${slug}-${spaceId.replaceAll("-", "").slice(0, 8)}`
}

const madeFirst = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
) =>
  left.createdAt === right.createdAt
    ? left.id < right.id
    : left.createdAt < right.createdAt

const inCreationOrder = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
) =>
  compareCanonicalText(left.createdAt, right.createdAt) ||
  compareCanonicalText(left.id, right.id)

export type OuterSpacesRepositoryApi = {
  readonly listUserSpaces: (
    actingPrincipal: OwnerPrincipalRef,
  ) => Effect.Effect<
    ReadonlyArray<RuntimeUserSpaceRecord>,
    SpaceOwnerOperationError
  >
  readonly listJoinedSpaces: (
    person: ContextIdentityRef,
  ) => Effect.Effect<ReadonlyArray<RuntimeUserSpaceRecord>>
  readonly listDeletedSpaceIds: (
    person: ContextIdentityRef,
  ) => Effect.Effect<ReadonlyArray<string>>
  readonly getUserSpace: (
    actingPrincipal: OwnerPrincipalRef,
    spaceSlugOrId: string,
  ) => Effect.Effect<RuntimeUserSpaceRecord | null, SpaceOwnerOperationError>
  readonly getUserSpaceById: (
    actingPrincipal: OwnerPrincipalRef,
    spaceId: string,
  ) => Effect.Effect<RuntimeUserSpaceRecord | null, SpaceOwnerOperationError>
  readonly upsertUserSpace: (
    actingPrincipal: OwnerPrincipalRef,
    space: RuntimeUserSpaceWriteRecord,
  ) => Effect.Effect<RuntimeUserSpaceRecord, SpaceOwnerOperationError>
  readonly claimArrivingSpaceSlug: (
    actingPrincipal: OwnerPrincipalRef,
    space: ArrivingUserSpace,
  ) => Effect.Effect<ArrivingSpaceSlugClaim, SpaceOwnerOperationError>
  readonly deleteUserSpace: (
    actingPrincipal: OwnerPrincipalRef,
    spaceSlug: string,
    expectedSpaceId?: string,
  ) => Effect.Effect<boolean, SpaceOwnerOperationError>
  readonly listSpaceBindings: (
    actingPrincipal: OwnerPrincipalRef,
  ) => Effect.Effect<
    ReadonlyArray<SpaceBindingRecord>,
    SpaceOwnerOperationError
  >
  readonly upsertSpaceBinding: (
    actingPrincipal: OwnerPrincipalRef,
    override: SpaceBindingRecord,
  ) => Effect.Effect<SpaceBindingRecord, SpaceOwnerOperationError>
  readonly clearSpaceBinding: (
    actingPrincipal: OwnerPrincipalRef,
    input: { readonly spaceId: string; readonly key: string },
  ) => Effect.Effect<boolean, SpaceOwnerOperationError>
}

export class OuterSpacesRepository extends EffectContext.Service<
  OuterSpacesRepository,
  OuterSpacesRepositoryApi
>()("@outer/distro/OuterSpacesRepository") {}

function toUserSpace(
  row: typeof outerUserSpaces.$inferSelect,
): RuntimeUserSpaceRecord {
  const ownerPrincipal = decodeOwnerPrincipal(
    row.ownerPrincipalKind === "context_identity"
      ? {
          kind: "context_identity",
          contextIdentityId: row.ownerPrincipalId,
        }
      : {
          kind: row.ownerPrincipalKind,
          collectiveContextId: row.ownerPrincipalId,
        },
  )
  return decodeUserSpace({
    id: row.id,
    ownerPrincipal,
    slug: row.slug,
    displayName: row.displayName,
    description: row.description,
    workspaceMode: row.workspaceMode,
    workingDirectory: row.workingDirectory,
    provenance: parseUserSpaceProvenance(row.provenanceJson),
    ownerAppConnectionId: row.ownerAppConnectionId,
    ownerAppId: row.ownerAppId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

function announceSpaceListChange(input: {
  readonly sqlite: SqliteGatewayDatabaseService
  readonly personId: string
  readonly spaceId: string
  readonly change: "listed" | "unlisted"
}) {
  return Effect.gen(function* () {
    const context = yield* Effect.context()
    yield* afterSqliteTransactionCommit(
      publishRuntimeConfigurationUpdated({
        personId: input.personId,
        source: "spaces",
        scope: "user",
        areas: ["spaces"],
        reason: `space:${input.spaceId}:${input.change}`,
      }).pipe(
        Effect.provide(withoutSqliteTransaction(context, input.sqlite)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(
                input.change === "listed"
                  ? "A Space this computer now lists was not announced to the app; it shows on its next read of the Space list."
                  : "A Space this computer no longer lists was not announced to the app; it leaves on its next read of the Space list.",
                cause,
              ),
        ),
      ),
      input.sqlite,
      `space-${input.change}:${input.spaceId}:${input.personId}`,
    )
  })
}

function ownerPrincipalId(ownerPrincipal: OwnerPrincipalRef): string {
  return ownerPrincipal.kind === "context_identity"
    ? ownerPrincipal.contextIdentityId
    : ownerPrincipal.collectiveContextId
}

function decodeActingPrincipal(
  actingPrincipal: OwnerPrincipalRef,
): Effect.Effect<OwnerPrincipalRef, SpaceOwnerOperationError> {
  return Effect.try({
    try: () => decodeOwnerPrincipal(actingPrincipal),
    catch: () =>
      new SpaceOwnerOperationError({
        code:
          actingPrincipal === null || actingPrincipal === undefined
            ? "space_owner_required"
            : "space_owner_kind_invalid",
        message:
          actingPrincipal === null || actingPrincipal === undefined
            ? "A stable acting owner principal is required for every Space operation."
            : "The acting Space owner principal is invalid.",
      }),
  })
}

function ownerScope(ownerPrincipal: OwnerPrincipalRef) {
  return and(
    eq(outerUserSpaces.ownerPrincipalKind, ownerPrincipal.kind),
    eq(outerUserSpaces.ownerPrincipalId, ownerPrincipalId(ownerPrincipal)),
  )
}

export function ownedSpaceIds(
  db: SqliteGatewayDatabaseService["db"],
  actingPrincipal: OwnerPrincipalRef,
) {
  return Effect.gen(function* () {
    const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
    const rows = yield* db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(ownerScope(ownerPrincipal))
      .all()
      .pipe(Effect.orDie)
    return rows.map((row) => row.id)
  })
}

export function requireOwnedSpace(
  db: SqliteGatewayDatabaseService["db"],
  actingPrincipal: OwnerPrincipalRef,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
    const row = yield* db
      .select({ id: outerUserSpaces.id })
      .from(outerUserSpaces)
      .where(and(ownerScope(ownerPrincipal), eq(outerUserSpaces.id, spaceId)))
      .limit(1)
      .get()
      .pipe(Effect.orDie)
    if (!row)
      return yield* Effect.fail(
        new SpaceOwnerOperationError({
          code: "space_owner_mismatch",
          message: `Space ${spaceId} was not found for the acting owner principal.`,
          spaceId,
          expectedOwnerPrincipal: actingPrincipal,
        }),
      )
    return row.id
  })
}

function ownedChildStorageKey(spaceId: string, ownerRelativeKey: string) {
  return `${spaceId}:${ownerRelativeKey}`
}

function toSpaceBinding(
  row: typeof outerSpaceBindings.$inferSelect,
): SpaceBindingRecord {
  return decodeSpaceBindingRecord({
    key: row.key.slice(row.spaceId.length + 1),
    spaceId: row.spaceId,
    kind: row.kind,
    role: row.role ?? undefined,
    itemId: row.itemId,
    enabled: row.enabled === "true",
    settings:
      row.settingsJson === null
        ? undefined
        : decodeJsonObject(row.settingsJson),
    updatedAt: row.updatedAt,
  })
}

function parseUserSpaceProvenance(
  value: string | null,
): RuntimeUserSpaceRecord["provenance"] {
  return value ? decodeUserSpaceProvenanceJson(value) : null
}

const keptOwnedSpaces =
  tableReadFamily<ReadonlyArray<typeof outerUserSpaces.$inferSelect>>()

export const outerSpacesRepositoryLayer = Layer.effect(
  OuterSpacesRepository,
  Effect.gen(function* () {
    const sqlite = yield* SqliteGatewayDatabase
    const db = sqlite.db

    return OuterSpacesRepository.of({
      listUserSpaces: (actingPrincipal) =>
        Effect.gen(function* () {
          const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
          const rows = yield* db
            .select()
            .from(outerUserSpaces)
            .where(ownerScope(ownerPrincipal))
            .all()
            .pipe(Effect.orDie)
          return rows.map(toUserSpace).sort(inCreationOrder)
        }),
      listDeletedSpaceIds: (person) =>
        db
          .select({ spaceId: outerDeletedSpaceReaders.spaceId })
          .from(outerDeletedSpaceReaders)
          .where(
            eq(
              outerDeletedSpaceReaders.contextIdentityId,
              person.contextIdentityId,
            ),
          )
          .all()
          .pipe(
            Effect.map((rows) => rows.map(({ spaceId }) => spaceId)),
            Effect.orDie,
          ),
      listJoinedSpaces: (person) =>
        Effect.gen(function* () {
          const spaceIds = yield* joinedSpaceIds(
            sqlite,
            person.contextIdentityId,
          ).pipe(Effect.orDie)
          if (spaceIds.length === 0) return []
          const rows = yield* db
            .select()
            .from(outerUserSpaces)
            .where(inArray(outerUserSpaces.id, spaceIds))
            .all()
            .pipe(Effect.orDie)
          return rows.map(toUserSpace).sort(inCreationOrder)
        }),
      getUserSpace: (actingPrincipal, spaceSlugOrId) =>
        Effect.gen(function* () {
          const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
          const rows = yield* keptOwnedSpaces(sqlite)
            .read(
              JSON.stringify([ownerPrincipal, spaceSlugOrId]),
              "",
              db
                .select()
                .from(outerUserSpaces)
                .where(
                  and(
                    ownerScope(ownerPrincipal),
                    or(
                      eq(outerUserSpaces.slug, spaceSlugOrId),
                      eq(outerUserSpaces.id, spaceSlugOrId),
                    ),
                  ),
                )
                .all(),
            )
            .pipe(Effect.orDie)
          const row =
            rows.find((candidate) => candidate.slug === spaceSlugOrId) ??
            rows[0]
          return row ? toUserSpace(row) : null
        }),
      getUserSpaceById: (actingPrincipal, spaceId) =>
        Effect.gen(function* () {
          const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
          const row = yield* db
            .select()
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, spaceId))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (!row) return null
          const space = toUserSpace(row)
          if (!ownerPrincipalRefsEqual(space.ownerPrincipal, ownerPrincipal)) {
            return yield* Effect.fail(
              new SpaceOwnerOperationError({
                code: "space_owner_mismatch",
                message: `Space "${spaceId}" belongs to a different owner principal.`,
                spaceId,
                spaceSlug: space.slug,
                expectedOwnerPrincipal: ownerPrincipal,
                actualOwnerPrincipal: space.ownerPrincipal,
              }),
            )
          }
          return space
        }),
      upsertUserSpace: (actingPrincipal, space) =>
        Effect.gen(function* () {
          const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
          const existingById = yield* db
            .select()
            .from(outerUserSpaces)
            .where(eq(outerUserSpaces.id, space.id))
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (existingById) {
            const existing = toUserSpace(existingById)
            if (
              !ownerPrincipalRefsEqual(existing.ownerPrincipal, ownerPrincipal)
            ) {
              return yield* Effect.fail(
                new SpaceOwnerOperationError({
                  code: "space_owner_mismatch",
                  message: `Space "${space.id}" belongs to a different owner principal.`,
                  spaceId: space.id,
                  spaceSlug: existing.slug,
                  expectedOwnerPrincipal: ownerPrincipal,
                  actualOwnerPrincipal: existing.ownerPrincipal,
                }),
              )
            }
            if (existing.slug !== space.slug) {
              return yield* Effect.fail(
                new SpaceOwnerOperationError({
                  code: "space_owner_slug_conflict",
                  message: `Space "${space.id}" cannot be rewritten from slug "${existing.slug}" to "${space.slug}".`,
                  spaceId: space.id,
                  spaceSlug: space.slug,
                  expectedOwnerPrincipal: ownerPrincipal,
                  actualOwnerPrincipal: existing.ownerPrincipal,
                }),
              )
            }
          }
          const existingByOwnerSlug = yield* db
            .select()
            .from(outerUserSpaces)
            .where(
              and(
                ownerScope(ownerPrincipal),
                eq(outerUserSpaces.slug, space.slug),
              ),
            )
            .limit(1)
            .get()
            .pipe(Effect.orDie)
          if (existingByOwnerSlug && existingByOwnerSlug.id !== space.id) {
            return yield* Effect.fail(
              new SpaceOwnerOperationError({
                code: "space_owner_slug_conflict",
                message: `Owner already has a different Space named "${space.slug}".`,
                spaceId: space.id,
                spaceSlug: space.slug,
                expectedOwnerPrincipal: ownerPrincipal,
                actualOwnerPrincipal: ownerPrincipal,
              }),
            )
          }
          yield* db
            .insert(outerUserSpaces)
            .values({
              id: space.id,
              ownerPrincipalKind: ownerPrincipal.kind,
              ownerPrincipalId: ownerPrincipalId(ownerPrincipal),
              slug: space.slug,
              displayName: space.displayName,
              description: space.description,
              workspaceMode: space.workspaceMode,
              workingDirectory: space.workingDirectory,
              provenanceJson: space.provenance
                ? sharedCanonicalJson(space.provenance)
                : null,
              ownerAppConnectionId: space.ownerAppConnectionId ?? null,
              ownerAppId: space.ownerAppId ?? null,
              createdAt: space.createdAt,
              updatedAt: space.updatedAt,
            })
            .onConflictDoUpdate({
              target: outerUserSpaces.id,
              set: {
                displayName: space.displayName,
                description: space.description,
                workspaceMode: space.workspaceMode,
                workingDirectory: space.workingDirectory,
                provenanceJson: space.provenance
                  ? sharedCanonicalJson(space.provenance)
                  : null,
                ownerAppConnectionId: space.ownerAppConnectionId,
                ownerAppId: space.ownerAppId,
                updatedAt: space.updatedAt,
              },
            })
            .run()
            .pipe(Effect.orDie)
          yield* reviseProjectionData({ spaceId: space.id }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
          if (
            ownerPrincipal.kind === "context_identity" &&
            (existingById === undefined ||
              existingById.displayName !== space.displayName ||
              existingById.description !== space.description)
          )
            yield* announceSpaceListChange({
              sqlite,
              personId: ownerPrincipal.contextIdentityId,
              spaceId: space.id,
              change: "listed",
            })
          return decodeUserSpace({ ...space, ownerPrincipal })
        }),
      claimArrivingSpaceSlug: (actingPrincipal, space) =>
        withSqliteTransaction(
          Effect.gen(function* () {
            const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
            const rowNamed = (slug: string) =>
              db
                .select()
                .from(outerUserSpaces)
                .where(
                  and(
                    ownerScope(ownerPrincipal),
                    eq(outerUserSpaces.slug, slug),
                  ),
                )
                .limit(1)
                .get()
                .pipe(Effect.orDie)
            const conflict = (message: string) =>
              new SpaceOwnerOperationError({
                code: "space_owner_slug_conflict",
                message,
                spaceId: space.id,
                spaceSlug: space.slug,
                expectedOwnerPrincipal: ownerPrincipal,
                actualOwnerPrincipal: ownerPrincipal,
              })
            const reslug = (
              row: { readonly id: string; readonly slug: string },
              to: string,
            ) =>
              Effect.gen(function* () {
                const taken = yield* rowNamed(to)
                if (taken !== undefined && taken.id !== row.id)
                  return yield* Effect.fail(
                    conflict(
                      `Space "${row.id}" cannot move from "${row.slug}" to "${to}", which another Space holds.`,
                    ),
                  )
                yield* db
                  .update(outerUserSpaces)
                  .set({ slug: to })
                  .where(eq(outerUserSpaces.id, row.id))
                  .run()
                  .pipe(Effect.orDie)
                forgetSpaceIdentity(sqlite, row.id)
                yield* db
                  .update(outerPluginLineIntents)
                  .set({ spaceSlug: to })
                  .where(eq(outerPluginLineIntents.spaceId, row.id))
                  .run()
                  .pipe(Effect.orDie)
                yield* reviseProjectionData({ spaceId: row.id }).pipe(
                  Effect.provideService(SqliteGatewayDatabase, sqlite),
                )
                return { spaceId: row.id, from: row.slug, to }
              })
            const held = yield* db
              .select()
              .from(outerUserSpaces)
              .where(eq(outerUserSpaces.id, space.id))
              .limit(1)
              .get()
              .pipe(Effect.orDie)
            if (held !== undefined) {
              const heldOwner = toUserSpace(held).ownerPrincipal
              if (!ownerPrincipalRefsEqual(heldOwner, ownerPrincipal)) {
                return yield* Effect.fail(
                  new SpaceOwnerOperationError({
                    code: "space_owner_mismatch",
                    message: `Space "${space.id}" belongs to another owner.`,
                    spaceId: space.id,
                    spaceSlug: space.slug,
                    expectedOwnerPrincipal: ownerPrincipal,
                    actualOwnerPrincipal: heldOwner,
                  }),
                )
              }
              if (
                held.slug === space.slug ||
                held.slug === displacedSpaceSlug(space.slug, space.id)
              )
                return { slug: held.slug, held: true, displaced: null }
              if (space.slug === displacedSpaceSlug(held.slug, space.id))
                return {
                  slug: space.slug,
                  held: true,
                  displaced: yield* reslug(held, space.slug),
                }
              return yield* Effect.fail(
                conflict(
                  `Space "${space.id}" cannot be rewritten from slug "${held.slug}" to "${space.slug}".`,
                ),
              )
            }
            const holder = yield* rowNamed(space.slug)
            if (holder === undefined)
              return { slug: space.slug, held: false, displaced: null }
            if (madeFirst(holder, space)) {
              const slug = displacedSpaceSlug(space.slug, space.id)
              if ((yield* rowNamed(slug)) !== undefined)
                return yield* Effect.fail(
                  conflict(
                    `Owner already has a different Space named "${slug}".`,
                  ),
                )
              return { slug, held: false, displaced: null }
            }
            return {
              slug: space.slug,
              held: false,
              displaced: yield* reslug(
                holder,
                displacedSpaceSlug(space.slug, holder.id),
              ),
            }
          }),
          sqlite,
        ),
      deleteUserSpace: (actingPrincipal, spaceSlug, expectedSpaceId) =>
        Effect.gen(function* () {
          const ownerPrincipal = yield* decodeActingPrincipal(actingPrincipal)
          if (expectedSpaceId !== undefined) {
            const exact = yield* db
              .select()
              .from(outerUserSpaces)
              .where(eq(outerUserSpaces.id, expectedSpaceId))
              .limit(1)
              .get()
              .pipe(Effect.orDie)
            if (exact) {
              const exactSpace = toUserSpace(exact)
              if (
                !ownerPrincipalRefsEqual(
                  exactSpace.ownerPrincipal,
                  ownerPrincipal,
                )
              ) {
                return yield* Effect.fail(
                  new SpaceOwnerOperationError({
                    code: "space_owner_mismatch",
                    message: `Space "${expectedSpaceId}" belongs to a different owner principal.`,
                    spaceId: expectedSpaceId,
                    spaceSlug: exactSpace.slug,
                    expectedOwnerPrincipal: ownerPrincipal,
                    actualOwnerPrincipal: exactSpace.ownerPrincipal,
                  }),
                )
              }
              if (exactSpace.slug !== spaceSlug) {
                return yield* Effect.fail(
                  new SpaceOwnerOperationError({
                    code: "space_owner_slug_conflict",
                    message: `Space "${expectedSpaceId}" is not named "${spaceSlug}".`,
                    spaceId: expectedSpaceId,
                    spaceSlug,
                    expectedOwnerPrincipal: ownerPrincipal,
                    actualOwnerPrincipal: exactSpace.ownerPrincipal,
                  }),
                )
              }
            }
          }
          const target = and(
            ownerScope(ownerPrincipal),
            eq(outerUserSpaces.slug, spaceSlug),
            ...(expectedSpaceId === undefined
              ? []
              : [eq(outerUserSpaces.id, expectedSpaceId)]),
          )
          const mounts = yield* Effect.serviceOption(SpaceMountRepository)
          if (mounts._tag === "None")
            return yield* Effect.die(
              "Deleting a Space removes it from every person's tree through their mount streams, so the delete path is composed with the mount repository.",
            )
          const rows = yield* withSqliteTransaction(
            Effect.gen(function* () {
              for (const space of yield* db
                .select({ id: outerUserSpaces.id })
                .from(outerUserSpaces)
                .where(target)
                .all()) {
                const readers = yield* spaceStanders(sqlite, space.id)
                if (readers.length > 0)
                  yield* db
                    .insert(outerDeletedSpaceReaders)
                    .values(
                      readers.map((reader) => ({
                        spaceId: space.id,
                        contextIdentityId: reader.contextIdentityId,
                      })),
                    )
                    .onConflictDoNothing()
                    .run()
                for (const reader of readers)
                  yield* announceSpaceListChange({
                    sqlite,
                    personId: reader.contextIdentityId,
                    spaceId: space.id,
                    change: "unlisted",
                  })
                yield* mounts.value.unmountEverywhere(space.id)
                yield* eraseSpaceFolderRecords(space.id)
              }
              const removed = yield* db
                .delete(outerUserSpaces)
                .where(target)
                .returning({ id: outerUserSpaces.id })
                .all()
              for (const row of removed) forgetSpaceIdentity(sqlite, row.id)
              forgetTaskSpaces(sqlite)
              return removed
            }),
            sqlite,
          ).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
            Effect.orDie,
          )
          for (const row of rows) forgetSpaceIdentity(sqlite, row.id)
          forgetTaskSpaces(sqlite)
          for (const row of rows)
            yield* reviseProjectionData({ spaceId: row.id }).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
            )
          return rows.length > 0
        }),
      listSpaceBindings: (actingPrincipal) =>
        Effect.gen(function* () {
          const spaceIds = yield* ownedSpaceIds(db, actingPrincipal)
          if (spaceIds.length === 0) return []
          const rows = yield* db
            .select()
            .from(outerSpaceBindings)
            .where(inArray(outerSpaceBindings.spaceId, spaceIds))
            .all()
            .pipe(Effect.orDie)
          return rows.map(toSpaceBinding)
        }),
      upsertSpaceBinding: (actingPrincipal, override) =>
        Effect.gen(function* () {
          const spaceId = yield* requireOwnedSpace(
            db,
            actingPrincipal,
            override.spaceId,
          )
          const storageKey = ownedChildStorageKey(spaceId, override.key)
          yield* db
            .insert(outerSpaceBindings)
            .values({
              key: storageKey,
              spaceId,
              kind: override.kind,
              role:
                override.kind === "provider_selection" ? override.role : null,
              itemId: override.itemId,
              enabled: override.enabled ? "true" : "false",
              settingsJson: Object.hasOwn(override, "settings")
                ? sharedCanonicalJson(override.settings ?? null)
                : null,
              updatedAt: override.updatedAt,
            })
            .onConflictDoUpdate({
              target: outerSpaceBindings.key,
              set: {
                kind: override.kind,
                role:
                  override.kind === "provider_selection" ? override.role : null,
                itemId: override.itemId,
                enabled: override.enabled ? "true" : "false",
                settingsJson: Object.hasOwn(override, "settings")
                  ? sharedCanonicalJson(override.settings ?? null)
                  : sql`${outerSpaceBindings.settingsJson}`,
                updatedAt: override.updatedAt,
              },
            })
            .run()
            .pipe(Effect.orDie)
          yield* reviseProjectionData({ spaceId }).pipe(
            Effect.provideService(SqliteGatewayDatabase, sqlite),
          )
          return override
        }),
      clearSpaceBinding: (actingPrincipal, input) =>
        Effect.gen(function* () {
          const spaceId = yield* requireOwnedSpace(
            db,
            actingPrincipal,
            input.spaceId,
          ).pipe(Effect.orElseSucceed(() => null))
          if (!spaceId) return false
          const rows = yield* db
            .delete(outerSpaceBindings)
            .where(
              eq(
                outerSpaceBindings.key,
                ownedChildStorageKey(spaceId, input.key),
              ),
            )
            .returning({ key: outerSpaceBindings.key })
            .all()
            .pipe(Effect.orDie)
          if (rows.length > 0)
            yield* reviseProjectionData({ spaceId }).pipe(
              Effect.provideService(SqliteGatewayDatabase, sqlite),
            )
          return rows.length > 0
        }),
    })
  }),
)
