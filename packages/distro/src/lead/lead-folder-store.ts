import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  FOLDER_CONTENT_NAMESPACE,
  type FolderContentStore,
  objectStoreFolderContent,
} from "@outer/services/folder-content"
import {
  makeFileObjectStore,
  type ObjectStoreServiceApi,
} from "@outer/services/object-store"
import { Effect, Option, Path } from "effect"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"
import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import {
  type ManagedTrees,
  managedTrees,
} from "#outer/folders/managed-tree-objects"

export type LeadFolderStore = {
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly trees: ManagedTrees
  readonly sizeOf: (address: string) => Effect.Effect<Option.Option<number>>
  readonly pathOf: (address: string) => string
}

export const openLeadFolderStore = Effect.gen(function* () {
  const database = yield* SqliteGatewayDatabase
  const path = yield* Path.Path
  if (database.path === ":memory:") return Option.none<LeadFolderStore>()
  return yield* Effect.gen(function* () {
    const root = path.join(
      spaceFoldersRoot(path, database.path),
      "object-store",
    )
    const objects = yield* makeFileObjectStore({ root })
    const content = yield* objectStoreFolderContent(objects)
    const sizeOf = (address: string) =>
      objects
        .stat({ namespace: FOLDER_CONTENT_NAMESPACE, contentAddress: address })
        .pipe(
          Effect.map((stat) =>
            stat === undefined
              ? Option.none<number>()
              : Option.some(stat.bytes),
          ),
          Effect.orElseSucceed(() => Option.none<number>()),
        )
    const pathOf = (address: string) => {
      const digest = address.slice("sha256:".length)
      return path.join(
        root,
        FOLDER_CONTENT_NAMESPACE,
        "sha256",
        digest.slice(0, 2),
        digest.slice(2),
      )
    }
    return Option.some({
      objects,
      content,
      trees: managedTrees(objects),
      sizeOf,
      pathOf,
    })
  }).pipe(Effect.provide(BunCrypto.layer))
})
