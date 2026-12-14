import type { Crypto } from "@outer/utils/crypto"
import {
  VOLUME_PROVIDER,
  type VolumeBoundRequest,
  type VolumePieceReplySchema,
} from "@outer/gate/contracts/volume"
import { boundVolumeReader } from "#outer/folders/volume-reader"
import {
  type CommittedFolderFilesInputSchema,
  CommittedFolderFilesResultSchema,
} from "@outer/gate/contracts/committed-folder-files"
import {
  ownerPrincipalRefsEqual,
  type OwnerPrincipalRef,
} from "@outer/gate/contracts/owner-principal"
import type {
  SpaceFolderId,
  SpaceFolderVersion,
} from "@outer/gate/contracts/space-folders"
import {
  FolderFileTargetSchema,
  boundFolderPage,
  type BoundFolderReadOptionsSchema,
  type FolderCallScope,
  type LibraryFolderRef,
  type ResolvedFolderFile,
  type ResourceBindingStamp,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import { foldedFolderPath } from "@outer/services/sandbox"
import type { ResourceFolderProvider } from "@outer/services/space-resources"
import { selectedBytes } from "#outer/folders/committed-ranges"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { durableIdentityDigest } from "#outer/crypto/hash"
import { SpaceFolderRepository } from "#outer/folders/repository"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { manifestAddressOf } from "#outer/folders/space-folder-files"

const missing: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "not_found",
  next: "stop",
  message: "The Folder or file is unavailable.",
}
const mismatch: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "identity_mismatch",
  next: "stop",
  message:
    "The request does not match the authorized Folder or its committed file.",
}
const stale: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "stale_revision",
  next: "refresh",
  message: "Refresh the Folder and select the file again.",
}
const unavailable: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unavailable",
  next: "wait",
  message: "Verified Folder content is not available here yet.",
}
const unsupported = (message: string): SpaceResourceFailure => ({
  _tag: "SpaceResourceFailure",
  code: "unsupported",
  next: "stop",
  message,
})
const validPath = Schema.is(FolderFileTargetSchema.fields.path)
function allowed(path: string) {
  return (
    validPath(path) &&
    !path.split("/").some((part) => {
      const folded = foldedFolderPath(part)
      return folded === ".git" || folded === ".jj" || /[. ]$/u.test(part)
    })
  )
}

export type CommittedReader = Pick<
  ResourceFolderProvider,
  "mode" | "describe" | "resolve" | "list" | "read"
>

export type BoundRead<R> = {
  readonly taskPiece?: (
    request: VolumeBoundRequest,
  ) => Effect.Effect<typeof VolumePieceReplySchema.Type, SpaceResourceFailure>
  readonly alias?: string
  readonly actor: OwnerPrincipalRef
  readonly binding: ResourceBindingStamp
  readonly scope?: Extract<FolderCallScope, { kind: "task" }>
  readonly authorize: () => Effect.Effect<
    LibraryFolderRef,
    SpaceResourceFailure,
    R
  >
  readonly action?: "read" | "list"
}

