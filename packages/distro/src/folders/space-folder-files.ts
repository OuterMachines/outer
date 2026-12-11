import type { JournalAuthorInput } from "#outer/journal/journal-service"
import {
  decodeSpaceFolderVersion,
  folderTreeSymbolicLinkRefusal,
  folderTreeSymbolicLinkRefusalMessage,
  type ManagedFileTreeEntry,
  SPACE_FOLDER_VERSION_SCHEMA_VERSION,
  SpaceFolderError,
  SpaceFolderReceiptIdSchema,
  SpaceFolderVersionIdSchema,
  type SpaceFolder,
  type SpaceFolderId,
  type SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import { SPACE_RULES_PATH } from "@outer/gate/contracts/space-rules"
import type { ObjectStoreServiceApi } from "@outer/services/object-store"
import type { FolderContentStore } from "@outer/services/folder-content"
import {
  foldedFolderPath,
  folderTreeFoldingMessage,
} from "@outer/services/sandbox"
import { Effect, Option, Schema } from "effect"
import { durableIdentityDigest } from "#outer/crypto/hash"
import {
  MANAGED_FILE_TREE_OBJECT_NAMESPACE,
  managedTrees,
} from "#outer/folders/managed-tree-objects"
import { NativeManagedProviderRefSchema } from "#outer/folders/native-managed-folder-provider"
import type { SpaceFolderRepositoryApi } from "#outer/folders/repository"

export type SpaceFolderFileChange = {
  readonly path: string
  readonly content: string | null
}

export type SpaceFolderFile = {
  readonly contentDigest: string
  readonly content: string
}

const FILE_MODE = 0o644

export type SpaceFolderListing = {
  readonly version: SpaceFolderVersion
  readonly entries: ReadonlyArray<ManagedFileTreeEntry>
}

function folderError(
  message: string,
  folderId?: SpaceFolderId,
  cause?: unknown,
) {
  return new SpaceFolderError({
    code: "manifest_invalid",
    message,
    folderId,
    cause,
  })
}

export function manifestAddressOf(version: SpaceFolderVersion) {
  return Schema.decodeUnknownOption(NativeManagedProviderRefSchema)(
    version.ref.providerRef,
    { onExcessProperty: "error" },
  ).pipe(Option.map((ref) => ref.manifestAddress))
}

function utf8(bytes: Uint8Array) {
  return Effect.try({
    try: () =>
      bytes.includes(0)
        ? null
        : new TextDecoder("utf-8", { fatal: true }).decode(bytes),
    catch: () => null,
  }).pipe(Effect.catch(() => Effect.succeed(null)))
}

export function readSpaceFolderBytes(input: {
  readonly objects: ObjectStoreServiceApi
  readonly contentDigest: string
}) {
  return input.objects
    .getBytes({
      namespace: MANAGED_FILE_TREE_OBJECT_NAMESPACE,
      contentAddress: input.contentDigest,
    })
    .pipe(
      Effect.mapError((cause) =>
        folderError(
          `Space folder content ${input.contentDigest} is unavailable.`,
          undefined,
          cause,
        ),
      ),
    )
}

export function readSpaceFolderText(input: {
  readonly objects: ObjectStoreServiceApi
  readonly contentDigest: string
}) {
  return readSpaceFolderBytes(input).pipe(
    Effect.flatMap(utf8),
    Effect.flatMap((content) =>
      content === null
        ? Effect.fail(
            folderError(
              `Space folder content ${input.contentDigest} is not UTF-8 text.`,
            ),
          )
        : Effect.succeed(content),
    ),
  )
}

function rootAddressOf(version: SpaceFolderVersion) {
  const address = manifestAddressOf(version)
  return Option.isNone(address)
    ? Effect.fail(
        folderError(
          "Only a managed Space folder version carries files the runtime reads directly.",
          version.ref.folderId,
        ),
      )
    : Effect.succeed(address.value)
}

export function readSpaceFolderFile(input: {
  readonly objects: ObjectStoreServiceApi
  readonly version: SpaceFolderVersion
  readonly path: string
}) {
  return Effect.gen(function* () {
    const entry = yield* managedTrees(input.objects).lookup(
      yield* rootAddressOf(input.version),
      input.path,
    )
    if (entry === undefined) return null
    if (entry.kind !== "file")
      return yield* Effect.fail(
        folderError(
          `${input.path} in the Space folder is not one regular file.`,
          input.version.ref.folderId,
        ),
      )
    return {
      contentDigest: entry.blobAddress,
      content: yield* readSpaceFolderText({
        objects: input.objects,
        contentDigest: entry.blobAddress,
      }),
    } satisfies SpaceFolderFile
  })
}

export function readSpaceFolderManifest(input: {
  readonly objects: ObjectStoreServiceApi
  readonly version: SpaceFolderVersion
}) {
  return rootAddressOf(input.version).pipe(
    Effect.flatMap(managedTrees(input.objects).flatten),
    Effect.map(
      (entries): SpaceFolderListing => ({ version: input.version, entries }),
    ),
  )
}

export function stageSpaceFolderFiles(input: {
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly folderId: SpaceFolderId
  readonly base: SpaceFolderVersion["ref"]["providerRef"]
  readonly files: ReadonlyArray<SpaceFolderFileChange>
}) {
  return Effect.gen(function* () {
    const folderId = input.folderId
    const address = Schema.decodeUnknownOption(NativeManagedProviderRefSchema)(
      input.base,
      { onExcessProperty: "error" },
    ).pipe(Option.map((ref) => ref.manifestAddress))
    if (Option.isNone(address))
      return yield* Effect.fail(
        folderError(
          "Only a managed Space folder takes a direct rules change.",
          folderId,
        ),
      )
    const edits: Array<{
      readonly path: string
      readonly entry: ManagedFileTreeEntry | undefined
    }> = []
    for (const file of input.files) {
      if (file.content === null) {
        edits.push({ path: file.path, entry: undefined })
        continue
      }
      const stored = yield* input.content
        .importBytes(new TextEncoder().encode(file.content))
        .pipe(
          Effect.mapError((cause) =>
            folderError(
              `${file.path} could not be stored in the Space folder.`,
              folderId,
              cause,
            ),
          ),
        )
      edits.push({
        path: file.path,
        entry: {
          kind: "file",
          path: file.path,
          blobAddress: stored.contentDigest,
          byteLength: stored.byteLength,
          mode: FILE_MODE,
        },
      })
    }
    return yield* managedTrees(input.objects)
      .edit(address.value, edits)
      .pipe(
        Effect.mapError((cause) =>
          folderError(
            "A changed file sits under a Space folder path that is not a directory.",
            folderId,
            cause,
          ),
        ),
      )
  })
}

export function commitStagedSpaceFolderFiles(input: {
  readonly objects: ObjectStoreServiceApi
  readonly repository: SpaceFolderRepositoryApi
  readonly folder: SpaceFolder
  readonly head: SpaceFolderVersion
  readonly root: string
  readonly files: ReadonlyArray<SpaceFolderFileChange>
  readonly operationId: string
  readonly taskId: string | null
  readonly author: JournalAuthorInput
  readonly at: string
}) {
  return commitManagedTree({
    objects: input.objects,
    repository: input.repository,
    folder: input.folder,
    head: input.head,
    root: input.root,
    operationId: input.operationId,
    taskId: input.taskId,
    author: input.author,
    at: input.at,
    changedRules: input.files.find((file) => file.path === SPACE_RULES_PATH)
      ?.content,
  })
}

export function commitSpaceFolderFiles(input: {
  readonly objects: ObjectStoreServiceApi
  readonly content: FolderContentStore
  readonly repository: SpaceFolderRepositoryApi
  readonly folder: SpaceFolder
  readonly head: SpaceFolderVersion
  readonly files: ReadonlyArray<SpaceFolderFileChange>
  readonly operationId: string
  readonly taskId: string | null
  readonly author: JournalAuthorInput
  readonly at: string
}) {
  return stageSpaceFolderFiles({
    objects: input.objects,
    content: input.content,
    folderId: input.folder.folderId,
    base: input.head.ref.providerRef,
    files: input.files,
  }).pipe(
    Effect.flatMap((root) => commitStagedSpaceFolderFiles({ ...input, root })),
  )
}

export function commitFolderTreeEntries(input: {
  readonly objects: ObjectStoreServiceApi
  readonly repository: SpaceFolderRepositoryApi
  readonly folder: SpaceFolder
  readonly head: SpaceFolderVersion
  readonly entries: ReadonlyArray<ManagedFileTreeEntry>
  readonly operationId: string
  readonly author: JournalAuthorInput
  readonly at: string
}) {
  return Effect.gen(function* () {
    const address = manifestAddressOf(input.head)
    if (Option.isNone(address))
      return yield* Effect.fail(
        folderError(
          "Only a managed file tree takes a whole new version.",
          input.folder.folderId,
        ),
      )
    const linkRefusal = folderTreeSymbolicLinkRefusal(input.entries)
    if (linkRefusal !== undefined)
      return yield* Effect.fail(
        folderError(
          folderTreeSymbolicLinkRefusalMessage(linkRefusal),
          input.folder.folderId,
        ),
      )
    const folded = new Map<string, string>()
    for (const entry of input.entries) {
      const key = foldedFolderPath(entry.path)
      const previous = folded.get(key)
      if (previous !== undefined && previous !== entry.path)
        return yield* Effect.fail(
          folderError(
            folderTreeFoldingMessage([previous, entry.path]),
            input.folder.folderId,
          ),
        )
      folded.set(key, entry.path)
    }
    return yield* commitManagedTree({
      objects: input.objects,
      repository: input.repository,
      folder: input.folder,
      head: input.head,
      root: yield* managedTrees(input.objects).fromEntries(input.entries),
      operationId: input.operationId,
      taskId: null,
      author: input.author,
      at: input.at,
      changedRules: undefined,
    })
  })
}

export function commitManagedTree(input: {
  readonly objects: ObjectStoreServiceApi
  readonly repository: SpaceFolderRepositoryApi
  readonly folder: SpaceFolder
  readonly head: SpaceFolderVersion
  readonly root: string
  readonly operationId: string
  readonly taskId: string | null
  readonly author: JournalAuthorInput
  readonly at: string
  readonly changedRules: string | null | undefined
}) {
  return Effect.gen(function* () {
    const folderId = input.folder.folderId
    const digest = yield* durableIdentityDigest("outer.space-folder-edit.v1", [
      input.operationId,
      input.head.ref.versionId,
    ]).pipe(
      Effect.mapError((cause) =>
        folderError(
          "The Space folder edit could not be identified.",
          folderId,
          cause,
        ),
      ),
    )
    const versionId = Schema.decodeUnknownSync(SpaceFolderVersionIdSchema)(
      `space_folder_version:${digest}`,
    )
    const settlementReceiptId = Schema.decodeUnknownSync(
      SpaceFolderReceiptIdSchema,
    )(`receipt:space-folder-edit:${digest}`)
    const version = decodeSpaceFolderVersion({
      schemaVersion: SPACE_FOLDER_VERSION_SCHEMA_VERSION,
      ref: {
        ...input.head.ref,
        versionId,
        ordinal: input.head.ref.ordinal + 1,
        providerRef: {
          kind: "managed_file_tree_manifest",
          manifestAddress: input.root,
        },
        providerRefDigest: input.root,
        providerAttestation: {
          ...input.head.ref.providerAttestation,
          digest: input.root,
        },
      },
      parentVersionRef: input.head.ref,
      producerTaskRef:
        input.taskId === null ? null : { kind: "task", taskId: input.taskId },
      settlementReceiptId,
      restoredFromVersionRef: null,
      state: "available",
      createdAt: input.at,
    })
    const rules = yield* managedTrees(input.objects).lookup(
      input.root,
      SPACE_RULES_PATH,
    )
    const rulesText =
      rules?.kind !== "file"
        ? null
        : (input.changedRules ??
          (yield* readSpaceFolderText({
            objects: input.objects,
            contentDigest: rules.blobAddress,
          })))
    return yield* input.repository.commitSpaceFolderVersion({
      folder: input.folder,
      version,
      expectedVersionId: input.head.ref.versionId,
      operationId: input.operationId,
      taskId: input.taskId,
      author: input.author,
      rules:
        rules?.kind === "file" && rulesText !== null
          ? { digest: rules.blobAddress, text: rulesText }
          : null,
    })
  })
}
