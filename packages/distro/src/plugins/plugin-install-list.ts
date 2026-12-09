import { personRef } from "@outer/gate/contracts/context-identity"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import { type SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { and, eq } from "drizzle-orm"
import { Clock, Effect, PubSub, Schema } from "effect"
import { outerLocalAuthContextBindings } from "#outer/database/context-identity-schema"
import {
  outerPluginDataDeletions,
  outerPluginInstalls,
} from "#outer/database/plugin-store-schema"
import { outerUsers } from "#outer/database/sign-in-schema"
import { afterSqliteTransactionCommit } from "#outer/database/sqlite-transaction"
import { journalPersistence, journalRefusal } from "#outer/journal/entry"
import { Journal } from "#outer/journal/journal-service"
import { defineJournalKind } from "#outer/journal/registry"

const PLUGIN_INSTALL_CHANGED = "person.plugin.install-changed"

const PluginInstallChangeSchema = Schema.Struct({
  pluginId: Schema.NonEmptyString,
  installed: Schema.Boolean,
  wantedChecksum: Schema.NullOr(GatewayContentAddressSchema),
  decidedOn: ComputerIdSchema,
})
type PluginInstallChange = Schema.Schema.Type<typeof PluginInstallChangeSchema>

const revisions = new WeakMap<object, number>()
const changeHubs = new WeakMap<object, PubSub.PubSub<string>>()

export function pluginStoreRevision(database: SqliteGatewayDatabaseService) {
  return revisions.get(database.db) ?? 0
}

export function bumpPluginStoreRevision(
  database: SqliteGatewayDatabaseService,
) {
  return afterSqliteTransactionCommit(
    Effect.sync(() => {
      revisions.set(database.db, pluginStoreRevision(database) + 1)
    }),
    database,
    "plugin-store-revision",
  )
}

export function openPluginInstallHub(database: SqliteGatewayDatabaseService) {
  return Effect.gen(function* () {
    const held = changeHubs.get(database.db)
    if (held !== undefined) return held
    const hub = yield* PubSub.unbounded<string>()
    const raced = changeHubs.get(database.db)
    if (raced !== undefined) return raced
    changeHubs.set(database.db, hub)
    return hub
  })
}

export function personIsGatewayAdmin(
  database: SqliteGatewayDatabaseService,
  personId: string,
) {
  return database.db
    .select({ role: outerUsers.role, status: outerUsers.status })
    .from(outerUsers)
    .innerJoin(
      outerLocalAuthContextBindings,
      eq(outerLocalAuthContextBindings.localAuthUserId, outerUsers.id),
    )
    .where(
      and(
        eq(outerLocalAuthContextBindings.contextIdentityId, personId),
        eq(outerLocalAuthContextBindings.status, "active"),
      ),
    )
    .get()
    .pipe(Effect.map((row) => row?.role === "admin" && row.status === "active"))
}

export const pluginInstallChangedKind = defineJournalKind({
  kind: PLUGIN_INSTALL_CHANGED,
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Each computer an admin holds reads which plugins that admin installed or removed and which build they asked for, and keeps the newest decision for each plugin; a person asks what is installed on their Outer.",
  continuity: {
    reader: "person-computers",
    why: "Each computer an admin holds installs or removes the plugins that admin chose, at the build they asked for, while the computer they chose it on is asleep.",
  },
  schema: PluginInstallChangeSchema,
  subject: (value) => Effect.succeed(value.pluginId),
  validate: ({ entry }) =>
    entry.scope.kind === "context" && entry.author.kind === "person"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "A plugin's install is recorded by the person who decided it, on their own Context stream.",
          ),
        ),
  summary: ({ value }) =>
    `${value.pluginId} is ${value.installed ? "installed" : "removed"}.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (entry.scope.kind !== "context") return
      const decidedBy = entry.scope.context.contextIdentityId
      if (!(yield* personIsGatewayAdmin(database, decidedBy))) return
      const held = yield* database.db
        .select({ decidedAt: outerPluginInstalls.decidedAt })
        .from(outerPluginInstalls)
        .where(eq(outerPluginInstalls.pluginId, value.pluginId))
        .get()
      if (held !== undefined && held.decidedAt > entry.authoredAt) return
      const values = {
        installed: value.installed,
        wantedChecksum: value.wantedChecksum,
        decidedBy,
        decidedOn: value.decidedOn,
        decidedAt: entry.authoredAt,
      }
      yield* database.db
        .insert(outerPluginInstalls)
        .values({ pluginId: value.pluginId, ...values })
        .onConflictDoUpdate({
          target: outerPluginInstalls.pluginId,
          set: values,
        })
      yield* bumpPluginStoreRevision(database)
      yield* afterSqliteTransactionCommit(
        openPluginInstallHub(database).pipe(
          Effect.flatMap((hub) => PubSub.publish(hub, value.pluginId)),
          Effect.asVoid,
        ),
        database,
        `plugin-install:${value.pluginId}`,
      )
    }).pipe(
      Effect.mapError(
        journalPersistence("The plugin's install could not be kept."),
      ),
    ),
  resetFold: (database) =>
    database.db
      .delete(outerPluginInstalls)
      .pipe(
        Effect.asVoid,
        Effect.mapError(
          journalPersistence("The installed plugins could not be cleared."),
        ),
      ),
})

const PLUGIN_DATA_DELETED = "person.plugin.data-deleted"

const PluginDataDeletedSchema = Schema.Struct({
  pluginId: Schema.NonEmptyString,
  decidedOn: ComputerIdSchema,
})

export const pluginDataDeletedKind = defineJournalKind({
  kind: PLUGIN_DATA_DELETED,
  version: 1,
  group: "configuration",
  scope: "context",
  disclosure: "private",
  consumer:
    "Each computer an admin holds deletes its own accounts, tokens and saved data of a plugin that admin asked to delete; a person asks what was deleted on their Outer.",
  continuity: {
    reader: "person-computers",
    why: "Each computer an admin holds deletes its own accounts, tokens and saved data of the plugin the admin asked to delete, while the computer they asked on is asleep.",
  },
  schema: PluginDataDeletedSchema,
  subject: (value) => Effect.succeed(value.pluginId),
  validate: ({ entry }) =>
    entry.scope.kind === "context" && entry.author.kind === "person"
      ? Effect.void
      : Effect.fail(
          journalRefusal(
            "invalid_entry",
            "Deleting a plugin's data is recorded by the person who decided it, on their own Context stream.",
          ),
        ),
  summary: ({ value }) => `${value.pluginId}'s data is deleted.`,
  fold: ({ entry, value, database }) =>
    Effect.gen(function* () {
      if (entry.scope.kind !== "context") return
      const decidedBy = entry.scope.context.contextIdentityId
      if (!(yield* personIsGatewayAdmin(database, decidedBy))) return
      yield* database.db
        .insert(outerPluginDataDeletions)
        .values({
          pluginId: value.pluginId,
          decidedAt: entry.authoredAt,
          decidedBy,
        })
        .onConflictDoNothing()
      yield* afterSqliteTransactionCommit(
        openPluginInstallHub(database).pipe(
          Effect.flatMap((hub) => PubSub.publish(hub, value.pluginId)),
          Effect.asVoid,
        ),
        database,
        `plugin-data-deleted:${value.pluginId}`,
      )
    }).pipe(
      Effect.mapError(
        journalPersistence("The plugin's data deletion could not be kept."),
      ),
    ),
  resetFold: () => Effect.void,
})