function committedReader(
  actor: OwnerPrincipalRef,
  folderId: SpaceFolderId,
  access?: BoundRead<never>,
) {
  return Effect.gen(function* () {
    const repository = yield* SpaceFolderRepository
    const runtime = yield* SpaceFolderRuntimeService
    const member =
      access && !ownerPrincipalRefsEqual(actor, access.binding.resource.owner)
        ? access
        : undefined
    const authorized = Effect.gen(function* () {
      const grant = access ? yield* access.authorize() : undefined
      if (member) {
        if (
          member.scope ||
          !grant ||
          canonicalJson(grant) !== canonicalJson(member.binding.resource)
        )
          return yield* Effect.fail(mismatch)
        return yield* repository.boundFiles(actor, folderId, member.authorize)
      }
      const { owner, folder } = yield* Effect.gen(function* () {
        yield* repository.assertFetchAuthorized(actor, folderId)
        const owner = yield* repository.ownerForFolder(folderId)
        const folder = yield* repository.get(actor, folderId)
        return { owner, folder }
      }).pipe(Effect.mapError(() => missing))
      const resource: LibraryFolderRef = {
        schemaVersion: "outer.resource-ref.v1",
        kind: "folder",
        id: folderId,
        owner,
        providerId: folder.kindId,
      }
      if (access) {
        if (
          !grant ||
          canonicalJson(grant) !== canonicalJson(resource) ||
          canonicalJson(access.binding.resource) !== canonicalJson(resource) ||
          (access.scope &&
            (!ownerPrincipalRefsEqual(actor, access.scope.principal) ||
              canonicalJson(access.scope.binding) !==
                canonicalJson(access.binding)))
        )
          return yield* Effect.fail(mismatch)
      } else if (!ownerPrincipalRefsEqual(actor, owner))
        return yield* Effect.fail(missing)
      return { folder, resource, head: undefined }
    })
    const { folder, resource } = yield* authorized
    const scope: FolderCallScope = access?.scope ?? {
      kind: "desktop",
      principal: actor,
      resource,
      grantRevision: access?.binding.grantRevision ?? String(folder.generation),
      operationId: access
        ? yield* durableIdentityDigest("outer.bound-folder-call.v1", [
            canonicalJson(access.binding),
          ]).pipe(Effect.mapError(() => unavailable))
        : "committed-files",
    }
    const action = access?.action ?? "read"
    const check = (caller: FolderCallScope, target: LibraryFolderRef) =>
      Effect.gen(function* () {
        if (
          canonicalJson(caller) !== canonicalJson(scope) ||
          canonicalJson(target) !== canonicalJson(resource)
        )
          return yield* Effect.fail(mismatch)
        const { folder: current, head } = yield* authorized
        if (
          current.generation !== folder.generation ||
          current.kindId !== folder.kindId
        )
          return yield* Effect.fail(stale)
        return head
      })
    const versionOf = (
      caller: FolderCallScope,
      target: LibraryFolderRef,
      pin?: ResolvedFolderFile,
    ) =>
      Effect.gen(function* () {
        const grantedHead = yield* check(caller, target)
        let version =
          grantedHead ??
          (yield* repository
            .head(actor, folderId)
            .pipe(Effect.mapError(() => unavailable)))
        if (Option.isNone(manifestAddressOf(version)))
          return yield* Effect.fail(
            unsupported(
              "This provider does not expose immutable managed files.",
            ),
          )
        if (pin) {
          const revision = pin.file.revision
          if (revision.mode !== "versioned") return yield* Effect.fail(mismatch)
          if (member && version.ref.versionId !== revision.version.versionId)
            return yield* Effect.fail(stale)
          while (version.ref.ordinal > revision.version.ordinal) {
            const parent = version.parentVersionRef
            if (
              !parent ||
              parent.ordinal >= version.ref.ordinal ||
              parent.folderId !== folderId ||
              parent.folderGeneration !== folder.generation
            )
              return yield* Effect.fail(stale)
            version = yield* repository
              .getVersion(actor, parent.versionId)
              .pipe(Effect.mapError(() => stale))
          }
          if (canonicalJson(version.ref) !== canonicalJson(revision.version))
            return yield* Effect.fail(stale)
        }
        if (
          version.state !== "available" ||
          version.ref.folderGeneration !== folder.generation ||
          version.ref.kindId !== resource.providerId ||
          version.ref.folderId !== folderId
        )
          return yield* Effect.fail(stale)
        return version
      })
    const directory = (version: SpaceFolderVersion, prefix: string) =>
      Effect.gen(function* () {
        if (prefix !== "" && !allowed(prefix))
          return yield* Effect.fail(missing)
        const entries = yield* runtime
          .committedDirectory(version, prefix)
          .pipe(Effect.mapError(() => unavailable))
        if (!entries) return yield* Effect.fail(missing)
        const names = new Set<string>()
        for (const entry of entries) {
          const key = foldedFolderPath(entry.name)
          if (names.has(key))
            return yield* Effect.fail(
              unsupported("The directory contains ambiguous file names."),
            )
          names.add(key)
        }
        return entries
      })
    const resolveAt = (version: SpaceFolderVersion, path: string) =>
      Effect.gen(function* () {
        if (!allowed(path)) return yield* Effect.fail(missing)
        const split = path.lastIndexOf("/")
        const entries = yield* directory(
          version,
          split < 0 ? "" : path.slice(0, split),
        )
        const entry = entries.find(
          (item) => item.name === path.slice(split + 1),
        )
        if (entry?.kind !== "file") return yield* Effect.fail(missing)
        return {
          file: {
            schemaVersion: "outer.folder-file-ref.v1",
            intent: "read",
            folder: resource,
            path,
            revision: { mode: "versioned", version: version.ref },
          },
          bytes: entry.byteLength,
          integrity: { kind: "file", digest: entry.blobAddress },
        } satisfies ResolvedFolderFile
      })
    const crypto = yield* Effect.context<Crypto>()
    const provider: CommittedReader = {
      mode: "versioned",
      describe: (caller, target) =>
        Effect.gen(function* () {
          const version = yield* versionOf(caller, target)
          return {
            schemaVersion: "outer.resource-descriptor.v1" as const,
            ref: resource,
            revision: version.ref.versionId,
            displayName: folder.displayName,
            capabilities: ["list", "read"],
            permittedActions: access ? [action] : ["list", "read"],
            locations: [],
          }
        }),
      list: (caller, request) =>
        Effect.gen(function* () {
          if (access && action !== "list") return yield* Effect.fail(missing)
          const version = yield* versionOf(caller, request.folder)
          const prefix = request.prefix ?? ""
          const entries = yield* directory(version, prefix)
          const page = entries.flatMap((entry) => {
            const path = prefix === "" ? entry.name : prefix + "/" + entry.name
            if (!allowed(path) || entry.kind === "symlink") return []
            return [
              entry.kind === "file"
                ? { kind: entry.kind, path, bytes: entry.byteLength }
                : { kind: entry.kind, path },
            ]
          })
          const cursorFor = (index: number) =>
            durableIdentityDigest("outer.folder-page.v1", [
              canonicalJson(caller),
              version.ref.versionId,
              prefix,
              String(index),
            ]).pipe(
              Effect.map((hash) => index + "-" + hash),
              Effect.provide(crypto),
              Effect.mapError(() => unavailable),
            )
          const start =
            request.cursor === undefined
              ? 0
              : Number(request.cursor.split("-")[0])
          if (
            request.cursor !== undefined &&
            (!Number.isSafeInteger(start) ||
              start < 1 ||
              start >= page.length ||
              request.cursor !== (yield* cursorFor(start)))
          )
            return yield* Effect.fail(stale)
          const end = start + request.limit
          yield* check(caller, request.folder)
          return {
            entries: page.slice(start, end),
            ...(end < page.length ? { nextCursor: yield* cursorFor(end) } : {}),
          }
        }),
      resolve: (caller, target) =>
        Effect.gen(function* () {
          if (action !== "read") return yield* Effect.fail(missing)
          const version = yield* versionOf(caller, target.folder)
          const file = yield* resolveAt(version, target.path)
          yield* check(caller, target.folder)
          return file
        }),
      read: (caller, pin, range) =>
        Effect.gen(function* () {
          if (action !== "read") return yield* Effect.fail(missing)
          const version = yield* versionOf(caller, pin.file.folder, pin)
          const resolved = yield* resolveAt(version, pin.file.path)
          if (canonicalJson(resolved) !== canonicalJson(pin))
            return yield* Effect.fail(mismatch)
          const bytes = yield* selectedBytes(resolved.bytes, range, (index) =>
            Effect.gen(function* () {
              const result = yield* runtime
                .committedRanges(
                  version,
                  resolved.integrity.digest,
                  resolved.bytes,
                  index,
                )
                .pipe(Effect.mapError(() => unavailable))
              if (result.index !== index || !result.data)
                return yield* Effect.fail(mismatch)
              yield* check(caller, pin.file.folder)
              return result.data
            }),
          )
          yield* check(caller, pin.file.folder)
          return bytes
        }),
    }
    const ranges = (pin: ResolvedFolderFile, index?: number) =>
      Effect.gen(function* () {
        if (action !== "read") return yield* Effect.fail(missing)
        const version = yield* versionOf(scope, pin.file.folder, pin)
        const resolved = yield* resolveAt(version, pin.file.path)
        if (canonicalJson(resolved) !== canonicalJson(pin))
          return yield* Effect.fail(mismatch)
        const result = yield* runtime
          .committedRanges(
            version,
            resolved.integrity.digest,
            resolved.bytes,
            index,
          )
          .pipe(Effect.mapError(() => unavailable))
        yield* check(scope, pin.file.folder)
        if (result.manifest !== undefined) return { manifest: result.manifest }
        return {
          index: result.index,
          dataBase64: Base64.encode(result.data),
          ...(result.proof ? { proof: result.proof } : {}),
        }
      })
    return { provider, scope, resource, ranges }
  })
}

