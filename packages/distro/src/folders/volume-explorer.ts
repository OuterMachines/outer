import { volumeOperation, validVolumePath } from "#outer/folders/volume"
import { volumeIndex } from "#outer/folders/volume-index"
import {
  invalid,
  inaccessible,
  mismatch,
  receivedVolumePiece,
  staleVolume,
  volumeSnapshot,
  waitForVolume,
} from "#outer/folders/volume-storage"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { resourceView } from "#outer/spaces/resource-authority"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  SpaceFolderError,
  type SpaceFolderId,
  type FolderFileEntry,
  type FolderFilesListResult,
} from "@outer/gate/contracts/space-folders"
import {
  SpaceResourceFailureSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import { byteCount, manifestDigest } from "@outermachines/volume"
import { Effect, Equal, Option, Schema, Stream } from "effect"

export interface VolumeExplorerRequest {
  readonly actor: ContextIdentityRef
  readonly folderId: SpaceFolderId
  readonly spaceId?: string | undefined
}

export const volumeExplorerFailure =
  (folderId: SpaceFolderId) => (error: SpaceResourceFailure) =>
    new SpaceFolderError({
      folderId,
      code:
        error.code === "not_found"
          ? "managed_path_missing"
          : error.code === "denied"
            ? "folder_authorization_denied"
            : error.code === "invalid_request"
              ? "manifest_invalid"
              : error.code === "unavailable"
                ? "provider_unavailable"
                : "folder_head_conflict",
      message: error.message,
    })

export const volumeReadOnly: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "denied",
  message: "This Volume does not allow publishing files here.",
  next: "stop",
}

export function openExplorerVolume(input: VolumeExplorerRequest) {
  return Effect.gen(function* () {
    const { actor, folderId, spaceId } = input
    const { catalog, here } = yield* volumeSnapshot(
      actor,
      folderId,
      "currentIfConnected",
    ).pipe(
      Effect.mapError((error) =>
        Schema.is(SpaceResourceFailureSchema)(error) ? error : waitForVolume,
      ),
    )
    if (!catalog) return yield* Effect.fail(inaccessible)
    const access = Effect.gen(function* () {
      if (spaceId === undefined) return { writable: true, stamp: undefined }
      const view = yield* resourceView(actor, spaceId)
      const binding = view.bindings.find(
        (item) =>
          item.mode === "volume" &&
          Equal.equals(item.stamp.resource, catalog.resource),
      )
      if (
        !binding ||
        !binding.actions.includes("list") ||
        !binding.actions.includes("read")
      )
        return yield* Effect.fail(inaccessible)
      return {
        writable:
          binding.ceiling === "read_write" &&
          binding.actions.includes("stage") &&
          binding.actions.includes("publish"),
        stamp: binding.stamp,
      }
    })
    const permission = yield* access
    const verify = Effect.gen(function* () {
      const current = yield* access
      if (!Equal.equals(current, permission))
        return yield* Effect.fail(staleVolume)
      return yield* Effect.void
    })
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const recheck = verify.pipe(Effect.provide(context))
    const writerAvailable = Effect.gen(function* () {
      if (
        !permission.writable ||
        catalog.moves.some((move) => move.state === "switching")
      )
        return false
      if (catalog.writer === here) return true
      const member = yield* (yield* LeadMembers).keyOf({
        owner: actor,
        computer: catalog.writer,
      })
      if (Option.isNone(member)) return false
      const links = yield* LeadConnections
      return (
        (yield* links.followsNow(actor)) === catalog.writer ||
        (yield* links.present(actor)).some(
          (link) => link.computer === catalog.writer,
        )
      )
    })
    const files = yield* volumeIndex(actor, catalog)
    return { catalog, here, files, writerAvailable, recheck }
  })
}

type ExplorerListing = VolumeExplorerRequest & {
  readonly path: string
  readonly query: string
  readonly limit: number
}

