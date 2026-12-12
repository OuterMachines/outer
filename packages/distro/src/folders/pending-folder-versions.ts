import {
  leadFolderHeadKey,
  leadOwnerId,
  LeadFolderHeadValueSchema,
  LeadWriteSchema,
} from "@outer/gate/contracts/lead"
import type { OwnerPrincipalRef } from "@outer/gate/contracts/owner-principal"
import {
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  SpaceFolderError,
  type SpaceFolder,
  type SpaceFolderVersion,
  type FolderFilesListResult,
} from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { and, desc, eq, isNull, ne } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerSpaceFolders,
  outerSpaceFolderHeads,
} from "#outer/database/space-folder-schema"
import { outerLeadWriteOutbox, outerRecords } from "#outer/lead/records-schema"
import {
  LeadChannelEndpoint,
  type LeadChannel,
} from "#outer/lead/lead-channel-end"
import { LeadContentHere } from "#outer/lead/lead-ports"
import { LeadConnections } from "#outer/lead/lead-connections"
import { storedEntryHeader } from "#outer/journal/record-reads"
import {
  FOLDER_HEAD_ADVANCED,
  folderEntryVersion,
  FolderVersionRecordSchema,
} from "#outer/folders/folder-entry"
import { unrestrictedFolder } from "#outer/folders/offline-folder-access"

const decodeHead = Schema.decodeUnknownOption(LeadFolderHeadValueSchema)
const decodeWrite = Schema.decodeUnknownOption(
  Schema.fromJsonString(LeadWriteSchema),
)
const manifest = Schema.Struct({
  kind: Schema.Literal("managed_file_tree_manifest"),
  manifestAddress: Schema.String.check(
    Schema.isPattern(/^sha256:[0-9a-f]{64}$/u),
  ),
})
const managed = Schema.decodeUnknownOption(manifest)
const descriptor = Schema.Struct({
  schema: Schema.Literal("outer.pending-folder.v1"),
  version: FolderVersionRecordSchema,
})
const decode = Schema.decodeUnknownOption(Schema.fromJsonString(descriptor))
const MAX_DESCRIPTOR_BYTES = 65536

const localPending = (channel: LeadChannel, folderId: string) =>
  Effect.gen(function* () {
    const offline = channel.offline
    const space = offline?.spaces.find((s) => s.folderIds.includes(folderId))
    if (!offline || !space || !(yield* offline.valid)) return undefined
    const { db } = yield* SqliteGatewayDatabase
    const owner = leadOwnerId(channel.owner)
    const key = leadFolderHeadKey(folderId)
    const outbox = yield* db
      .select({ json: outerLeadWriteOutbox.writeJson })
      .from(outerLeadWriteOutbox)
      .where(
        and(
          eq(outerLeadWriteOutbox.owner, owner),
          eq(outerLeadWriteOutbox.objectKey, key),
        ),
      )
      .orderBy(desc(outerLeadWriteOutbox.sequence))
      .limit(1)
      .get()
    if (!outbox) return undefined
    const write = Option.getOrUndefined(decodeWrite(outbox.json))
    if (
      !write ||
      write.body.author !== offline.host ||
      leadOwnerId(write.body.owner) !== owner ||
      write.body.key !== key
    )
      return undefined
    const head = Option.getOrUndefined(decodeHead(write.body.value))
    if (!head || head.kind !== FOLDER_HEAD_ADVANCED) return undefined
    const row = yield* db
      .select({
        recordId: outerRecords.recordId,
        recordJson: outerRecords.recordJson,
        revision: outerRecords.revision,
      })
      .from(outerRecords)
      .where(
        and(
          eq(outerRecords.recordId, head.entry),
          eq(outerRecords.scopeIdentityId, space.spaceId),
          eq(outerRecords.owner, owner),
          eq(outerRecords.authorComputerId, offline.host),
          ne(outerRecords.state, "set_aside"),
        ),
      )
      .get()
    if (!row) return undefined
    const version = folderEntryVersion(yield* storedEntryHeader(row))
    if (
      !version ||
      !version.parentVersionId ||
      version.ref.folderId !== folderId
    )
      return undefined
    const root = Option.getOrUndefined(managed(version.ref.providerRef))
    if (!root) return undefined
    const current = yield* db
      .select({ id: outerSpaceFolderHeads.versionId })
      .from(outerSpaceFolderHeads)
      .where(eq(outerSpaceFolderHeads.folderId, folderId))
      .get()
    if (current?.id !== version.ref.versionId) return undefined
    const here = yield* Effect.serviceOption(LeadContentHere)
    if (
      Option.isNone(here) ||
      Option.isNone(here.value.folders) ||
      !(yield* here.value.folders.value.maySend(
        channel.owner,
        root.manifestAddress,
        folderId,
      ))
    )
      return undefined
    return {
      schema: "outer.pending-folder.v1",
      version,
    } satisfies typeof descriptor.Type
  }).pipe(Effect.orElseSucceed(() => undefined))