export function authorizedFolderReader<R>(access: BoundRead<R>) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<R>()
    if (access.binding.resource.kind !== "folder")
      return yield* Effect.fail(mismatch)
    const approved: BoundRead<never> = {
      ...access,
      authorize: () => access.authorize().pipe(Effect.provide(context)),
    }
    if (access.binding.resource.providerId === VOLUME_PROVIDER)
      return yield* boundVolumeReader(approved)
    return yield* committedReader(
      access.actor,
      access.binding.resource.id,
      approved,
    )
  })
}

export function readAuthorizedFolderFile<R>(
  access: BoundRead<R>,
  {
    path,
    range,
    revision,
  }: typeof BoundFolderReadOptionsSchema.Type & { readonly path: string },
) {
  return Effect.gen(function* () {
    const { provider, scope, resource } = yield* authorizedFolderReader(access)
    const target = { folder: resource, path }
    const pin = yield* provider.resolve(scope, target)
    if (
      revision &&
      canonicalJson(revision) !== canonicalJson(pin.file.revision)
    )
      return yield* Effect.fail(stale)
    const page = range && boundFolderPage(pin.bytes, range)
    if (range && !page)
      return yield* Effect.fail<SpaceResourceFailure>({
        _tag: "SpaceResourceFailure",
        code: "invalid_request",
        next: "correct",
        message: "Select an offset within the current file.",
      })
    const bytes = yield* provider.read(
      scope,
      pin,
      page ?? { offset: 0, length: pin.bytes },
    )
    if (page || revision) {
      const current = yield* provider.resolve(scope, target)
      if (canonicalJson(current) !== canonicalJson(pin))
        return yield* Effect.fail(stale)
    }
    return { file: pin.file, bytes, page }
  })
}

