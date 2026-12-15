import { makeRevisionStamps } from "#outer/shared/revision-stamps"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { personRef } from "@outer/gate/contracts/context-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { storedTaskOfRow } from "#outer/execution-core/task-rows"
import type { PluginDataCall } from "@outer/authoring/plugin-data"
import { PluginDataRequestSchema } from "@outer/gate/contracts/plugin-data"
import type { RunnerHostMcpRequestResult } from "@outer/services/sandbox"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  SpaceFolderMentionHandleSchema,
  SpaceFolderSpaceIdSchema,
  type SpaceFolder,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Clock, Context, Duration, Effect, Option, Schema } from "effect"
import { loadedPluginCopiesForTask } from "#outer/plugins/loaded-plugins-service"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { ConversationReader } from "#outer/conversation/conversation-reader"
import { History } from "#outer/history/history-service"
import { HistoryQuery } from "#outer/history/history-query"
import { recordHistorySpacesRead } from "#outer/history/history-reads"
import { Journal } from "#outer/journal/journal"
import { personReadsSpaces } from "#outer/journal/read"
import { NativeManagedFileTreeKindMetadata } from "#outer/folders/kind-registry"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"
import { spaceOwnerPrincipalOf } from "#outer/roots/tenancy-owner-repository"
import { personMainMount } from "#outer/spaces/main-mount"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { spaceStanders, spaceStanding } from "#outer/spaces/space-standing"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { readTaskReadRestriction } from "#outer/task/core/read-restriction-record"
import { TaskQueryService } from "#outer/task/queries/service"
import * as NodeCrypto from "@outer/utils/node-crypto"
import * as Crypto from "@outer/utils/crypto"

const JsonInput = Schema.JsonObject
const folderGates = makeKeyedPermits()
const PLUGIN_DATA_REVISIONS_KEPT = 1024
const pluginDataRevisions = makeRevisionStamps(PLUGIN_DATA_REVISIONS_KEPT)

export function pluginDataRevision(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return [
    pluginDataRevisions.of(`space:${input.spaceId}`),
    pluginDataRevisions.of(`person:${input.personId}`),
  ]
}

export const pluginNotesMentionHandle = (pluginId: string) =>
  `plugin-${pluginId}-notes`

function isDocumentPathIn(path: string, directory: string) {
  if (!path.startsWith(directory) || !path.endsWith(".md")) return false
  const relative = path.slice(directory.length)
  if (relative.length === 0 || relative.startsWith("/")) return false
  return relative
    .split("/")
    .every(
      (part) =>
        part.length > 0 &&
        part !== "." &&
        part !== ".." &&
        !part.includes("\0") &&
        !part.includes("\\"),
    )
}

function pluginSpaceDocumentsDirectory(input: {
  readonly pluginId: string
  readonly spaceId: string
  readonly personId: string
}) {
  return loadedPluginCopiesForTask({
    spaceId: input.spaceId,
    personId: input.personId,
  }).pipe(
    Effect.map((plugins) => {
      const match = plugins.find(
        (plugin) =>
          plugin.pluginId === input.pluginId &&
          plugin.places.some(
            (place) => !place.account && place.spaceId === input.spaceId,
          ),
      )
      return (
        match?.artifact.contributions.contributes.spaceDocuments?.directory ??
        null
      )
    }),
  )
}

const PLUGIN_HISTORY_ROWS = 500
const PLUGIN_HISTORY_BYTES = 512 * 1024
const PLUGIN_HISTORY_DEADLINE = Duration.seconds(20)

function available<I, S>(key: Context.Key<I, S>) {
  return Effect.serviceOption(key).pipe(
    Effect.flatMap((service) =>
      Option.isSome(service)
        ? Effect.succeed(service.value)
        : Effect.fail(new Error(`Plugin data requires ${key.key}`)),
    ),
  )
}

type PluginDataScope = {
  readonly pluginId: string
  readonly readOnly?: boolean
} & (
  | { readonly taskId: string }
  | { readonly spaceId: string; readonly personId: string }
)

