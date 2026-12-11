import {
  SpaceFolderIdSchema,
  SpaceFolderVersionIdSchema,
} from "@outer/gate/contracts/space-folders"
import type { SpacePluginPin } from "@outer/gate/contracts/space-rules"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, eq, inArray, sql } from "drizzle-orm"
import { Cause, Clock, Data, Effect, Option, Schema, Stream } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import {
  outerPluginVersionAnswers,
  outerRequestTaskProjection,
} from "#outer/database/task-schema"
import { toInteractionRecord } from "#outer/runtime/interaction-repository"
import { removeSealedTree } from "#outer/folders/current-tree-files"
import { LocalComputerIdentity } from "#outer/computers/local-computer-identity"
import {
  changeSpacePins,
  pluginMentionHandle,
} from "#outer/plugins/plugin-folders"
import { sealEditedPlugin } from "#outer/plugins/edited-plugin-seal"
import {
  isSourcePluginFolder,
  sourcePluginFiles,
  sourcePluginFingerprint,
} from "#outer/plugins/source-plugin-artifact"
import {
  openFolderHeadHub,
  type FolderHeadChange,
} from "#outer/folders/folder-head-changes"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { spaceAdministrator } from "#outer/spaces/space-standing"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { answerApproves } from "#outer/task/authority/request-approval"
import { findRequestTask } from "#outer/task/core/request-review"
import { TaskInteractionService } from "#outer/task/ingress/interaction-delivery"
import { TaskQueryService } from "#outer/task/queries/service"

const decodeVersionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)
const decodeFolderId = Schema.decodeUnknownSync(SpaceFolderIdSchema)
const decodePluginVersion = Schema.decodeUnknownOption(
  Schema.Struct({
    spaceId: Schema.String,
    folderId: Schema.String,
    fromVersion: Schema.String,
    checksum: Schema.String,
  }),
)
function pluginFolderChecksum(root: string) {
  return Effect.gen(function* () {
    const filesChecksum = sourcePluginFiles(root).pipe(
      Effect.flatMap((held) => sourcePluginFingerprint(held.files)),
      Effect.map((fingerprint) => `sha256:${fingerprint}`),
    )
    if (yield* isSourcePluginFolder(root)) return yield* filesChecksum
    return yield* sealEditedPlugin(root).pipe(
      Effect.map((sealed) =>
        sealed === null ? null : `sha256:${sealed.fingerprint}`,
      ),
      Effect.catch(() => filesChecksum),
    )
  })
}

function pluginVersionRequestId(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly folderId: string
  readonly checksum: string
}) {
  return durableIdentityDigest("plugin-version-request.v1", [
    input.taskId,
    input.spaceId,
    input.folderId,
    input.checksum,
  ]).pipe(Effect.map((digest) => `plugin-version:${digest}`))
}

export class SpacePinsUnread extends Data.TaggedError("SpacePinsUnread")<{
  readonly message: string
  readonly cause: unknown
}> {}

const pinsInSpace = (spaceId: string) =>
  SpaceRulesStore.use((rules) => rules.current(spaceId)).pipe(
    Effect.map((view): ReadonlyArray<SpacePluginPin> => view.file.plugins),
    Effect.catchIf(
      (cause) =>
        cause.code === "rules_missing" || cause.code === "space_missing",
      () => Effect.succeed<ReadonlyArray<SpacePluginPin>>([]),
    ),
    Effect.mapError(
      (cause) =>
        new SpacePinsUnread({
          message:
            "The Space's pinned plugins could not be read, so whether this plugin edit moves a version the Space pins is not known and nobody was asked.",
          cause,
        }),
    ),
  )

const spaceOwnerOf = (spaceId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const space = yield* database.db
      .select({
        kind: outerUserSpaces.ownerPrincipalKind,
        id: outerUserSpaces.ownerPrincipalId,
      })
      .from(outerUserSpaces)
      .where(eq(outerUserSpaces.id, spaceId))
      .get()
    return space === undefined
      ? undefined
      : {
          owner: space,
          administrator: yield* spaceAdministrator(database, space),
        }
  })