export function committedFolderFiles(
  actor: OwnerPrincipalRef,
  folderId: SpaceFolderId,
  body: Schema.Schema.Type<typeof CommittedFolderFilesInputSchema>,
) {
  return Effect.gen(function* () {
    const { provider, scope, resource, ranges } = yield* committedReader(
      actor,
      folderId,
    )
    switch (body.action) {
      case "manifest":
        return yield* ranges(body.resolved)
      case "piece":
        return yield* ranges(body.resolved, body.index)
      case "describe":
        return yield* provider.describe(scope, resource)
      case "list":
        return yield* provider.list(scope, { ...body, folder: resource })
      case "resolve":
        return yield* provider.resolve(scope, {
          folder: resource,
          path: body.path,
        })
      default:
        return {
          dataBase64: Base64.encode(
            yield* provider.read(scope, body.resolved, body.range),
          ),
        }
    }
  }).pipe(
    Effect.flatMap(
      Schema.decodeUnknownEffect(CommittedFolderFilesResultSchema, {
        onExcessProperty: "error",
      }),
    ),
    Effect.catchTag("SchemaError", () =>
      Effect.succeed(
        unsupported(
          "The Folder cannot be represented by this version of the reader.",
        ),
      ),
    ),
    Effect.catch((failure: SpaceResourceFailure) => Effect.succeed(failure)),
  )
}
