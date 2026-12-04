import {
  SPACE_REFS_SCHEMA_VERSION,
  SpaceMountPresentationSchema,
} from "@outer/gate/contracts/space-refs"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm"
import { Clock, Effect, Schema } from "effect"
import {
  outerSpaceMountRemovals,
  outerSpaceMounts,
} from "#outer/database/space-mount-schema"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import {
  journalPersistence,
  journalRefusal,
  type JournalEntry,
} from "#outer/journal/entry"
import { mergeableSettingOutranks } from "#outer/journal/mergeable-setting"
import { defineJournalKind } from "#outer/journal/registry"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { outerCommandOutbox } from "#outer/database/command-outbox-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { readJournalContent } from "#outer/journal/content"
import { announceArrivedSpaceTreeChange } from "#outer/spaces/space-tree-arrivals"

const SPACE_MOUNT_SET = "space.mount.set"
const SPACE_MOUNT_REMOVED = "space.mount.removed"
export const SPACE_RESUME_COMMAND = "space.resume"
export const SPACE_TREE_JOINS_COMMAND = "space.tree.joins"

const MountText = Schema.String.check(Schema.isMinLength(1))

export function treeJoinsDueWhenMainArrives(
  database: SqliteGatewayDatabaseService,
  spaceId: string,
) {
  return Effect.gen(function* () {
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
}

export const SpaceMountSetSchema = Schema.Struct({
  mountId: MountText,
  spaceId: MountText,
  owner: OwnerPrincipalRefSchema,
  parentMountId: Schema.NullOr(MountText),
  position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  presentation: Schema.optional(SpaceMountPresentationSchema),
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  createdAt: MountText,
})
export type SpaceMountSet = Schema.Schema.Type<typeof SpaceMountSetSchema>

const SpaceMountRemovedSchema = Schema.Struct({
  mountId: MountText,
  spaceId: MountText,
  revision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(2)),
})

const viewerOf = (entry: JournalEntry) =>
  entry.scope.kind === "context"
    ? Effect.succeed(entry.scope.context.contextIdentityId)
    : Effect.fail(
        journalRefusal(
          "domain_refused",
          "A mount belongs to its viewer's own Context stream.",
        ),
      )

const mountKind = {
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
} as const

const removed = (
  database: SqliteGatewayDatabaseService,
  viewer: string,
  mountId: string,
) =>
  database.db
    .select({ mountId: outerSpaceMountRemovals.mountId })
    .from(outerSpaceMountRemovals)
    .where(
      and(
        eq(outerSpaceMountRemovals.viewerPrincipalId, viewer),
        eq(outerSpaceMountRemovals.mountId, mountId),
      ),
    )
    .get()
    .pipe(
      Effect.map((row) => row !== undefined),
      Effect.mapError(journalPersistence("The mount removals are unreadable.")),
    )

const resetMountFold = (database: SqliteGatewayDatabaseService) =>
  Effect.gen(function* () {
    yield* database.db.run(sql`PRAGMA defer_foreign_keys = ON`)
    yield* database.db.delete(outerSpaceMountRemovals).run()
    yield* database.db.delete(outerSpaceMounts).run()
  }).pipe(
    Effect.mapError(journalPersistence("The mount fold could not be reset.")),
  )

const announceTreeArrival = (input: {
  readonly viewer: string
  readonly parentMountIds: ReadonlyArray<string | null>
  readonly database: SqliteGatewayDatabaseService
}) =>
  announceArrivedSpaceTreeChange(input).pipe(
    Effect.mapError(
      journalPersistence("The mount's parent Spaces could not be read."),
    ),
  )

export const spaceMountSetKind = defineJournalKind({
  ...mountKind,
  kind: SPACE_MOUNT_SET,
  consumer:
    "The person's Space tree (the mount fold) on every computer of the person, which Main delegates over and the client draws, and the Space's owner, so every computer of the person holds the mounted Space from that owner with no per-Space step; a person asks when a Space joined their tree and where.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers holds the mounted Space from its owner and draws it in the person's Space tree while the computer that mounted it is asleep.",
  },
  schema: SpaceMountSetSchema,
  subject: (value) => Effect.succeed(value.mountId),
  validate: ({ entry, value }) =>
    viewerOf(entry).pipe(
      Effect.andThen(
        entry.content.length === (value.presentation === undefined ? 1 : 0)
          ? Effect.void
          : Effect.fail(
              journalRefusal(
                "domain_refused",
                "A mount carries its presentation inline or as one content object.",
              ),
            ),
      ),
    ),
  summary: ({ value }) =>
    value.revision === 1
      ? `Mounted the Space ${value.spaceId} in the tree.`
      : `Moved the Space ${value.spaceId} in the tree.`,
  fold: ({ entry, value, database, localComputerId }) =>
    Effect.gen(function* () {
      const viewer = yield* viewerOf(entry)
      if (yield* removed(database, viewer, value.mountId)) return
      const presentation =
        value.presentation ??
        (yield* Effect.gen(function* () {
          const content = yield* readJournalContent({
            database,
            digests: entry.content,
          })
          return yield* Schema.decodeUnknownEffect(
            SpaceMountPresentationSchema,
          )(content.get(entry.content[0] ?? "")).pipe(
            Effect.mapError((cause) =>
              journalRefusal(
                "content_missing",
                "The mount's presentation content is unavailable or invalid.",
                cause,
              ),
            ),
          )
        }))
      const current = yield* database.db
        .select({
          revision: outerSpaceMounts.revision,
          entryId: outerSpaceMounts.entryId,
          parentMountId: outerSpaceMounts.parentMountId,
        })
        .from(outerSpaceMounts)
        .where(
          and(
            eq(outerSpaceMounts.mountId, value.mountId),
            eq(outerSpaceMounts.viewerPrincipalId, viewer),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(journalPersistence("The mount fold is unreadable.")),
        )
      const arrived =
        localComputerId !== null &&
        entry.admittedBy.computer.computerId !== localComputerId
      if (current !== undefined) {
        if (
          !mergeableSettingOutranks(
            { revision: value.revision, entryId: entry.entryId },
            current,
          )
        )
          return
        if (arrived)
          yield* announceTreeArrival({
            viewer,
            parentMountIds: [current.parentMountId, value.parentMountId],
            database,
          })
        yield* database.db
          .update(outerSpaceMounts)
          .set({
            parentMountId: value.parentMountId,
            position: value.position,
            presentationJson: JSON.stringify(presentation),
            revision: value.revision,
            entryId: entry.entryId,
          })
          .where(
            and(
              eq(outerSpaceMounts.mountId, value.mountId),
              eq(outerSpaceMounts.viewerPrincipalId, viewer),
            ),
          )
          .run()
          .pipe(
            Effect.mapError(
              journalPersistence("The mount fold could not be written."),
            ),
          )
        return
      }
      yield* database.db
        .insert(outerSpaceMounts)
        .values({
          mountId: value.mountId,
          schemaVersion: SPACE_REFS_SCHEMA_VERSION,
          viewerPrincipalKind: "context_identity",
          viewerPrincipalId: viewer,
          spaceId: value.spaceId,
          parentMountId: value.parentMountId,
          position: value.position,
          presentationJson: JSON.stringify(presentation),
          revision: value.revision,
          entryId: entry.entryId,
          createdAt: value.createdAt,
        })
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("The mount fold could not be written."),
          ),
        )
      if (arrived)
        yield* announceTreeArrival({
          viewer,
          parentMountIds: [value.parentMountId],
          database,
        })
    }),
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const viewer = yield* viewerOf(entry)
      if (value.revision !== 1) return
      if (value.parentMountId === null) {
        yield* enqueueCommand(database, {
          commandId: `${SPACE_TREE_JOINS_COMMAND}:${entry.entryId}`,
          kind: SPACE_TREE_JOINS_COMMAND,
          sourceEntryId: entry.entryId,
          sourceTaskId: null,
          target: viewer,
          payload: { viewer },
        }).pipe(
          Effect.mapError(
            journalPersistence(
              "Placing the Spaces the person stands in under their Main could not be queued with it.",
            ),
          ),
        )
        return
      }
      const archivedBefore = yield* database.db
        .select({ spaceId: outerSpaceMountRemovals.spaceId })
        .from(outerSpaceMountRemovals)
        .innerJoin(
          outerUserSpaces,
          and(
            eq(outerUserSpaces.id, outerSpaceMountRemovals.spaceId),
            eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
            eq(outerUserSpaces.ownerPrincipalId, viewer),
          ),
        )
        .where(
          and(
            eq(outerSpaceMountRemovals.viewerPrincipalId, viewer),
            eq(outerSpaceMountRemovals.spaceId, value.spaceId),
          ),
        )
        .limit(1)
        .all()
        .pipe(
          Effect.mapError(
            journalPersistence("The mount removals are unreadable."),
          ),
        )
      if (archivedBefore.length === 0) return
      yield* enqueueCommand(database, {
        commandId: `${SPACE_RESUME_COMMAND}:${entry.entryId}`,
        kind: SPACE_RESUME_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: value.spaceId,
        payload: { spaceId: value.spaceId },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Resuming the Space could not be queued with its mount.",
          ),
        ),
      )
    }),
  resetFold: resetMountFold,
})