const pinUsedIn = (input: {
  readonly spaceId: string
  readonly folderId: string
}) =>
  Effect.gen(function* () {
    const own = yield* pinsInSpace(input.spaceId)
    const edited = own.find((pin) => pin.edited?.folder === input.folderId)
    if (edited !== undefined) return { pin: edited }
    const repository = yield* SpaceFolderRepository
    const folderId = decodeFolderId(input.folderId)
    const folder = yield* repository
      .get(yield* repository.ownerForFolder(folderId), folderId)
      .pipe(Effect.orElseSucceed(() => null))
    if (folder === null) return undefined
    const named = own.find(
      (pin) => pluginMentionHandle(pin.id) === folder.mentionHandle,
    )
    return named === undefined ? undefined : { pin: named }
  })

export function askPluginVersionMoves(input: {
  readonly taskId: string
  readonly spaceId: string
  readonly copies: ReadonlyArray<{
    readonly folderId: string
    readonly baseVersionId: string
    readonly sealedVersionId: string
  }>
}) {
  return Effect.gen(function* () {
    const task = yield* (yield* TaskQueryService).getTaskRecord(input.taskId)
    if (Option.isNone(task)) return false
    let waiting = false
    for (const copy of input.copies) {
      const used = yield* pinUsedIn({
        spaceId: input.spaceId,
        folderId: copy.folderId,
      })
      if (used === undefined) continue
      const checksum = (yield* versionOf({
        folderId: copy.folderId,
        versionId: copy.sealedVersionId,
      })).checksum
      if (checksum === null || checksum === used.pin.edited?.checksum) continue
      const base =
        used.pin.edited?.version === copy.baseVersionId
          ? used.pin.edited.checksum
          : (yield* versionOf({
              folderId: copy.folderId,
              versionId: copy.baseVersionId,
            })).checksum
      if (checksum === base) continue
      const id = yield* pluginVersionRequestId({
        taskId: input.taskId,
        spaceId: input.spaceId,
        folderId: copy.folderId,
        checksum,
      })
      const existing = yield* findRequestTask({
        rootId: task.value.rootRef.taskId,
        requestId: id,
      })
      if (Option.isSome(existing)) {
        waiting ||= existing.value.settlement?.lifecycle !== "terminal"
        continue
      }
      const owner = (yield* spaceOwnerOf(input.spaceId))?.administrator
      if (owner === undefined) continue
      const at = new Date(yield* Clock.currentTimeMillis).toISOString()
      yield* (yield* TaskInteractionService).request({
        requester: "plugin-version",
        forTask: input.taskId,
        interaction: {
          id,
          personId: task.value.identity.personId,
          kind: "permission",
          status: "pending",
          response: null,
          createdAt: at,
          updatedAt: at,
          payload: {
            addressee: {
              kind: "person",
              principals: [
                { kind: "context_identity", contextIdentityId: owner },
              ],
            },
            pluginVersion: {
              spaceId: input.spaceId,
              pluginId: used.pin.id,
              folderId: copy.folderId,
              fromVersion: used.pin.edited?.version ?? copy.baseVersionId,
              checksum,
            },
            presentation: {
              message: `Run the version of ${used.pin.id} this Task edited (${checksum}) in this Space? Until you approve, this Space keeps running the build it has. Every other Space keeps the build it runs.`,
              options: [
                { id: "approve", label: "Run the edited version" },
                { id: "deny", label: "Keep the current version" },
              ],
            },
            optionResolution: {
              approve: { outcome: "grant" },
              deny: { outcome: "reject" },
            },
          },
        },
      })
      waiting = true
    }
    return waiting
  })
}

const versionOf = (change: {
  readonly folderId: string
  readonly versionId: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem
      const path = yield* Path
      const folders = yield* SpaceFolderRepository
      const folderId = decodeFolderId(change.folderId)
      const owner = yield* folders.ownerForFolder(folderId)
      const folder = yield* folders.get(owner, folderId)
      const version = yield* folders.getVersion(
        owner,
        decodeVersionId(change.versionId),
      )
      const target = path.join(
        yield* Effect.acquireRelease(
          fileSystem.makeTempDirectory({
            prefix: "outer-plugin-version-",
          }),
          (root) =>
            removeSealedTree(root).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "A plugin version's temporary tree was not removed.",
                  { cause },
                ),
              ),
            ),
        ),
        "plugin",
      )
      yield* (yield* SpaceFolderRuntimeService).materializeVersion({
        spaceId: folder.spaceId,
        version,
        target,
      })
      return {
        producerTaskId: version.producerTaskRef?.taskId ?? null,
        checksum: yield* pluginFolderChecksum(target),
      }
    }),
  )

