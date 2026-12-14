import { PAGED_VOLUME_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION } from "@outer/gate/contracts/folder-kind-provider"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import {
  SpaceResourceFailureSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import {
  VOLUME_PROVIDER,
  VolumeResultSchema,
  VolumePieceReplySchema,
  VolumeListSchema,
  VolumeCatalogSchema,
  type VolumeList,
  type VolumeInput,
  type VolumeEntry,
  type VolumeCatalog,
} from "@outer/gate/contracts/volume"
import {
  receiveReplica,
  verifyReplica,
  byteCount,
  chunkCount,
  changeWriter,
  requireWriter,
  revisionTransactions,
  VolumeError,
  planReplica,
  validPath,
  wireByteCount,
  type ByteCount,
} from "@outermachines/volume"
import {
  replicaAuthority,
  withVolumeDecision,
  checkVolumeId,
} from "#outer/folders/volume-custody"
import { announceMove } from "#outer/folders/volume-move"
import { describeVolume, manageVolume } from "#outer/folders/volume-management"
import { settleVolume } from "#outer/folders/volume-settlement"
import { asVolumeFailure } from "#outer/folders/volume-errors"
import { publishedRevision, volumeIndex } from "#outer/folders/volume-index"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Duration, Effect, Option, Schema } from "effect"
import * as Base64 from "effect/encoding/Base64"
import { askComputerService } from "#outer/fleet/computer-services"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { LeadClients } from "#outer/lead/lead-client"
import {
  askVolumeProvider,
  checkVolumeReaders,
} from "#outer/folders/volume-provider"
import {
  acceptsVolumeMoves,
  admitVolumeRegistration,
  admitVolumeMove,
} from "#outer/folders/volume-admission"
import {
  confirmVolumeSwitch,
  volumeMoveLead,
} from "#outer/folders/volume-switch"
import { LeadMembers } from "#outer/lead/lead-members"
import {
  volumeSnapshot,
  volumeLocations,
  volumeSources,
  readFolderSource,
  resolveVolumeFile,
  volumeTransfer,
  volumeDisk,
  receivedVolumePiece,
  remoteVolumeHeader,
  volumeHash,
  invalid,
  inaccessible,
  mismatch,
  waitForVolume,
  staleVolume,
} from "#outer/folders/volume-storage"

const visibleVolumeFiles = (catalog: VolumeCatalog) => {
  const files = new Map<string, VolumeEntry>()
  for (const entry of catalog.entries)
    if (entry.status === "published") {
      if (entry.removedBy) files.delete(entry.path)
      else files.set(entry.path, entry)
    }
  return files
}
export const validVolumePath = validPath
export const volumePage = (
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
  body: Extract<VolumeInput, { action: "list" }>,
  version: string | null,
) =>
  Effect.gen(function* () {
    const prefix = body.prefix ? body.prefix + "/" : ""
    const cursor = (n: number) =>
      volumeHash(canonicalJson([catalog.resource, version, prefix, n])).pipe(
        Effect.map((h) => n + "-" + h),
      )
    const start =
      body.cursor === undefined ? 0 : Number(body.cursor.split("-")[0])
    if (
      body.cursor !== undefined &&
      (!Number.isSafeInteger(start) ||
        start <= 0 ||
        body.cursor !== (yield* cursor(start)))
    )
      return yield* Effect.fail(staleVolume)
    const view = yield* volumeIndex(actor, catalog)
    const { entries, total } = yield* view.list(
      body.prefix ?? "",
      start,
      body.limit,
    )
    if (start > 0 && !entries.length) return yield* Effect.fail(staleVolume)
    const end = start + entries.length
    return end < total
      ? { entries, nextCursor: yield* cursor(end) }
      : { entries }
  })
