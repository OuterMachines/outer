import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type UserSetupStateUpdateCommand,
  UserSetupStateSchema,
  USER_SETUP_SUBJECT,
} from "@outer/gate/contracts/user-setup"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { eq } from "drizzle-orm"
import { Effect, PubSub } from "effect"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { outerUserSetupState } from "#outer/database/user-setup-schema"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import { defineJournalKind } from "#outer/journal/registry"
import { nextUserSetupState } from "#outer/users/user-setup-repository"

const USER_SETUP_RECORDED = "person.setup.recorded"

const setupChangeHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function openUserSetupChangeHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const existing = setupChangeHubs.get(database.db)
    if (existing !== undefined) return existing
    const hub = yield* PubSub.unbounded<string>()
    const raced = setupChangeHubs.get(database.db)
    if (raced !== undefined) return raced
    setupChangeHubs.set(database.db, hub)
    return hub
  })
}

export const userSetupRecordedKind = defineJournalKind({
  kind: USER_SETUP_RECORDED,
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Each of the person's computers reads whether the person completed, skipped or reset setup, so a Space the person opens on any of their computers starts without asking for setup again; a person asks when they finished setup.",
  continuity: {
    reader: "person-computers",
    why: "Each of the person's computers opens a Space without asking for setup again once the person completed or skipped it, while the computer they did it on is asleep.",
  },
  schema: UserSetupStateSchema,
  subject: () => Effect.succeed(USER_SETUP_SUBJECT),
  validate: ({ entry }) =>
    entry.scope.kind === "context" && entry.author.kind === "person"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A person's setup is recorded by that person on their own Context stream.",
          ),
        ),
  summary: ({ value }) => `Setup is ${value.status}.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (entry.scope.kind !== "context") return
      const personId = entry.scope.context.contextIdentityId
      const held = yield* database.db
        .select({ updatedAt: outerUserSetupState.updatedAt })
        .from(outerUserSetupState)
        .where(eq(outerUserSetupState.personId, personId))
        .get()
      if (held !== undefined && held.updatedAt > entry.authoredAt) return
      const values = {
        status: value.status,
        flowVersion: value.flowVersion,
        completedAt: value.completedAt,
        skippedAt: value.skippedAt,
        updatedAt: entry.authoredAt,
      }
      yield* database.db
        .insert(outerUserSetupState)
        .values({ personId, ...values })
        .onConflictDoUpdate({
          target: outerUserSetupState.personId,
          set: values,
        })
      yield* afterSqliteTransactionCommit(
        openUserSetupChangeHub(database).pipe(
          Effect.flatMap((hub) => PubSub.publish(hub, personId)),
          Effect.asVoid,
        ),
        database,
        `user-setup:${personId}`,
      )
    }).pipe(
      Effect.mapError(
        journalPersistence("The person's setup could not be kept."),
      ),
    ),
  resetFold: (database) =>
    database.db
      .delete(outerUserSetupState)
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The people's setup could not be cleared."),
        ),
      ),
})

export function recordUserSetup(input: {
  readonly personId: string
  readonly command: UserSetupStateUpdateCommand
  readonly at: string
}) {
  return Effect.gen(function* () {
    const next = nextUserSetupState(input.command, input.at)
    const value = yield* userSetupRecordedKind.encode(next)
    yield* (yield* Journal).commit({
      owner: personRef(input.personId),
      kind: USER_SETUP_RECORDED,
      subject: USER_SETUP_SUBJECT,
      idempotencyKey: `${USER_SETUP_RECORDED}:${input.personId}:${input.at}`,
      input: value,
      author: { kind: "person", personId: input.personId },
      decide: Effect.succeed([
        {
          kind: userSetupRecordedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
    return next
  })
}