const answerApplied = (requestTaskId: string) =>
  Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    yield* database.db
      .delete(outerPluginVersionAnswers)
      .where(eq(outerPluginVersionAnswers.requestTaskId, requestTaskId))
      .run()
  })

const approvedRequests = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const rows = yield* database.db
    .select()
    .from(outerRequestTaskProjection)
    .where(
      and(
        inArray(
          outerRequestTaskProjection.requestTaskId,
          database.db
            .select({ requestTaskId: outerPluginVersionAnswers.requestTaskId })
            .from(outerPluginVersionAnswers),
        ),
        eq(outerRequestTaskProjection.status, "resolved"),
      ),
    )
    .orderBy(sql`${outerRequestTaskProjection}.rowid`)
    .all()
  const answers = rows.map((request) => {
    const interaction = toInteractionRecord(request)
    const version = decodePluginVersion(interaction.payload.pluginVersion)
    return {
      requestTaskId: request.requestTaskId,
      interaction,
      version: answerApproves(interaction.response) ? version : Option.none(),
    }
  })
  yield* Effect.forEach(
    answers.filter((answer) => Option.isNone(answer.version)),
    (answer) => answerApplied(answer.requestTaskId),
    { discard: true },
  )
  return answers.flatMap(({ requestTaskId, interaction, version }) =>
    Option.isSome(version)
      ? [{ requestTaskId, interaction, version: version.value }]
      : [],
  )
})

const moveApprovedRequest = (
  request: Effect.Success<typeof approvedRequests>[number],
) =>
  Effect.gen(function* () {
    const { interaction, version: asked } = request
    const used = yield* pinUsedIn({
      spaceId: asked.spaceId,
      folderId: asked.folderId,
    })
    if (used?.pin.edited?.checksum === asked.checksum) {
      yield* answerApplied(request.requestTaskId)
      return
    }
    if (
      used === undefined ||
      (used.pin.edited !== undefined &&
        used.pin.edited.version !== asked.fromVersion)
    )
      return
    const pin = used.pin
    const folders = yield* SpaceFolderRepository
    const versions = (yield* folders.taskResults(interaction.taskId)).filter(
      (version) => version.ref.folderId === asked.folderId,
    )
    for (const version of versions) {
      const edited = yield* versionOf({
        folderId: asked.folderId,
        versionId: version.ref.versionId,
      })
      if (edited.checksum !== asked.checksum) continue
      const approver = interaction.addressing.addressees[0]?.principal
      if (approver === undefined) return
      yield* changeSpacePins({
        personId: approver.contextIdentityId,
        spaceId: asked.spaceId,
        changes: [
          {
            kind: "pin",
            pin: {
              ...pin,
              edited: {
                folder: asked.folderId,
                version: version.ref.versionId,
                checksum: asked.checksum,
              },
            },
          },
        ],
      })
      yield* answerApplied(request.requestTaskId)
      return
    }
  })

const moveApprovedPluginVersion = (change: {
  readonly folderId: string
  readonly versionId: string
}) =>
  Effect.gen(function* () {
    for (const request of yield* approvedRequests)
      if (request.version.folderId === change.folderId)
        yield* moveApprovedRequest(request)
  })

const quietly = <A, E, R>(effect: Effect.Effect<A, E, R>, folderId: string) =>
  effect.pipe(
    Effect.asVoid,
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.failCause(cause)
        : Effect.logWarning("plugin.version_unmoved", {
            folderId,
            cause: Cause.pretty(cause),
          }),
    ),
  )

export const startPluginVersionPins = Effect.gen(function* () {
  const heads = yield* openFolderHeadHub(yield* SqliteGatewayDatabase)
  const local = yield* (yield* LocalComputerIdentity).current()
  const services = yield* Effect.context()
  yield* Stream.fromPubSub(heads).pipe(
    Stream.filter(
      (change: FolderHeadChange) =>
        change.admittedByComputerId === local.computerId,
    ),
    Stream.runForEach((change) =>
      quietly(
        moveApprovedPluginVersion(change).pipe(Effect.provide(services)),
        change.folderId,
      ),
    ),
    Effect.interruptible,
    Effect.forkScoped,
  )
  for (const request of yield* approvedRequests.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning("plugin.versions_unread", {
            cause: Cause.pretty(cause),
          }).pipe(Effect.as([])),
    ),
  ))
    yield* quietly(moveApprovedRequest(request), request.version.folderId)
})