export function listExplorerVolume(
  input: ExplorerListing,
  mediaType: (path: string) => string,
) {
  return Effect.gen(function* () {
    const { path, query, limit, folderId } = input
    if (path && !validVolumePath(path)) return yield* Effect.fail(invalid)
    const { catalog, files, recheck, writerAvailable } =
      yield* openExplorerVolume(input)
    const entries: FolderFileEntry[] = []
    const pending = [{ path, start: 0 }]
    let truncated = false
    while (pending.length && !truncated) {
      const directory = pending.pop()
      if (!directory) break
      const page = yield* files.list(
        directory.path,
        directory.start,
        query ? 256 : Math.min(256, limit + 1),
      )
      const end = directory.start + page.entries.length
      if (end < page.total) {
        if (end <= directory.start) return yield* Effect.fail(mismatch)
        pending.push({ path: directory.path, start: end })
      }
      for (const item of page.entries) {
        if (query && item.kind === "directory")
          pending.push({ path: item.path, start: 0 })
        if (query && !item.path.toLowerCase().includes(query)) continue
        if (entries.length === limit) {
          truncated = true
          break
        }
        const name = item.path.slice(item.path.lastIndexOf("/") + 1)
        const common = { path: item.path, name }
        if (item.kind === "directory")
          entries.push({ ...common, kind: "dir", sizeBytes: 0 })
        else {
          const file = yield* files.resolve(item.path)
          if (!file) return yield* Effect.fail(mismatch)
          entries.push({
            ...common,
            kind: "file",
            sizeBytes: Number(file.bytes),
            mediaType: mediaType(name),
            revision: file.commitId,
          })
        }
      }
    }
    entries.sort((a, b) =>
      a.kind === b.kind
        ? a.path.localeCompare(b.path)
        : a.kind === "dir"
          ? -1
          : 1,
    )
    const writable = yield* writerAvailable
    yield* recheck
    return {
      folderId,
      path,
      generation: catalog.generation,
      writable,
      entries,
      truncated,
    } satisfies FolderFilesListResult
  }).pipe(Effect.mapError(volumeExplorerFailure(input.folderId)))
}

function fileRange(range: string | undefined, size: bigint) {
  if (range === undefined) return { offset: 0n, end: size, status: 200 }
  const parts = /^bytes=(\d*)-(\d*)$/iu.exec(range.trim())
  if (!parts || !size) return undefined
  const [, first = "", last = ""] = parts
  if (!first) {
    if (!last || !BigInt(last)) return undefined
    const length = BigInt(last)
    return {
      offset: length > size ? 0n : size - length,
      end: size,
      status: 206,
    }
  }
  const offset = BigInt(first)
  const end = last ? BigInt(last) + 1n : size
  if (offset >= size || offset >= end) return undefined
  return { offset, end: end > size ? size : end, status: 206 }
}

export function readExplorerVolume(
  input: VolumeExplorerRequest & {
    readonly path: string
    readonly revision?: string | undefined
    readonly range?: string | undefined
  },
) {
  return Effect.gen(function* () {
    const { path, actor, folderId, revision } = input
    if (!validVolumePath(path)) return yield* Effect.fail(invalid)
    const { files, recheck } = yield* openExplorerVolume(input)
    const entry = yield* files.resolve(path)
    if (!entry) return yield* Effect.fail(inaccessible)
    if (revision !== undefined && revision !== entry.commitId)
      return yield* Effect.fail(staleVolume)
    const size = byteCount(entry.bytes)
    const range = fileRange(input.range, size)
    const headers = {
      "accept-ranges": "bytes",
      etag: '"' + entry.commitId + '"',
    }
    if (!range)
      return {
        status: 416,
        headers: { ...headers, "content-range": "bytes */" + size },
        stream: Stream.empty,
      }
    const base = { protocol: 1, revision: entry.commitId } as const
    const answer = yield* volumeOperation(
      actor,
      folderId,
      { ...base, action: "manifest" },
      recheck,
    )
    if ("_tag" in answer) return yield* Effect.fail(answer)
    if (
      !("kind" in answer) ||
      answer.kind !== "manifest" ||
      manifestDigest(answer.manifest) !== entry.manifestDigest ||
      answer.manifest.bytes !== entry.bytes
    )
      return yield* Effect.fail(mismatch)
    const { manifest } = answer
    const { offset, end, status } = range
    const width = BigInt(manifest.chunkBytes)
    const first = Number(offset / width)
    const last = Number((end - 1n) / width)
    const part = (index: number) =>
      Effect.gen(function* () {
        const piece = yield* volumeOperation(
          actor,
          folderId,
          { ...base, action: "read", index },
          recheck,
        )
        if ("_tag" in piece) return yield* Effect.fail(piece)
        if (
          !("kind" in piece) ||
          piece.kind !== "piece" ||
          piece.index !== index
        )
          return yield* Effect.fail(mismatch)
        const { data } = yield* receivedVolumePiece(manifest, index, piece)
        const at = BigInt(index) * width
        yield* recheck
        return data.subarray(
          index === first ? Number(offset - at) : 0,
          index === last ? Number(end - at) : data.length,
        )
      })
    const context =
      yield* Effect.context<Effect.Services<ReturnType<typeof part>>>()
    const stream = !size
      ? Stream.empty
      : Stream.concat(
          Stream.make(yield* part(first)),
          first === last
            ? Stream.empty
            : Stream.range(first + 1, last, 1).pipe(
                Stream.mapEffect(part),
                Stream.provideContext(context),
              ),
        )
    return {
      status,
      headers: {
        ...headers,
        "content-length": String(end - offset),
        ...(status === 206
          ? {
              "content-range":
                "bytes " + offset + "-" + (end - 1n) + "/" + size,
            }
          : {}),
      },
      stream,
    }
  }).pipe(Effect.mapError(volumeExplorerFailure(input.folderId)))
}
