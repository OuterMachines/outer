import { leadOwnerId, type LeadOwner } from "@outer/gate/contracts/lead"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { unrestrictedFolder } from "#outer/folders/offline-folder-access"
import { and, desc, eq, ne, isNull } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import {
  outerSpaceFolders,
  outerSpaceFolderVersions,
} from "#outer/database/space-folder-schema"
import { outerUserSpaces } from "#outer/database/space-ownership-schema"
import { makeTableReadCache } from "#outer/database/table-read-cache"
import { folderEntryVersion } from "#outer/folders/folder-entry"
import { decodeLeadBundleJson } from "#outer/folders/lead-vcs-bundles"
import { storedEntryHeader } from "#outer/journal/record-reads"
import type { LeadFolderStore } from "#outer/lead/lead-folder-store"
import { outerLeadContentHolders } from "#outer/lead/lead-schema"
import { outerRecords } from "#outer/lead/records-schema"

const manifest = Schema.Struct({
  kind: Schema.Literal("managed_file_tree_manifest"),
  manifestAddress: Schema.String,
})
const decodeRef = Schema.decodeUnknownOption(manifest)
const decodeStoredRef = Schema.decodeUnknownOption(
  Schema.fromJsonString(manifest),
)
const CACHED_ADDRESSES = 400_000

type Root = { readonly address: string; readonly writtenHere: boolean }

export const makeFolderPeerAccess = (
  database: SqliteGatewayDatabaseService,
  self: Effect.Effect<Option.Option<string>>,
) =>
  Effect.gen(function* () {
    const roots = yield* makeTableReadCache<ReadonlyArray<Root>>({
      database,
      size: 32,
    })
    const closures = new Map<string, ReadonlySet<string>>()
    let cached = 0
    const contains = (store: LeadFolderStore, root: string, address: string) =>
      Effect.gen(function* () {
        if (root === address) return true
        const known = closures.get(root)
        if (known !== undefined) return known.has(address)
        const objects = new Set<string>()
        const directories = new Set([root])
        let complete = true
        for (const directory of directories) {
          const tree = yield* store.trees.read(directory).pipe(Effect.option)
          if (Option.isNone(tree)) {
            if (objects.has(address)) return true
            complete = false
            continue
          }
          for (const entry of tree.value.entries) {
            if (entry.kind === "file") objects.add(entry.blobAddress)
            if (entry.kind === "directory") {
              objects.add(entry.tree)
              directories.add(entry.tree)
            }
          }
          if (!complete && objects.has(address)) return true
        }
        if (
          complete &&
          objects.size < CACHED_ADDRESSES &&
          !closures.has(root)
        ) {
          closures.set(root, objects)
          cached += objects.size + 1
          for (const [key, old] of closures) {
            if (cached <= CACHED_ADDRESSES) break
            closures.delete(key)
            cached -= old.size + 1
          }
        }
        return objects.has(address)
      })
    const ownedRoots = (
      owner: LeadOwner,
      computer: string,
      folderId?: string,
    ) =>
      Effect.gen(function* () {
        const id = leadOwnerId(owner)
        const versions = yield* database.db
          .select({
            space: outerSpaceFolders.spaceId,
            folder: outerSpaceFolders.folderId,
            version: outerSpaceFolderVersions.versionId,
            ref: outerSpaceFolderVersions.providerRefJson,
            leadBundle: outerSpaceFolderVersions.leadBundleJson,
          })
          .from(outerSpaceFolderVersions)
          .innerJoin(
            outerSpaceFolders,
            eq(outerSpaceFolders.folderId, outerSpaceFolderVersions.folderId),
          )
          .innerJoin(
            outerUserSpaces,
            eq(outerUserSpaces.id, outerSpaceFolders.spaceId),
          )
          .where(
            and(
              eq(outerUserSpaces.ownerPrincipalKind, owner.kind),
              eq(outerUserSpaces.ownerPrincipalId, id),
              eq(outerSpaceFolders.status, "active"),
              folderId === undefined
                ? undefined
                : and(
                    eq(outerSpaceFolders.folderId, folderId),
                    isNull(outerSpaceFolders.role),
                    unrestrictedFolder(database),
                  ),
              eq(
                outerSpaceFolders.generation,
                outerSpaceFolderVersions.folderGeneration,
              ),
            ),
          )
          .orderBy(desc(outerSpaceFolderVersions.createdAt))
          .all()
        const authored = yield* database.db
          .select({
            recordId: outerRecords.recordId,
            recordJson: outerRecords.recordJson,
            revision: outerRecords.revision,
            space: outerRecords.scopeIdentityId,
          })
          .from(outerRecords)
          .where(
            and(
              eq(outerRecords.owner, id),
              eq(outerRecords.scopeKind, "space"),
              eq(outerRecords.recordFamily, "folder"),
              eq(outerRecords.authorComputerId, computer),
              ne(outerRecords.state, "set_aside"),
            ),
          )
          .all()
        const local = new Set<string>()
        for (const row of authored) {
          const entry = yield* storedEntryHeader(row).pipe(Effect.option)
          if (Option.isNone(entry)) continue
          const version = folderEntryVersion(entry.value)
          if (version === null) continue
          const ref = decodeRef(version.ref.providerRef)
          if (Option.isSome(ref))
            local.add(
              JSON.stringify([
                row.space,
                version.ref.folderId,
                version.ref.versionId,
                ref.value.manifestAddress,
              ]),
            )
        }
        const result = new Map<string, boolean>()
        for (const version of versions) {
          const ref = decodeStoredRef(version.ref)
          if (Option.isSome(ref)) {
            const address = ref.value.manifestAddress
            result.set(
              address,
              result.get(address) === true ||
                local.has(
                  JSON.stringify([
                    version.space,
                    version.folder,
                    version.version,
                    address,
                  ]),
                ),
            )
          }
          const bundle = decodeLeadBundleJson(version.leadBundle)
          if (bundle !== null) {
            result.set(bundle.address, true)
          }
        }
        return [...result].map(([address, writtenHere]) => ({
          address,
          writtenHere,
        }))
      })
    return (
      store: LeadFolderStore,
      owner: LeadOwner,
      address: string,
      folderId?: string,
    ) =>
      Effect.gen(function* () {
        const computer = yield* self
        if (Option.isNone(computer)) return false
        const id = leadOwnerId(owner)
        const permitted = yield* roots.read(
          JSON.stringify([owner, folderId]),
          computer.value,
          ownedRoots(owner, computer.value, folderId),
        )
        const received = yield* database.db
          .select({ address: outerLeadContentHolders.address })
          .from(outerLeadContentHolders)
          .where(
            and(
              eq(outerLeadContentHolders.owner, id),
              eq(outerLeadContentHolders.address, address),
            ),
          )
          .get()
        for (const root of permitted) {
          if (!root.writtenHere && received === undefined) continue
          if (yield* contains(store, root.address, address)) return true
        }
        return false
      }).pipe(Effect.orElseSucceed(() => false))
  })