function pluginDataSubject(scope: PluginDataScope) {
  return Effect.gen(function* () {
    const database = yield* available(SqliteGatewayDatabase)
    const rules = yield* available(SpaceRulesStore)
    if (!("taskId" in scope)) {
      return {
        personId: scope.personId,
        spaceId: scope.spaceId,
        rules: yield* rules.current(scope.spaceId),
        maintenance: false,
        privateTo: undefined,
        restriction: [],
      }
    }
    const row = yield* database.db
      .select()
      .from(taskRows)
      .where(eq(taskRows.taskId, scope.taskId))
      .get()
    if (row === undefined)
      return yield* Effect.fail(new Error("The plugin's Task is missing."))
    const task = yield* storedTaskOfRow(database, row)
    const root = yield* database.db
      .select({ declaredMember: taskRows.declaredMember })
      .from(taskRows)
      .where(eq(taskRows.taskId, task.rootRef.taskId))
      .get()
    return {
      personId: task.identity.personId,
      spaceId: row.spaceId,
      rules: yield* rules.forTask({
        spaceId: row.spaceId,
        pin: task.rules,
        standing: task.standing === true,
      }),
      maintenance:
        task.declaration?.plugin === scope.pluginId && task.settlement === null,
      privateTo: root?.declaredMember ?? undefined,
      restriction: yield* readTaskReadRestriction(database, task.taskId),
    }
  })
}

export const capturePluginData = Effect.gen(function* () {
  const context = yield* Effect.context()
  return (scope: PluginDataScope): PluginDataCall =>
    (operation, input) =>
      Effect.runPromise(
        callPluginData({ ...scope, operation, input }).pipe(
          Effect.provide(context),
        ),
      )
})

