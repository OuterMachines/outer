import { statfs } from "node:fs/promises"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  personRef,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import {
  FolderTransferRequestSchema,
  type ResolvedFolderFile,
  type LibraryResourceDescriptor,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import {
  VolumeCatalogSchema,
  VOLUME_PROVIDER,
  VOLUME_CHUNK_BYTES,
  type VolumeEntry,
  type VolumeManifest,
  type VolumeCatalog,
  type VolumePieceRequestSchema,
  type VolumePieceReplySchema,
} from "@outer/gate/contracts/volume"
import { makeKeyedPermits } from "#outer/fleet/keyed-permits"
import { LEAD_WRITE_SCHEMA } from "@outer/gate/contracts/lead"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Effect,
  Equal,
  FileSystem,
  Option,
  Path,
  Result,
  Schema,
  Stream,
} from "effect"
import * as Base64 from "effect/encoding/Base64"
import { sha256Hex } from "#outer/crypto/hash"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import { LeadMembers } from "#outer/lead/lead-members"
import { spaceFoldersRoot } from "#outer/folders/current-tree-files"
import { changeVolumeMetadata } from "#outer/folders/volume-metadata"

import {
  inaccessible,
  invalid,
  mismatch,
  staleVolume,
  waitForVolume,
  asVolumeFailure,
} from "#outer/folders/volume-errors"
export {
  inaccessible,
  invalid,
  mismatch,
  staleVolume,
  waitForVolume,
} from "#outer/folders/volume-errors"
import { checkVolumeHead, publishedRevision } from "#outer/folders/volume-index"
import {
  byteCount,
  wireByteCount,
  sources,
  matchesVolumeHead,
  openChunkStore,
  verifyManifest,
  verifyPiece,
  type ByteCount,
  type Proof,
  type StoredFile,
} from "@outermachines/volume"
export const volumeHash = (value: string | Uint8Array) =>
  sha256Hex([value]).pipe(Effect.map((h) => "sha256:" + h))
export const volumeSources = sources
export function volumeLocations(
  catalog: VolumeCatalog,
): LibraryResourceDescriptor["locations"] {
  return volumeSources(catalog).map((computerId) => ({
    computerId,
    role: computerId === catalog.writer ? "host" : "replica",
  }))
}
export function readFolderSource<A, R>(
  actor: ContextIdentityRef,
  sources: readonly string[],
  read: (source: string) => Effect.Effect<A, SpaceResourceFailure, R>,
) {
  return Effect.gen(function* () {
    const members = yield* LeadMembers
    for (const source of sources) {
      const member = members
        .keyOf({ owner: actor, computer: source })
        .pipe(Effect.mapError(() => waitForVolume))
      const before = yield* member
      if (Option.isNone(before)) continue
      const result = yield* Effect.result(read(source))
      if (Result.isSuccess(result)) {
        if (!Equal.equals(before, yield* member))
          return yield* Effect.fail(inaccessible)
        return result.success
      }
      if (result.failure.code !== "unavailable")
        return yield* Effect.fail(result.failure)
    }
    return yield* Effect.fail(waitForVolume)
  })
}
export const volumeAdmission = makeKeyedPermits()

