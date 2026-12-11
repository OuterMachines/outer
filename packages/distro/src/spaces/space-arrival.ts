import type { FleetOwnerRef } from "@outer/gate/contracts/fleet-fact"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SqliteGatewayDatabase,
  type SqliteGatewayDatabaseService,
} from "@outer/gate-adapters/sqlite"
import { and, eq, gt, inArray, isNull } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { outerSpaceMounts } from "#outer/database/space-mount-schema"
import { publishSpaceProjectionChange } from "#outer/spaces/services/space-projection-publication"
import { SPACE_TREE_JOINS_COMMAND } from "#outer/spaces/space-mount-stream"
import { announceMovedSpaceSlug } from "#outer/spaces/space-slug-moves"
import {
  journalPersistence,
  journalRefusal,
  rejectedJournalEntry,
} from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import { defineJournalKind } from "#outer/journal/registry"
import {
  type DisplacedUserSpace,
  OuterSpacesRepository,
  SpaceOwnerOperationError,
  outerSpacesRepositoryLayer,
} from "#outer/spaces/repository"

const SPACE_PLACED = "space.placed"

const SpacePlacedSchema = Schema.Struct({
  spaceId: Schema.String,
  slug: Schema.String,
  createdAt: Schema.String,
})

const ownerPrincipalOf = (owner: FleetOwnerRef): OwnerPrincipalRef =>
  owner.kind === "context_identity"
    ? { kind: "context_identity", contextIdentityId: owner.contextIdentityId }
    : { kind: "collective", collectiveContextId: owner.collectiveContextId }

const withSpaces = <A, E>(
  database: SqliteGatewayDatabaseService,
  effect: Effect.Effect<A, E, OuterSpacesRepository | SqliteGatewayDatabase>,
) =>
  effect.pipe(
    Effect.provide(outerSpacesRepositoryLayer),
    Effect.provideService(SqliteGatewayDatabase, database),
  )

const announceDisplaced = (
  database: SqliteGatewayDatabaseService,
  owner: OwnerPrincipalRef,
  displaced: DisplacedUserSpace,
) =>
  Effect.gen(function* () {
    yield* Effect.logInfo(
      "Two Spaces of this owner were made with one name on computers that had not yet heard of each other; the one made later keeps its name under a new address on every computer.",
      displaced,
    )
    if (owner.kind !== "context_identity") return
    yield* announceMovedSpaceSlug({
      database,
      move: { personId: owner.contextIdentityId, ...displaced },
    })
    for (const spaceSlug of [displaced.from, displaced.to])
      yield* publishSpaceProjectionChange({
        personId: owner.contextIdentityId,
        source: "space-arrival",
        scope: "user",
        spaceSlug,
        projection: { spaceId: displaced.spaceId },
        areas: ["spaces", "capabilities"],
        reason: `space:${displaced.from}:moved-to:${displaced.to}`,
      })
  })

const treeJoinsDueWhenMainArrives = (
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) =>
  Effect.gen(function* () {
    const roots = yield* database.db
      .select({ viewer: outerSpaceMounts.viewerPrincipalId })
      .from(outerSpaceMounts)
      .where(
        and(
          eq(outerSpaceMounts.spaceId, spaceId),
          isNull(outerSpaceMounts.parentMountId),
        ),
      )
      .all()
    if (roots.length === 0) return
    const at = new Date(yield* Clock.currentTimeMillis).toISOString()
    yield* database.db
      .update(outerCommandOutbox)
      .set({ nextAttemptAt: at })
      .where(
        and(
          eq(outerCommandOutbox.kind, SPACE_TREE_JOINS_COMMAND),
          inArray(
            outerCommandOutbox.target,
            roots.map((root) => root.viewer),
          ),
          gt(outerCommandOutbox.nextAttemptAt, at),
        ),
      )
      .run()
  })

export const spacePlacedKind = defineJournalKind({
  kind: SPACE_PLACED,
  version: 1,
  group: "configuration",
  scope: "space",
  disclosure: "private",
  consumer:
    "Every computer of the Space's owner places the Space when it first reads this entry, with its id, its slug and when it was made, so the Space's other records have a Space to belong to there; its name comes from its rules.",
  continuity: {
    reader: "space-computers",
    why: "A computer that joins the owner, or reads the feed from nothing, holds each of the owner's Spaces while the computer that made it is asleep.",
  },
  schema: SpacePlacedSchema,
  subject: (value) => Effect.succeed(value.spaceId),
  validate: ({ entry, value }) =>
    entry.scope.kind === "space" &&
    entry.scope.space.spaceId === value.spaceId &&
    entry.subject === value.spaceId
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Space is placed by an entry about itself, in its own scope.",
          ),
        ),
  summary: ({ value }) => `Made the Space ${value.slug}.`,
  fold: ({ entry, value, database }) =>
    withSpaces(
      database,
      Effect.gen(function* () {
        const spaces = yield* OuterSpacesRepository
        const owner = ownerPrincipalOf(entry.writtenBy.owner)
        const space = {
          id: value.spaceId,
          slug: value.slug,
          createdAt: value.createdAt,
        }
        const claim = yield* spaces.claimArrivingSpaceSlug(owner, space)
        if (claim.displaced !== null)
          yield* announceDisplaced(database, owner, claim.displaced)
        if (claim.held) return
        yield* spaces.upsertUserSpace(owner, {
          id: space.id,
          slug: claim.slug,
          displayName: claim.slug,
          description: null,
          workspaceMode: "isolated",
          workingDirectory: null,
          provenance: null,
          createdAt: space.createdAt,
          updatedAt: space.createdAt,
        })
        yield* treeJoinsDueWhenMainArrives(database, space.id)
      }),
    ).pipe(
      Effect.mapError((error) =>
        error instanceof SpaceOwnerOperationError &&
        error.code === "space_owner_mismatch"
          ? rejectedJournalEntry(
              entry.entryId,
              "A Space owned by one principal cannot be claimed by another.",
            )
          : journalPersistence("A Space could not be placed here.")(error),
      ),
    ),
  resetFold: () => Effect.void,
})

export const commitSpacePlaced = (input: {
  readonly owner: OwnerPrincipalRef
  readonly space: {
    readonly id: string
    readonly slug: string
    readonly createdAt: string
  }
}) =>
  Effect.gen(function* () {
    const value = yield* spacePlacedKind.encode({
      spaceId: input.space.id,
      slug: input.space.slug,
      createdAt: input.space.createdAt,
    })
    yield* (yield* Journal).commit({
      owner: input.owner,
      spaceId: input.space.id,
      kind: SPACE_PLACED,
      subject: input.space.id,
      idempotencyKey: `space-placed:${input.space.id}`,
      input: value,
      author: { kind: "runtime", for: input.owner },
      decide: Effect.succeed([
        {
          kind: spacePlacedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