function callPluginData(
  input: PluginDataScope & {
    readonly operation: string
    readonly input: unknown
  },
) {
  return Effect.gen(function* () {
    const database = yield* available(SqliteGatewayDatabase)
    const rules = yield* available(SpaceRulesStore)
    const subject = yield* pluginDataSubject(input)
    const actor = personRef(subject.personId)
    const space = yield* database.db
      .select()
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, subject.spaceId))
      .get()
    if (
      space === undefined ||
      (yield* spaceStanding(database, {
        spaceId: space.id,
        contextIdentityId: actor.contextIdentityId,
      })) === null
    )
      return yield* Effect.fail(
        new Error("The person no longer reads this Space."),
      )
    const pin = subject.rules.file.plugins.find(
      (entry) => entry.id === input.pluginId,
    )
    if (pin === undefined)
      return yield* Effect.fail(
        new Error("This Task has not pinned the plugin."),
      )
    const tenancy = spaceOwnerPrincipalOf({
      ownerKind: space.ownerPrincipalKind,
      ownerId: space.ownerPrincipalId,
    })
    const owns = ownerPrincipalRefsEqual(tenancy, actor)
    const shared =
      !owns || (yield* spaceStanders(database, space.id)).length > 1
    const main = yield* Effect.gen(function* () {
      if (shared) return undefined
      const mount = yield* personMainMount(database.db, actor.contextIdentityId)
      if (mount === undefined) return undefined
      const target = yield* database.db
        .select()
        .from(outerUserSpaces)
        .where(eq(outerUserSpaces.id, mount.spaceId))
        .get()
      if (
        target === undefined ||
        target.ownerPrincipalKind !== "context_identity" ||
        target.ownerPrincipalId !== actor.contextIdentityId ||
        (yield* spaceStanders(database, target.id)).length !== 1
      )
        return undefined
      return mount
    })
    const request = yield* Schema.decodeUnknownEffect(JsonInput)(input.input)
    const maintenance = subject.maintenance
    const privateTo = subject.privateTo
    const restriction = subject.restriction
    const writable = Effect.gen(function* () {
      if (input.readOnly === true) return false
      if (!shared) return true
      for (const member of yield* spaceStanders(database, space.id)) {
        if (
          (privateTo !== undefined && privateTo !== member.contextIdentityId) ||
          !(yield* personReadsSpaces(database, {
            contextIdentityId: member.contextIdentityId,
            spaceIds: restriction,
          }))
        )
          return false
      }
      return true
    })
    const mentionHandle = Schema.decodeUnknownSync(
      SpaceFolderMentionHandleSchema,
    )(pluginNotesMentionHandle(input.pluginId))
    const notesIn = (spaceId: string) =>
      Effect.gen(function* () {
        const repository = yield* available(SpaceFolderRepository)
        const folders = yield* repository.list(tenancy, {
          spaceId: Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(spaceId),
        })
        return (
          folders.find((folder) => folder.mentionHandle === mentionHandle) ??
          null
        )
      })
    const restrictedFrom = (folder: SpaceFolder | null) =>
      Effect.gen(function* () {
        if (owns || folder === null) return false
        const repository = yield* available(SpaceFolderRepository)
        return yield* repository
          .assertNotRestricted(actor, folder.folderId)
          .pipe(Effect.isFailure)
      })
    if (input.operation === "scope")
      return {
        spaceId: space.id,
        shared,
        personId: actor.contextIdentityId,
        mainSpaceId: main?.spaceId ?? null,
        isMain: main?.spaceId === space.id,
        options: yield* Schema.decodeUnknownEffect(JsonInput)(
          pin.options ?? {},
        ),
        maintenance,
        writable:
          (yield* writable) &&
          (owns ||
            !(yield* notesIn(space.id).pipe(Effect.flatMap(restrictedFrom)))),
      }
    const named = typeof request.spaceId === "string" ? request.spaceId : null
    const targetId =
      named === null
        ? space.id
        : Option.getOrElse(
            yield* standingSpaceIdOf(actor.contextIdentityId, named).pipe(
              Effect.provideService(SqliteGatewayDatabase, database),
            ),
            () => named,
          )
    if (targetId !== space.id && (shared || targetId !== main?.spaceId))
      return yield* Effect.fail(
        new Error("Plugin data cannot cross this Space boundary."),
      )
    if (targetId !== space.id) {
      const targetRules = yield* rules.current(targetId)
      if (
        !targetRules.file.plugins.some((entry) => entry.id === input.pluginId)
      )
        return yield* Effect.fail(
          new Error("The plugin is off in the requested Space."),
        )
    }
    if (input.operation === "history") {
      if (!maintenance || !("taskId" in input))
        return yield* Effect.fail(
          new Error("Only the plugin's declared Task reads the history."),
        )
      if (typeof request.sql !== "string")
        return yield* Effect.fail(
          new Error("A history read names its query in sql."),
        )
      const history = yield* available(History)
      const query = yield* available(HistoryQuery)
      const spaces =
        request.personal === true && !shared && main?.spaceId === space.id
          ? (yield* history.readableSpaces(actor.contextIdentityId)).map(
              (readable) => readable.spaceId,
            )
          : [space.id]
      const declared = yield* database.db
        .select({ taskId: taskRows.taskId })
        .from(taskRows)
        .where(
          and(
            inArray(taskRows.spaceId, spaces),
            eq(taskRows.taskId, taskRows.rootId),
            sql`json_extract(${taskRows.definitionJson}, '$.declaration.plugin') = ${input.pluginId}`,
          ),
        )
        .all()
      const run = yield* query.run({
        personId: actor.contextIdentityId,
        ask: {
          mode: "query",
          spaces,
          audience: shared ? "space" : "person",
          excludeRoots: declared.map((row) => row.taskId),
          sql: request.sql,
          maxRows: PLUGIN_HISTORY_ROWS,
          maxBytes: PLUGIN_HISTORY_BYTES,
        },
        deadline: PLUGIN_HISTORY_DEADLINE,
        waitForFill: true,
      })
      if (!run.answer.ok)
        return yield* Effect.fail(new Error(run.answer.reason))
      yield* recordHistorySpacesRead({
        reader: { taskId: input.taskId, identity: { spaceId: space.id } },
        spaceIds: spaces,
      }).pipe(
        Effect.provideService(
          TaskQueryService,
          yield* available(TaskQueryService),
        ),
        Effect.provideService(Journal, yield* available(Journal)),
        Effect.provideService(
          ConversationReader,
          yield* available(ConversationReader),
        ),
        Effect.provideService(SqliteGatewayDatabase, database),
        Effect.provide(NodeCrypto.layer),
      )
      return {
        columns: run.answer.columns,
        rows: run.answer.rows,
        truncated: run.answer.truncated,
      }
    }
    const runtime = yield* available(SpaceFolderRuntimeService)
    const headHere = (
      folder: Pick<SpaceFolder, "spaceId" | "folderId">,
      head: SpaceFolderVersion,
    ) =>
      Option.match(manifestAddressOf(head), {
        onNone: () => Effect.void,
        onSome: (manifestAddress) =>
          runtime.ensureManifestContent({
            spaceId: folder.spaceId,
            folderId: folder.folderId,
            manifestAddress,
            preferPairId: null,
          }),
      })
    const documentsDirectory =
      request.folder === true
        ? yield* pluginSpaceDocumentsDirectory({
            pluginId: input.pluginId,
            spaceId: targetId,
            personId: actor.contextIdentityId,
          })
        : null
    const isWorkflowProgramPath = (candidate: string) =>
      /^\.outer\/workflows\/[a-z0-9][a-z0-9._-]{0,63}\.js$/u.test(candidate)
    const repository = yield* available(SpaceFolderRepository)
    const targetSpaceId = Schema.decodeUnknownSync(SpaceFolderSpaceIdSchema)(
      targetId,
    )
    if (input.operation === "list" && request.folder === true) {
      const prefix = yield* Schema.decodeUnknownEffect(Schema.String)(
        request.prefix,
      )
      if (documentsDirectory !== null) {
        if (!prefix.startsWith(documentsDirectory))
          return yield* Effect.fail(
            new Error(
              `This plugin may only list files inside ${documentsDirectory}.`,
            ),
          )
      } else {
        if (!maintenance || targetId !== space.id)
          return yield* Effect.fail(
            new Error("Only a declared Task lists files in the Space folder."),
          )
        if (!prefix.startsWith(".outer/workflows/"))
          return yield* Effect.fail(
            new Error(
              "A plugin may only list workflow programs in the Space folder.",
            ),
          )
      }
      const read = yield* repository.spaceFolder(targetSpaceId)
      if (read === null || (yield* restrictedFrom(read))) return []
      const head = yield* repository.head(tenancy, read.folderId)
      if (head === null) return []
      yield* headHere(read, head)
      const manifest = yield* runtime.spaceFolderManifest(head)
      return manifest.entries
        .filter(
          (entry) =>
            entry.kind === "file" &&
            entry.path.startsWith(prefix) &&
            (documentsDirectory !== null
              ? isDocumentPathIn(entry.path, documentsDirectory)
              : isWorkflowProgramPath(entry.path)),
        )
        .map((entry) => entry.path)
        .sort()
    }
    const held =
      request.folder === true
        ? repository.spaceFolder(targetSpaceId)
        : notesIn(targetId)
    if (input.operation === "read") {
      const name = yield* Schema.decodeUnknownEffect(Schema.String)(
        request.path,
      )
      if (request.folder === true) {
        if (documentsDirectory !== null) {
          if (!isDocumentPathIn(name, documentsDirectory))
            return yield* Effect.fail(
              new Error(
                `This plugin may only read Markdown documents inside ${documentsDirectory}.`,
              ),
            )
        } else {
          if (!maintenance || targetId !== space.id)
            return yield* Effect.fail(
              new Error(
                "Only a declared Task reads files in the Space folder.",
              ),
            )
          if (!isWorkflowProgramPath(name))
            return yield* Effect.fail(
              new Error(
                "A plugin may only read workflow programs in the Space folder.",
              ),
            )
        }
      }
      const read = yield* held
      if (read === null || (yield* restrictedFrom(read))) return null
      const head = yield* repository.head(tenancy, read.folderId)
      if (head === null) return null
      yield* headHere(read, head)
      return (
        (yield* runtime.spaceFolderFile({ version: head, path: name }))
          ?.content ?? null
      )
    }
    if (
      input.operation !== "write" ||
      input.readOnly === true ||
      (request.folder === true && targetId !== space.id)
    )
      return yield* Effect.fail(
        new Error("This plugin data operation is not permitted."),
      )
    if (!(yield* writable))
      return yield* Effect.fail(
        new Error(
          "A private Task cannot write a Folder shared with every Space member.",
        ),
      )
    if (request.folder === true && documentsDirectory === null && !maintenance)
      return yield* Effect.fail(
        new Error("Only a declared Task saves files in the Space folder."),
      )
    const files = yield* Schema.decodeUnknownEffect(
      Schema.Array(
        Schema.Struct({
          path: Schema.String,
          content: Schema.NullOr(Schema.String),
        }),
      ),
    )(request.files)
    if (request.folder === true) {
      if (documentsDirectory !== null) {
        if (
          files.some((file) => !isDocumentPathIn(file.path, documentsDirectory))
        )
          return yield* Effect.fail(
            new Error(
              `This plugin may only write Markdown documents inside ${documentsDirectory}.`,
            ),
          )
      } else if (files.some((file) => !isWorkflowProgramPath(file.path)))
        return yield* Effect.fail(
          new Error(
            "A plugin may only save workflow programs in the Space folder.",
          ),
        )
    }
    const expected =
      request.expected === undefined
        ? []
        : yield* Schema.decodeUnknownEffect(
            Schema.Array(
              Schema.Struct({
                path: Schema.String,
                content: Schema.NullOr(Schema.String),
              }),
            ),
          )(request.expected)
    if (request.folder === true) {
      if (
        documentsDirectory !== null &&
        expected.some(
          (file) => !isDocumentPathIn(file.path, documentsDirectory),
        )
      )
        return yield* Effect.fail(
          new Error(
            `This plugin may only check Markdown documents inside ${documentsDirectory}.`,
          ),
        )
      if (
        documentsDirectory === null &&
        expected.some((file) => !isWorkflowProgramPath(file.path))
      )
        return yield* Effect.fail(
          new Error(
            "A plugin may only check workflow programs in the Space folder.",
          ),
        )
    }
    const key =
      request.folder === true
        ? `${targetId}:space-folder`
        : `${targetId}:${input.pluginId}:false`
    return yield* folderGates.withPermit(
      key,
      Effect.gen(function* () {
        const current = yield* held
        if (request.folder === true && current === null)
          return yield* Effect.fail(
            new Error("This Space has no Space folder to write into."),
          )
        if (yield* restrictedFrom(current))
          return yield* Effect.fail(
            new Error(
              request.folder === true
                ? "The person is restricted from this Space folder."
                : "The person is restricted from this plugin's notes.",
            ),
          )
        const folder =
          current ??
          (yield* runtime.register(
            tenancy,
            {
              spaceId: targetSpaceId,
              displayName: `${input.pluginId} notes`,
              mentionHandle,
              family: "materializable_file_tree",
              boundaryRequirement: null,
              kindId: NativeManagedFileTreeKindMetadata.kindId,
              descriptorSchemaVersion:
                NativeManagedFileTreeKindMetadata.descriptorSchemaVersion,
              descriptor: { initialState: { kind: "empty" } },
              credentialBinding: null,
            },
            { author: actor },
          ))
        const write = Effect.gen(function* () {
          const head = yield* repository.head(tenancy, folder.folderId)
          if (head === null)
            return yield* Effect.fail(
              new Error("The notes Folder has no head."),
            )
          yield* headHere(folder, head)
          for (const file of expected) {
            const content =
              (yield* runtime.spaceFolderFile({
                version: head,
                path: file.path,
              }))?.content ?? null
            if (content !== file.content)
              return yield* Effect.fail(
                new Error(
                  "Plugin notes changed; read their current version before writing.",
                ),
              )
          }
          const crypto = yield* available(Crypto.Crypto)
          const version = yield* runtime.commitSpaceFolderFiles({
            folder: folder,
            head,
            files,
            taskId: "taskId" in input ? input.taskId : null,
            operationId: `plugin-data:${yield* crypto.randomUUIDv4}`,
            author: { kind: "runtime", personId: subject.personId },
            at: new Date(yield* Clock.currentTimeMillis).toISOString(),
          })
          return { versionId: version.ref.versionId }
        })
        const written = yield* write
        pluginDataRevisions.bump(`space:${targetId}`)
        pluginDataRevisions.bump(`person:${subject.personId}`)
        return written
      }),
    )
  }).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Json)),
    Effect.mapError((cause) =>
      cause instanceof Error ? cause : new Error(String(cause)),
    ),
  )
}