export const spaceMountRemovedKind = defineJournalKind({
  ...mountKind,
  kind: SPACE_MOUNT_REMOVED,
  consumer:
    "The person's Space tree (the mount fold) on every computer of the person, where the removal outlasts any earlier placement of the same mount arriving later; a person asks when a Space left their tree.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers drops the Space from the person's tree, and keeps it dropped when an older placement arrives later, while the computer that removed it is asleep.",
  },
  schema: SpaceMountRemovedSchema,
  subject: (value) => Effect.succeed(value.mountId),
  validate: ({ entry }) => viewerOf(entry).pipe(Effect.asVoid),
  summary: () => "Removed a Space from the tree.",
  fold: ({ entry, value, database, localComputerId }) =>
    Effect.gen(function* () {
      const viewer = yield* viewerOf(entry)
      if (
        localComputerId !== null &&
        entry.admittedBy.computer.computerId !== localComputerId
      )
        yield* announceTreeArrival({
          viewer,
          parentMountIds: [
            (yield* database.db
              .select({ parentMountId: outerSpaceMounts.parentMountId })
              .from(outerSpaceMounts)
              .where(
                and(
                  eq(outerSpaceMounts.mountId, value.mountId),
                  eq(outerSpaceMounts.viewerPrincipalId, viewer),
                ),
              )
              .get()
              .pipe(
                Effect.mapError(
                  journalPersistence("The mount fold is unreadable."),
                ),
              ))?.parentMountId ?? null,
          ],
          database,
        })
      yield* database.db
        .insert(outerSpaceMountRemovals)
        .values({
          mountId: value.mountId,
          viewerPrincipalId: viewer,
          spaceId: value.spaceId,
        })
        .onConflictDoNothing()
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("The mount removal could not be written."),
          ),
        )
      yield* database.db
        .delete(outerSpaceMounts)
        .where(
          and(
            eq(outerSpaceMounts.mountId, value.mountId),
            eq(outerSpaceMounts.viewerPrincipalId, viewer),
          ),
        )
        .run()
        .pipe(
          Effect.mapError(
            journalPersistence("The mount fold could not be written."),
          ),
        )
    }),
  resetFold: resetMountFold,
})

export const spaceMountKinds = [
  spaceMountSetKind,
  spaceMountRemovedKind,
] as const