export function listVolumes(actor: ContextIdentityRef) {
  return Effect.gen(function* () {
    const reply = yield* (yield* LeadClients)
      .of(actor)
      .read({ prefix: "volume/" }, "currentIfConnected")
    if (reply.outcome !== "read") return yield* Effect.fail(waitForVolume)
    const volumes: VolumeList["volumes"][number][] = []
    for (const object of reply.objects) {
      if (object.value === null) continue
      const catalog = yield* Schema.decodeUnknownEffect(VolumeCatalogSchema, {
        onExcessProperty: "error",
      })(object.value)
      const { resource, displayName, generation, writer, registrationSource } =
        catalog
      if (
        catalog.management?.action === "revoke" ||
        object.key !== "volume/" + resource.id ||
        !ownerPrincipalRefsEqual(actor, resource.owner) ||
        resource.providerId !== VOLUME_PROVIDER
      )
        continue
      if (!object.version) return yield* Effect.fail(waitForVolume)
      let size = 0n
      if (!catalog.index)
        for (const file of visibleVolumeFiles(catalog).values())
          size += byteCount(file.bytes)
      const bytes = catalog.index?.bytes ?? wireByteCount(size)
      volumes.push({
        catalogVersion: object.version,
        resource,
        displayName,
        generation,
        writer,
        registrationSource,
        bytes,
        locations: volumeLocations(catalog),
      })
    }
    return yield* Schema.decodeUnknownEffect(VolumeListSchema, {
      onExcessProperty: "error",
    })({ volumes })
  }).pipe(Effect.mapError(() => waitForVolume))
}
export const volumeOperation = (
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  body: Exclude<VolumeInput, { action: "writeAtHost" | "moveAt" }>,
  recheck: Effect.Effect<void, SpaceResourceFailure> = Effect.void,
  advanceVersion?: string,
) =>
  Effect.gen(function* () {
    if (body.action === "rename" || body.action === "revoke")
      return yield* manageVolume(actor, folderId, body, recheck)
    const {
      catalog,
      here,
      version,
      save: write,
    } = yield* volumeSnapshot(
      actor,
      folderId,
      body.action === "read" ||
        body.action === "put" ||
        body.action === "progress" ||
        advanceVersion !== undefined
        ? undefined
        : "currentIfConnected",
    )
    const save = (next: VolumeCatalog) => Effect.andThen(recheck, write(next))
    yield* recheck
    if (body.action === "register") {
      if (catalog) {
        if (
          catalog.registrationSource !== here ||
          catalog.displayName !== body.displayName
        )
          return yield* Effect.fail(mismatch)
        if (!version) return yield* Effect.fail(waitForVolume)
        return describeVolume(catalog, here, version)
      }
      yield* admitVolumeRegistration
      yield* checkVolumeReaders(actor)
      const next: VolumeCatalog = {
        family: "volume",
        protocol: 1,
        resource: {
          kind: "folder",
          schemaVersion: "outer.resource-ref.v1",
          id: folderId,
          providerId: VOLUME_PROVIDER,
          owner: actor,
        },
        registrationSource: here,
        writer: here,
        generation: 1,
        displayName: body.displayName,
        entries: [],
        moves: [],
      }
      return describeVolume(next, here, yield* save(next))
    }
    if (!catalog || !version) return yield* Effect.fail(inaccessible)
    if (
      body.action === "advance" &&
      advanceVersion !== undefined &&
      version !== advanceVersion
    )
      return yield* Effect.fail(staleVolume)
    if (body.action === "describe")
      return {
        ...describeVolume(catalog, here, version),
        acceptsMoves: yield* acceptsVolumeMoves,
      }
    if (body.action === "list")
      return yield* volumePage(actor, catalog, body, version)
    if (body.action === "resolve") {
      const entry = yield* (yield* volumeIndex(actor, catalog)).resolve(
        body.path,
      )
      if (!entry) return yield* Effect.fail(inaccessible)
      return resolveVolumeFile(catalog, entry)
    }
    const isWriter = catalog.writer === here
    const pull = (
      e: VolumeEntry,
      index: number | null,
      operationId: string | null,
    ) =>
      readFolderSource(
        actor,
        (operationId === null
          ? volumeSources(catalog)
          : [catalog.writer]
        ).filter((id) => id !== here),
        (source) =>
          Effect.gen(function* () {
            const request = yield* volumeTransfer(
              catalog,
              e,
              here,
              index,
              operationId,
              source,
            )
            const response = yield* askComputerService({
              personId: actor.contextIdentityId,
              computerId: request.source,
              computerName: request.source,
              service: PAGED_VOLUME_SERVICE,
              name: "volume-piece.request",
              lane: "bulk",
              value: {
                protocol: 1,
                folderId,
                generation: catalog.generation,
                revision: e.commitId,
                index,
                operationId,
                destination: request.destination,
              },
              within: Duration.seconds(30),
              what: "Requesting a verified Volume range",
              cannot: "read this Volume revision",
              changes: false,
            }).pipe(Effect.mapError(() => waitForVolume))
            const answer = yield* Schema.decodeUnknownEffect(
              VolumePieceReplySchema,
              { onExcessProperty: "error" },
            )(response).pipe(Effect.mapError(() => mismatch))
            if (answer.kind === "unavailable")
              return yield* Effect.fail(waitForVolume)
            return answer
          }),
      )
    const remoteManifest = (entry: VolumeEntry, op: string | null) =>
      Effect.gen(function* () {
        const reply = yield* pull(entry, null, op)
        if (reply.kind !== "manifest") return yield* Effect.fail(waitForVolume)
        return reply.manifest
      })
    const readPiece = (
      entry: VolumeEntry,
      index: number,
      operationId: string | null,
    ) =>
      Effect.gen(function* () {
        const reply = yield* pull(entry, index, operationId)
        if (reply.kind !== "piece" || reply.index !== index)
          return yield* Effect.fail(mismatch)
        return reply
      })
    if (body.action === "manifest" || body.action === "read") {
      const entry = yield* publishedRevision(actor, catalog, body.revision)
      if (!entry) return yield* Effect.fail(inaccessible)
      const host = volumeSources(catalog).includes(here)
        ? yield* volumeDisk(actor, folderId)
        : undefined
      const manifest = yield* Effect.gen(function* () {
        if (!host)
          return yield* remoteVolumeHeader(entry, remoteManifest(entry, null))
        const local = yield* Effect.option(host.manifest(entry))
        if (Option.isSome(local)) return local.value
        const header = yield* remoteManifest(entry, null)
        yield* host.putManifest(entry, header)
        return header
      })
      yield* recheck
      if (body.action === "manifest") return { kind: "manifest", manifest }
      if (body.index >= chunkCount(manifest)) return yield* Effect.fail(invalid)
      if (host) {
        const local = yield* Effect.option(
          host.reply(entry, manifest, body.index),
        )
        if (Option.isSome(local)) return local.value
        yield* host.capacity(manifest.chunkBytes)
      }
      const piece = yield* readPiece(entry, body.index, null)
      yield* recheck
      if (host)
        yield* host.put(
          entry,
          manifest,
          body.index,
          piece.dataBase64,
          piece.proof,
        )
      else yield* receivedVolumePiece(manifest, body.index, piece)
      return piece
    }
    const files = yield* volumeIndex(actor, catalog)
    const status = (
      e: VolumeEntry,
      missing: readonly number[] = [],
      nextIndex?: number,
    ) =>
      e.status === "published"
        ? { kind: "published", file: resolveVolumeFile(catalog, e).file }
        : {
            kind: "stage",
            entry: e,
            missing,
            ...(nextIndex !== undefined ? { nextIndex } : {}),
          }
    if (body.action === "getCommit") {
      const entry = yield* files.lookup(body.commitId)
      return entry ? status(entry) : { kind: "absent" }
    }
    const switching = catalog.moves.find((m) => m.state === "switching")
    if (
      switching &&
      ((body.action !== "move" && body.action !== "abort") ||
        body.operationId !== switching.operationId)
    )
      return yield* Effect.fail(staleVolume)
    if ("operationId" in body && body.action !== "delete") {
      const current =
        catalog.moves.find((m) => m.operationId === body.operationId) ??
        (yield* files.replica(body.operationId))
      const result = (
        move: VolumeCatalog["moves"][number],
        transferred: ByteCount = 0,
      ) => ({ kind: "replication", move, transferred })
      if (
        current?.state === "confirmed" &&
        body.action === "move" &&
        current.destination === here &&
        body.generation === current.generation
      )
        return result(current)
      if (body.action === "replicate") {
        if (!isWriter || body.generation !== catalog.generation)
          return yield* Effect.fail(staleVolume)
        const { move, created } = yield* planReplica(
          catalog,
          body.operationId,
          body.destination,
          here,
          body.generation,
          current,
        )
        if (!created) return result(move)
        yield* checkVolumeReaders(actor)
        const members = yield* LeadMembers
        if (
          Option.isNone(
            yield* members.keyOf({ owner: actor, computer: body.destination }),
          )
        )
          return yield* Effect.fail(inaccessible)
        yield* admitVolumeMove
        yield* save(yield* files.compact([...catalog.moves, move]))
        return result(move)
      }
      if (body.generation !== catalog.generation)
        return yield* Effect.fail(staleVolume)
      if (!current || current.generation !== catalog.generation)
        return yield* Effect.fail(inaccessible)
      if (body.action === "abort") {
        if (!isWriter || current.state === "confirmed")
          return yield* Effect.fail(mismatch)
        if (current.state === "canceled") return result(current)
        const { move, moves } = yield* changeWriter(
          catalog,
          current.operationId,
          here,
          "canceled",
        ).pipe(Effect.mapError(asVolumeFailure))
        yield* save({ ...catalog, moves })
        return result(move)
      }
      if (current.destination !== here || current.state === "canceled")
        return yield* Effect.fail(mismatch)
      if (
        body.action === "move" &&
        current.state !== "ready" &&
        current.state !== "switching"
      )
        return yield* Effect.fail(staleVolume)
      if (body.action === "move" && current.state === "ready")
        yield* admitVolumeMove
      if (body.action === "move" && files.pending)
        return yield* Effect.fail<SpaceResourceFailure>({
          _tag: "SpaceResourceFailure",
          code: "conflict",
          next: "reconcile",
          message: "Settle pending Volume uploads before moving the writer.",
        })
      if (body.action === "advance") {
        const verify = yield* replicaAuthority(actor, catalog, here, version)
        const disk = yield* volumeDisk(actor, folderId)
        const { moves, move, progress } = yield* receiveReplica(
          {
            writer: catalog,
            computerId: here,
            operationId: current.operationId,
            version,
            limit: catalog.index ? 64 : 8,
            chunks: disk.store,
            page: files.revisions,
            verify: Effect.andThen(recheck, verify),
          },
          {
            computerId: current.source,
            describe: (entry) => remoteManifest(entry, current.operationId),
            fetch: (entry, manifest, index) =>
              Effect.gen(function* () {
                if (index >= chunkCount(manifest))
                  return yield* Effect.fail(invalid)
                yield* disk.capacity(manifest.chunkBytes)
                const reply = yield* readPiece(
                  entry,
                  index,
                  current.operationId,
                )
                const bytes = Base64.decode(reply.dataBase64)
                if (bytes._tag === "Failure")
                  return yield* Effect.fail(mismatch)
                return { data: bytes.success, proof: reply.proof }
              }),
          },
        )
        if (moves) {
          const publishReady = save({ ...catalog, moves })
          yield* advanceVersion === undefined
            ? publishReady
            : publishReady.pipe(
                Effect.timeoutOrElse({
                  duration: "60 seconds",
                  orElse: () => Effect.fail(waitForVolume),
                }),
              )
        }
        return result(move, progress.bytes)
      }
      const disk = yield* volumeDisk(actor, folderId)
      yield* verifyReplica(files.revisions, disk.store)
      yield* recheck
      yield* checkVolumeReaders(actor)
      const lead = yield* volumeMoveLead(actor)
      const fence = yield* askVolumeProvider(actor, current.source, {
        version: VOLUME_FOLDER_PROVIDER_PROTOCOL_VERSION,
        kind: "switch",
        folderId,
        generation: catalog.generation,
        operationId: current.operationId,
      }).pipe(
        Effect.catch((error) =>
          error.code === "stale_revision"
            ? Effect.succeed(undefined)
            : Effect.fail(error),
        ),
      )
      if (
        fence &&
        (fence.kind !== "switching" ||
          fence.generation !== catalog.generation ||
          fence.operationId !== current.operationId)
      )
        return yield* Effect.fail(mismatch)
      yield* recheck
      return result(
        yield* confirmVolumeSwitch(
          actor,
          catalog,
          current,
          fence?.authorityVersion,
          lead,
        ),
      )
    }
    yield* requireWriter(catalog, here, body.generation)
    const disk = yield* volumeDisk(actor, folderId)
    const revisions = revisionTransactions<
      VolumeCatalog,
      string,
      SpaceResourceFailure,
      Effect.Services<ReturnType<typeof save>>
    >({
      head: catalog,
      computerId: here,
      chunks: disk.store,
      entries: files,
      authorize: () => recheck,
      reserve: disk.capacity,
      save: (next) =>
        save(next).pipe(
          Effect.mapError((error) =>
            Schema.is(SpaceResourceFailureSchema)(error)
              ? error
              : waitForVolume,
          ),
        ),
    })
    if (
      body.action === "pending" ||
      body.action === "review" ||
      body.action === "discard"
    )
      return yield* settleVolume(
        {
          actor,
          catalog,
          here,
          version,
          files,
          save,
          recheck,
          cancel: revisions.cancel,
        },
        body,
      )
    if (body.action === "delete") {
      yield* checkVolumeId(folderId, body.operationId)
      yield* revisions.remove(
        body.path,
        body.expected,
        body.operationId,
        body.generation,
      )
      return { kind: "removed", operationId: body.operationId }
    }
    if (body.action === "begin") {
      yield* checkVolumeId(folderId, body.commitId)
      const { entry, created } = yield* revisions.start(body, body.manifest)
      if (!created) return status(entry)
      const count = chunkCount(body.manifest)
      const length = Math.min(count, 2048)
      return status(
        entry,
        Array.from({ length }, (_, i) => i),
        count > length ? length : undefined,
      )
    }
    if (body.action === "cancel")
      return status(yield* revisions.cancel(body.commitId, body.generation))
    if (body.action === "put") {
      const data = Base64.decode(body.dataBase64)
      if (data._tag === "Failure") return yield* Effect.fail(invalid)
      const digest = yield* revisions.put(
        body.commitId,
        body.index,
        data.success,
        body.proof,
        body.generation,
      )
      return { kind: "verified", index: body.index, digest }
    }
    const { entry, progress } = yield* revisions.transition(body.commitId, {
      ...body,
      action: body.action,
      batch: true,
    })
    return status(entry, progress.missing, progress.nextIndex)
  }).pipe(
    withVolumeDecision(folderId, body, advanceVersion !== undefined),
    Effect.tap((reply) =>
      "move" in reply
        ? announceMove(actor, body.action, reply.move)
        : Effect.void,
    ),
    Effect.flatMap(
      Schema.decodeUnknownEffect(VolumeResultSchema, {
        onExcessProperty: "error",
      }),
    ),
    Effect.catch((error) =>
      Effect.succeed(
        error instanceof VolumeError
          ? error.code === "conflict" && "commitId" in body
            ? { ...asVolumeFailure(error), candidateStageId: body.commitId }
            : asVolumeFailure(error)
          : Schema.is(SpaceResourceFailureSchema)(error)
            ? error
            : waitForVolume,
      ),
    ),
  )