export function answerPluginDataRequest(
  input: {
    readonly pluginId: string | undefined
    readonly callId: string
    readonly params: unknown
  } & (
    | { readonly taskId: string }
    | { readonly spaceId: string; readonly personId: string }
  ),
) {
  return Effect.gen(function* () {
    const pluginId = input.pluginId
    if (pluginId === undefined)
      return yield* Effect.fail(
        new Error("Only a plugin's own MCP server reaches its plugin's data."),
      )
    const request = yield* Schema.decodeUnknownEffect(PluginDataRequestSchema)(
      input.params,
      { onExcessProperty: "error" },
    ).pipe(
      Effect.mapError(
        () =>
          new Error(
            "A plugin data request names only its call, an operation and that operation's input.",
          ),
      ),
    )
    if (request.callId !== input.callId)
      return yield* Effect.fail(
        new Error("A plugin data request answers only its own call."),
      )
    const value = yield* callPluginData({
      pluginId,
      ...("taskId" in input
        ? { taskId: input.taskId }
        : { spaceId: input.spaceId, personId: input.personId }),
      operation: request.operation,
      input: request.input,
    })
    const answered: RunnerHostMcpRequestResult = {
      ok: true,
      result: { value },
    }
    return answered
  }).pipe(
    Effect.catch((cause) =>
      Effect.succeed<RunnerHostMcpRequestResult>({
        ok: false,
        code: "plugin_data_refused",
        message: cause.message,
      }),
    ),
  )
}