export function recordPluginDataDeleted(input: {
  readonly personId: string
  readonly pluginId: string
  readonly decidedOn: string
}) {
  return Effect.gen(function* () {
    const value = yield* pluginDataDeletedKind.encode({
      pluginId: input.pluginId,
      decidedOn: yield* Schema.decodeUnknownEffect(ComputerIdSchema)(
        input.decidedOn,
      ),
    })
    const at = yield* Clock.currentTimeMillis
    yield* (yield* Journal).commit({
      owner: personRef(input.personId),
      kind: PLUGIN_DATA_DELETED,
      subject: input.pluginId,
      idempotencyKey: `${PLUGIN_DATA_DELETED}:${input.personId}:${input.pluginId}:${at}`,
      input: value,
      author: { kind: "person", personId: input.personId },
      decide: Effect.succeed([
        {
          kind: pluginDataDeletedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

export function recordPluginInstall(input: {
  readonly personId: string
  readonly change: PluginInstallChange
}) {
  return Effect.gen(function* () {
    const value = yield* pluginInstallChangedKind.encode(input.change)
    const at = yield* Clock.currentTimeMillis
    yield* (yield* Journal).commit({
      owner: personRef(input.personId),
      kind: PLUGIN_INSTALL_CHANGED,
      subject: input.change.pluginId,
      idempotencyKey: `${PLUGIN_INSTALL_CHANGED}:${input.personId}:${input.change.pluginId}:${at}`,
      input: value,
      author: { kind: "person", personId: input.personId },
      decide: Effect.succeed([
        {
          kind: pluginInstallChangedKind,
          value,
          changes: [],
          causes: [],
          content: [],
        },
      ]),
    })
  })
}

export type PluginInstallRow = typeof outerPluginInstalls.$inferSelect

export function pluginInstallRows(database: SqliteGatewayDatabaseService) {
  return database.db
    .select()
    .from(outerPluginInstalls)
    .all()
    .pipe(
      Effect.map(
        (rows): ReadonlyMap<string, PluginInstallRow> =>
          new Map(rows.map((row) => [row.pluginId, row])),
      ),
    )
}

export function pluginIsInstalled(
  plugin: { readonly isDefault: boolean } | undefined,
  row: PluginInstallRow | undefined,
) {
  return row?.installed ?? plugin?.isDefault ?? false
}
