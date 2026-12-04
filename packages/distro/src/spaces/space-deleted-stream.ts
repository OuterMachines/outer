import { and, eq } from "drizzle-orm"
import { Effect, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { enqueueCommand } from "#outer/journal/command-outbox"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { defineJournalKind } from "#outer/journal/registry"

const SPACE_DELETED = "space.deleted"
export const SPACE_ERASE_COMMAND = "space.erase"
const SPACE_GONE = "space.gone"

const SpaceDeletedSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  deletedAt: Schema.NonEmptyString,
})

export const spaceDeletedKind = defineJournalKind({
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  kind: SPACE_DELETED,
  consumer:
    "Each of a Space owner's computers erases its own copy of that Space and its Tasks once another of the owner's computers deleted it, so the Space, its Tasks and its conversation are gone on every one of them; an entry on a stream that is not the Space owner's erases nothing.",
  continuity: {
    reader: "person-computers",
    why: "A Space deleted on one computer is erased on each of the person's computers when they hear of it, while the computer that deleted it is asleep.",
  },
  schema: SpaceDeletedSchema,
  subject: (value) => Effect.succeed(value.spaceId),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.subject === value.spaceId &&
    entry.author.kind === "runtime"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Space's deletion names that Space and belongs to its owner's Context stream.",
          ),
        ),
  summary: () => "Deleted a Space.",
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (entry.scope.kind !== "context") return
      const owned = yield* database.db
        .select({ id: outerUserSpaces.id })
        .from(outerUserSpaces)
        .where(
          and(
            eq(outerUserSpaces.id, value.spaceId),
            eq(outerUserSpaces.ownerPrincipalKind, "context_identity"),
            eq(
              outerUserSpaces.ownerPrincipalId,
              entry.scope.context.contextIdentityId,
            ),
          ),
        )
        .get()
        .pipe(Effect.mapError(journalPersistence("The Spaces are unreadable.")))
      if (owned === undefined) return
      yield* enqueueCommand(database, {
        commandId: `${SPACE_ERASE_COMMAND}:${entry.entryId}`,
        kind: SPACE_ERASE_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: value.spaceId,
        payload: { spaceId: value.spaceId },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Erasing the Space deleted on another computer could not be queued.",
          ),
        ),
      )
    }),
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})

const SpaceGoneSchema = Schema.Struct({
  spaceId: Schema.NonEmptyString,
  ownerComputer: Schema.NonEmptyString,
  heardAt: Schema.NonEmptyString,
})

export const spaceGoneKind = defineJournalKind({
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  kind: SPACE_GONE,
  consumer:
    "Each computer of a person who stood in someone else's Space erases its own copy of that Space once one of that person's computers heard from one of the owner's computers that the owner deleted it; a computer where the Space's owner is a person of its own erases nothing.",
  continuity: {
    reader: "person-computers",
    why: "A member's computer that hears its Space was deleted tells the member's other computers, which may only ever reach that computer, while the owner's computers are away.",
  },
  schema: SpaceGoneSchema,
  subject: (value) => Effect.succeed(value.spaceId),
  validate: ({ entry, value }) =>
    entry.scope.kind === "context" &&
    entry.subject === value.spaceId &&
    entry.author.kind === "runtime"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A Space's going names that Space and belongs to the Context stream of a person who stood in it.",
          ),
        ),
  summary: () => "A Space this person stood in was deleted by its owner.",
  admitted: ({ entry, value, database }) =>
    Effect.gen(function* () {
      const held = yield* database.db
        .select({
          ownerKind: outerUserSpaces.ownerPrincipalKind,
          ownerId: outerUserSpaces.ownerPrincipalId,
        })
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, value.spaceId))
        .get()
        .pipe(Effect.mapError(journalPersistence("The Spaces are unreadable.")))
      if (held === undefined || held.ownerKind !== "context_identity") return
      const ownerHere = yield* database.db
        .select({ id: outerLocalAuthContextBindings.contextIdentityId })
        .from(outerLocalAuthContextBindings)
        .where(
          and(
            eq(outerLocalAuthContextBindings.contextIdentityId, held.ownerId),
            eq(outerLocalAuthContextBindings.status, "active"),
          ),
        )
        .get()
        .pipe(
          Effect.mapError(
            journalPersistence("The people of this computer are unreadable."),
          ),
        )
      if (ownerHere !== undefined) return
      yield* enqueueCommand(database, {
        commandId: `${SPACE_ERASE_COMMAND}:${entry.entryId}`,
        kind: SPACE_ERASE_COMMAND,
        sourceEntryId: entry.entryId,
        sourceTaskId: null,
        target: value.spaceId,
        payload: { spaceId: value.spaceId },
      }).pipe(
        Effect.mapError(
          journalPersistence(
            "Erasing the Space its owner deleted could not be queued.",
          ),
        ),
      )
    }),
  fold: () => Effect.void,
  resetFold: () => Effect.void,
})