function allowedVolumeTransition(
  previous: VolumeCatalog | null,
  next: VolumeCatalog,
  here: string,
  version: string | null,
) {
  if (!previous)
    return (
      !next.management &&
      next.writer === here &&
      next.registrationSource === here &&
      next.generation === 1
    )
  if (previous.management?.action === "revoke") return false
  if (!Equal.equals(previous.management, next.management)) {
    const change = next.management
    return (
      previous.writer === here &&
      change?.expectedVersion === version &&
      (change.action === "revoke" ||
        !previous.moves.some((move) => move.state === "switching")) &&
      canonicalJson(next) ===
        canonicalJson(changeVolumeMetadata(previous, change, next.displayName))
    )
  }
  if (
    previous.displayName !== next.displayName ||
    (previous.index && !next.index) ||
    previous.registrationSource !== next.registrationSource ||
    canonicalJson(previous.resource) !== canonicalJson(next.resource)
  )
    return false
  const active = previous.moves.find((move) => move.state === "switching")
  if (active) {
    const publish = active.destination === here
    if (!publish && active.source !== here) return false
    const legal = {
      ...previous,
      writer: publish ? active.destination : active.source,
      generation: active.generation + (publish ? 1 : 0),
      moves: previous.moves.map((m) =>
        m === active ? { ...m, state: publish ? "confirmed" : "canceled" } : m,
      ),
    }
    return canonicalJson(legal) === canonicalJson(next)
  }
  if (
    previous.writer !== next.writer ||
    previous.generation !== next.generation
  )
    return false
  const pending = next.moves.find((move) => move.state === "switching")
  if (!pending) return true
  const ready = previous.moves.find(
    (move) => move.operationId === pending.operationId,
  )
  return (
    here === previous.writer &&
    ready?.state === "ready" &&
    canonicalJson(next) ===
      canonicalJson({
        ...previous,
        moves: previous.moves.map((m) =>
          m === ready ? { ...m, state: "switching" } : m,
        ),
      })
  )
}
export const volumeManagementSnapshot = (
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  freshness?: "currentIfConnected",
) =>
  Effect.gen(function* () {
    if (!/^volume:[a-z0-9-]{16,80}$/u.test(folderId))
      return yield* Effect.fail(invalid)
    const clients = yield* LeadClients
    const here = yield* clients.computer
    const client = clients.of(actor)
    const key = "volume/" + folderId
    const reply = yield* client.read({ keys: [key] }, freshness)
    if (reply.outcome !== "read") return yield* Effect.fail(waitForVolume)
    const current = reply.objects.find((item) => item.key === key)
    if (!current) return yield* Effect.fail(waitForVolume)
    const catalog =
      current.value === null
        ? null
        : yield* Schema.decodeUnknownEffect(VolumeCatalogSchema, {
            onExcessProperty: "error",
          })(current.value)
    if (
      catalog &&
      (!Equal.equals(catalog.resource.owner, actor) ||
        catalog.resource.id !== folderId ||
        catalog.resource.providerId !== VOLUME_PROVIDER)
    )
      return yield* Effect.fail(inaccessible)
    const save = (next: VolumeCatalog) =>
      Effect.gen(function* () {
        if (!allowedVolumeTransition(catalog, next, here, current.version))
          return yield* Effect.fail(staleVolume)
        yield* checkVolumeHead(actor, next)
        const signer = yield* LeadSigner
        const write = yield* signer.write({
          schema: LEAD_WRITE_SCHEMA,
          author: here,
          owner: actor,
          key,
          expected: current.version,
          value: next,
          content: [],
          writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
        })
        const answer = yield* client.write({ write })
        if (answer.outcome !== "written") {
          if (answer.reason !== "version_moved")
            return yield* Effect.fail(waitForVolume)
          const observed = answer.current
          if (
            observed?.key === key &&
            observed.version &&
            observed.revision &&
            matchesVolumeHead(current.version, next, {
              version: observed.version,
              head: observed.value,
            })
          )
            return observed.version
          return yield* Effect.fail(staleVolume)
        }
        if (answer.revision === 0 || answer.version !== write.id)
          return yield* Effect.fail(waitForVolume)
        return answer.version
      })
    return { catalog, here, save, version: current.version }
  })

export const volumeSnapshot = (
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  freshness?: "currentIfConnected",
) =>
  volumeManagementSnapshot(actor, folderId, freshness).pipe(
    Effect.tap(({ catalog }) =>
      catalog?.management?.action === "revoke"
        ? Effect.fail(inaccessible)
        : Effect.void,
    ),
  )

export function receivedVolumePiece(
  manifest: VolumeManifest,
  index: number,
  piece: { readonly dataBase64: string; readonly proof?: Proof },
) {
  return Effect.gen(function* () {
    const bytes = Base64.decode(piece.dataBase64)
    if (bytes._tag === "Failure") return yield* Effect.fail(mismatch)
    const data = bytes.success
    yield* verifyPiece(manifest, index, data, piece.proof).pipe(
      Effect.mapError(() => mismatch),
    )
    return piece.proof ? { data, proof: piece.proof } : { data }
  })
}