export const servePendingFolder = (channel: LeadChannel, folderId: string) =>
  Effect.gen(function* () {
    const pending = yield* localPending(channel, folderId)
    if (pending && (yield* channel.mayStart)) {
      const frame = new TextEncoder().encode(JSON.stringify(pending))
      if (frame.byteLength <= MAX_DESCRIPTOR_BYTES) yield* channel.send(frame)
    }
    yield* channel.end
  })

type PendingInput = {
  readonly actor: OwnerPrincipalRef
  readonly folder: SpaceFolder
  readonly pendingVersion?: string | undefined
  readonly pendingFrom?: string | undefined
}
type Available = {
  readonly head?: SpaceFolderVersion | undefined
  readonly pendingVersions: FolderFilesListResult["pendingVersions"]
}
export const pendingFolderVersions = ({
  actor,
  folder,
  pendingFrom,
  pendingVersion,
}: PendingInput): Effect.Effect<
  Available,
  SpaceFolderError,
  SqliteGatewayDatabase
> =>
  Effect.gen(function* () {
    const unavailable = new SpaceFolderError({
      folderId: folder.folderId,
      code: "folder_missing",
      message: "That pending Folder version is not available from its writer.",
    })
    const pending = pendingFrom !== undefined || pendingVersion !== undefined
    if (pending && (!pendingFrom || !pendingVersion))
      return yield* Effect.fail(unavailable)
    const find = Effect.gen(function* () {
      if (
        actor.kind !== "context_identity" ||
        folder.role !== null ||
        folder.status !== "active"
      )
        return []
      const connections = yield* Effect.serviceOption(LeadConnections)
      if (
        Option.isNone(connections) ||
        (yield* connections.value.leads(actor)) ||
        Option.isSome(yield* connections.value.linkOf(actor))
      )
        return []
      const endpoint = yield* Effect.serviceOption(LeadChannelEndpoint)
      if (Option.isNone(endpoint)) return []
      const database = yield* SqliteGatewayDatabase
      const permitted = yield* database.db
        .select({ id: outerSpaceFolders.folderId })
        .from(outerSpaceFolders)
        .where(
          and(
            eq(outerSpaceFolders.folderId, folder.folderId),
            eq(outerSpaceFolders.spaceId, folder.spaceId),
            eq(outerSpaceFolders.generation, folder.generation),
            isNull(outerSpaceFolders.role),
            unrestrictedFolder(database),
          ),
        )
        .get()
      if (!permitted) return []
      const writers = (yield* endpoint.value.offline.view(actor)).filter(
        (g) =>
          g.state === "active" &&
          g.spaceId === folder.spaceId &&
          g.folderIds.includes(folder.folderId) &&
          (!pendingFrom || g.host === pendingFrom),
      )
      return yield* Effect.forEach(
        writers,
        (grant) =>
          Effect.scoped(
            Effect.gen(function* () {
              const writer = grant.host
              const channel = yield* endpoint.value.open(
                actor,
                { computer: writer, offer: "content" },
                "calls",
                true,
                false,
                folder.folderId,
              )
              if (channel.offline?.pendingFolderId !== folder.folderId)
                return undefined
              const frame = yield* channel.receive
              yield* channel.end
              if (
                !frame ||
                frame.byteLength > MAX_DESCRIPTOR_BYTES ||
                !(yield* channel.mayStart)
              )
                return undefined
              const value = Option.getOrUndefined(
                decode(new TextDecoder().decode(frame), {
                  onExcessProperty: "error",
                }),
              )
              if (!value) return undefined
              const { ref, createdAt, parentVersionId, settlementReceiptId } =
                value.version
              if (
                !parentVersionId ||
                ref.folderId !== folder.folderId ||
                ref.folderGeneration !== folder.generation ||
                ref.kindId !== folder.kindId ||
                ref.providerProtocolVersion !==
                  folder.providerProtocolVersion ||
                Option.isNone(managed(ref.providerRef))
              )
                return undefined
              const head: SpaceFolderVersion = {
                schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
                ref,
                createdAt,
                settlementReceiptId,
                state: "available",
                parentVersionRef: null,
                restoredFromVersionRef: null,
                producerTaskRef: null,
              }
              return {
                head,
                meta: {
                  writer,
                  versionId: ref.versionId,
                  createdAt,
                  parentVersionId,
                },
              }
            }),
          ).pipe(
            Effect.timeout("2 seconds"),
            Effect.orElseSucceed(() => undefined),
          ),
        { concurrency: 4 },
      )
    })
    const found = yield* find.pipe(
      Effect.timeout("3 seconds"),
      Effect.orElseSucceed(() => []),
    )
    const pendingVersions = found.flatMap((peer) => (peer ? [peer.meta] : []))
    if (pending) {
      const selected = found.find(
        (peer) =>
          peer &&
          peer.meta.writer === pendingFrom &&
          peer.meta.versionId === pendingVersion,
      )
      if (!selected) return yield* Effect.fail(unavailable)
      return { pendingVersions, head: selected.head }
    }
    return {
      pendingVersions: pendingVersions.length ? pendingVersions : undefined,
    }
  })