const recentHeaders = new Map<string, VolumeManifest>()
const HEADER_LIMIT = 24
export function remoteVolumeHeader<E, R>(
  entry: StoredFile,
  receive: Effect.Effect<VolumeManifest, E, R>,
) {
  return Effect.gen(function* () {
    const key = entry.manifestDigest
    const cached = recentHeaders.get(key)
    if (cached && cached.bytes === entry.bytes) return cached
    const verified = yield* verifyManifest(entry, yield* receive).pipe(
      Effect.mapError(() => mismatch),
    )
    if (recentHeaders.size >= HEADER_LIMIT) {
      const oldest = recentHeaders.keys().next()
      if (!oldest.done) recentHeaders.delete(oldest.value)
    }
    recentHeaders.set(key, verified)
    return verified
  })
}

export const volumeStoreRoot = (
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  area: "volume-v1" | "job-stages-v1" | "job-inputs-v1" = "volume-v1",
) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const db = yield* SqliteGatewayDatabase
    if (db.path === ":memory:") return yield* Effect.fail(waitForVolume)
    return path.join(
      spaceFoldersRoot(path, db.path),
      area,
      (yield* volumeHash(canonicalJson([actor, folderId]))).slice(7),
    )
  })

export const volumeDisk = (
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  area: "volume-v1" | "job-stages-v1" | "job-inputs-v1" = "volume-v1",
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* volumeStoreRoot(actor, folderId, area)
    const store = yield* openChunkStore(root).pipe(
      Effect.mapError(asVolumeFailure),
    )
    const capacity = (bytes: ByteCount) =>
      Effect.gen(function* () {
        const space = yield* Effect.tryPromise(() =>
          statfs(root, { bigint: true }),
        ).pipe(Effect.mapError(() => waitForVolume))
        if (
          byteCount(bytes) + BigInt(VOLUME_CHUNK_BYTES) >
          space.bavail * space.bsize
        )
          return yield* Effect.fail<SpaceResourceFailure>({
            _tag: "SpaceResourceFailure",
            code: "unavailable",
            next: "wait",
            message: "Free storage before receiving this file.",
            missingRequirement: "storage",
          })
        return yield* Effect.void
      })
    const put = (
      entry: StoredFile,
      m: VolumeManifest,
      index: number,
      data: string,
      proof?: Proof,
    ) =>
      Effect.gen(function* () {
        const bytes = Base64.decode(data)
        if (bytes._tag === "Failure") return yield* Effect.fail(invalid)
        return yield* store
          .put(entry, m, index, bytes.success, proof)
          .pipe(Effect.mapError(asVolumeFailure))
      })
    const reply = (entry: StoredFile, m: VolumeManifest, index: number) =>
      Effect.gen(function* () {
        const { data, proof } = yield* store
          .verified(entry, m, index)
          .pipe(Effect.mapError(asVolumeFailure))
        return {
          kind: "piece" as const,
          index,
          dataBase64: Base64.encode(data),
          ...(proof ? { proof } : {}),
        }
      })
    const capture = (
      id: string,
      chunks: Stream.Stream<Uint8Array, SpaceResourceFailure>,
      maximum: ByteCount,
    ) =>
      store
        .capture(
          id,
          chunks.pipe(Stream.tap((bytes) => capacity(bytes.byteLength))),
          maximum,
        )
        .pipe(
          Effect.mapError((error) =>
            error._tag === "VolumeError" ? asVolumeFailure(error) : error,
          ),
        )
    const writeContents = (e: StoredFile, relative: string) =>
      Effect.gen(function* () {
        const directory = yield* fs.makeTempDirectoryScoped({ directory: root })
        const target = path.join(directory, relative)
        if (path.relative(directory, target) !== relative)
          return yield* Effect.fail(invalid)
        yield* fs.makeDirectory(path.dirname(target), {
          recursive: true,
          mode: 0o700,
        })
        if ((yield* fs.realPath(path.dirname(target))) !== path.dirname(target))
          return yield* Effect.fail(inaccessible)
        const handle = yield* fs.open(target, {
          flag: "wx",
          noFollow: true,
          mode: 0o600,
        })
        yield* Stream.runForEach(store.stream(e), (data) =>
          handle.writeAll(data),
        )
        yield* handle.sync
        return directory
      })
    return {
      ...store,
      store,
      put,
      reply,
      capacity,
      capture,
      writeContents,
    }
  })
export function volumeRange(bytes: ByteCount, index: number | null) {
  const at = index === null ? 0n : BigInt(index) * BigInt(VOLUME_CHUNK_BYTES)
  const rest = byteCount(bytes) - at
  if (
    index !== null &&
    (index < 0 || !Number.isSafeInteger(index) || rest <= 0n)
  )
    return undefined
  return {
    offset: wireByteCount(at),
    length:
      index === null
        ? bytes
        : Number(
            rest < BigInt(VOLUME_CHUNK_BYTES)
              ? rest
              : BigInt(VOLUME_CHUNK_BYTES),
          ),
  }
}

export const resolveVolumeFile = (
  catalog: VolumeCatalog,
  e: VolumeEntry,
): ResolvedFolderFile => ({
  file: {
    schemaVersion: "outer.folder-file-ref.v1",
    intent: "read",
    path: e.path,
    folder: catalog.resource,
    revision: { mode: "volume", revision: e.commitId },
  },
  bytes: e.bytes,
  integrity: {
    kind: "verified_ranges",
    manifestDigest: e.manifestDigest,
    chunkBytes: VOLUME_CHUNK_BYTES,
  },
})
export const volumeTransfer = (
  catalog: VolumeCatalog,
  entry: VolumeEntry,
  destination: VolumeCatalog["writer"],
  index: number | null,
  operationId: string | null,
  source: string,
) =>
  Effect.gen(function* () {
    const range = volumeRange(entry.bytes, index)
    if (
      destination === source ||
      !volumeSources(catalog).some((id) => id === source) ||
      (operationId !== null && source !== catalog.writer) ||
      !range
    )
      return yield* Effect.fail(invalid)
    const authority = {
      principal: catalog.resource.owner,
      resource: catalog.resource,
      grantRevision: String(catalog.generation),
    }
    const scope =
      operationId === null
        ? {
            ...authority,
            kind: "desktop" as const,
            operationId: entry.commitId,
          }
        : {
            ...authority,
            kind: "replication" as const,
            generation: catalog.generation,
            operationId,
          }
    const transferId = yield* volumeHash(
      canonicalJson([scope, source, destination, entry.commitId, index]),
    ).pipe(Effect.mapError(() => waitForVolume))
    return yield* Schema.decodeUnknownEffect(FolderTransferRequestSchema)({
      schemaVersion: "outer.folder-transfer.v1",
      transferId,
      scope,
      source,
      destination,
      object: resolveVolumeFile(catalog, entry),
      range,
      traffic: operationId === null ? "bulk" : "background",
    }).pipe(Effect.mapError(() => invalid))
  })

export const answerVolumePiece = (
  personId: string,
  peer: string,
  request: typeof VolumePieceRequestSchema.Type,
) =>
  Effect.gen(function* () {
    const actor = personRef(personId)
    const members = yield* LeadMembers
    const membership = members.keyOf({ owner: actor, computer: peer })
    const member = yield* membership
    if (Option.isNone(member) || peer !== request.destination)
      return yield* Effect.fail(inaccessible)
    const snapshot = yield* volumeSnapshot(actor, request.folderId)
    const c = snapshot.catalog
    if (!c || request.generation !== c.generation)
      return yield* Effect.fail(inaccessible)
    if (
      request.operationId !== null &&
      !c.moves.some(
        (move) =>
          move.operationId === request.operationId &&
          move.destination === peer &&
          move.source === snapshot.here &&
          move.generation === c.generation &&
          move.state === "copying",
      )
    )
      return yield* Effect.fail(inaccessible)
    const entry = yield* publishedRevision(actor, c, request.revision)
    if (!entry) return yield* Effect.fail(inaccessible)
    const transfer = yield* volumeTransfer(
      c,
      entry,
      request.destination,
      request.index,
      request.operationId,
      snapshot.here,
    )
    if (transfer.source !== snapshot.here || transfer.destination !== peer)
      return yield* Effect.fail(inaccessible)
    const disk = yield* volumeDisk(actor, request.folderId)
    const manifest = yield* disk.manifest(entry)
    const result: typeof VolumePieceReplySchema.Type =
      request.index === null
        ? { kind: "manifest", manifest }
        : yield* disk.reply(entry, manifest, request.index)
    if (
      !Equal.equals(member, yield* membership) ||
      (yield* volumeSnapshot(actor, request.folderId)).version !==
        snapshot.version
    )
      return yield* Effect.fail(inaccessible)
    return result
  }).pipe(Effect.catch(() => Effect.succeed({ kind: "unavailable" } as const)))
