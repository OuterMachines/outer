import { chunkCount, transferChunks } from "@outermachines/volume"
import { acceptCustody } from "#outer/folders/volume-custody"
import { publishedRevision } from "#outer/folders/volume-index"
import { checkJobInputBases } from "#outer/folders/job-paths"
import {
  consumePrivateJobOutput,
  type PrivateJobOutputAdmission,
} from "#outer/spaces/resource-access"
import type {
  FolderTransferRequest,
  JobReceiptLookup,
  SpaceResourceFailure,
  StagedFolderFile,
} from "@outer/gate/contracts/space-resources"
import type {
  JobFolderPeerRequest,
  JobFolderPeerReply,
} from "@outer/gate/contracts/space-resources/folder-peer"
import { VOLUME_CHUNK_BYTES } from "@outer/gate/contracts/volume"
import {
  nodeStreamingHashLayer,
  StreamingHash,
} from "@outer/services/streaming-hash"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Stream } from "effect"
import * as Base64 from "effect/encoding/Base64"
import * as Hex from "effect/encoding/Hex"
import {
  jobFailure,
  jobLookup,
  originalJob,
  verifyWorkerStage,
} from "#outer/execution-host/declared-job-store"
import { authorizedFolderReader } from "#outer/folders/committed-files"
import {
  jobFileGrant,
  jobOutput,
  fileFailure,
  fileIdentityFailure,
  fileMismatch,
  fileReview,
  fileWait,
  fileComputer,
  sameFileValue,
  type JobOutput,
  type JobFileCall,
} from "#outer/folders/job-file-identity"
import {
  stageRecord,
  storeStage,
  stageWrites,
  recordStageDecision,
} from "#outer/folders/job-folder-ledger"
import { askJobFolder } from "#outer/folders/job-folder-wire"
import {
  volumeDisk,
  readFolderSource,
  volumeSources,
  resolveVolumeFile,
  volumeHash,
  volumeSnapshot,
  staleVolume,
} from "#outer/folders/volume-storage"

type TransferAction = Extract<
  JobFolderPeerRequest["action"],
  { transfer: FolderTransferRequest }
>
type PieceReply = Extract<JobFolderPeerReply, { kind: "manifest" | "piece" }>
function inputOf(input: JobFileCall, key: string, executor: string) {
  return Effect.gen(function* () {
    const { request } = input
    const pin = Object.hasOwn(request.job.inputs, key)
      ? request.job.inputs[key]
      : undefined
    if (!pin || request.executor.computerId !== executor)
      return yield* Effect.fail(fileMismatch())
    const grant = yield* jobFileGrant(input, pin.file.folder, executor)
    yield* grant.authorize("read")
    const writer = yield* grant.custodian
    let sources: readonly string[] = [writer]
    if (pin.file.revision.mode === "volume") {
      const { catalog } = yield* volumeSnapshot(input.actor, pin.file.folder.id)
      const revision = pin.file.revision.revision
      const entry = catalog
        ? yield* publishedRevision(input.actor, catalog, revision)
        : undefined
      if (
        !catalog ||
        catalog.writer !== writer ||
        !entry ||
        canonicalJson(resolveVolumeFile(catalog, entry)) !== canonicalJson(pin)
      )
        return yield* Effect.fail(staleVolume)
      const candidates = volumeSources(catalog)
      sources = candidates.some((id) => id === executor)
        ? [executor, ...candidates.filter((id) => id !== executor)]
        : candidates
    }
    const transferFrom = (source: string) =>
      Effect.gen(function* () {
        if (!sources.includes(source)) return yield* Effect.fail(fileMismatch())
        const transferId = yield* volumeHash(
          canonicalJson([
            "outer.job-input.v1",
            grant.scope,
            source,
            executor,
            key,
            pin,
          ]),
        )
        const transfer: FolderTransferRequest = {
          schemaVersion: "outer.folder-transfer.v1",
          scope: grant.scope,
          source,
          destination: executor,
          object: pin,
          range: { offset: 0, length: pin.bytes },
          traffic: "bulk",
          transferId,
        }
        return transfer
      })
    return { grant, sources, transferFrom, pin }
  }).pipe(Effect.mapError(fileFailure))
}

export function readJobInput(
  input: JobFileCall,
  key: string,
  peer: string,
  action: Extract<TransferAction, { kind: "input" }>,
) {
  return Effect.gen(function* () {
    const { grant, transferFrom, pin } = yield* inputOf(input, key, peer)
    const here = yield* fileComputer
    const transfer = yield* transferFrom(here)
    if (!sameFileValue(transfer, action.transfer))
      return yield* Effect.fail(fileMismatch())
    const reader = yield* authorizedFolderReader({
      ...grant,
      authorize: () => grant.authorize("read"),
    })
    if (action.index === null && pin.file.revision.mode === "versioned")
      yield* checkJobInputBases(input.actor, input.request)
    const data = yield* reader.ranges(pin, action.index ?? undefined)
    const current = yield* inputOf(input, key, peer)
    if (!sameFileValue(transfer, yield* current.transferFrom(here)))
      return yield* Effect.fail(staleVolume)
    if (data.manifest !== undefined)
      return { kind: "manifest", manifest: data.manifest } satisfies PieceReply
    if (data.index === undefined || data.dataBase64 === undefined)
      return yield* Effect.fail(fileMismatch())
    return {
      kind: "piece",
      index: data.index,
      dataBase64: data.dataBase64,
      ...(data.proof ? { proof: data.proof } : {}),
    } satisfies PieceReply
  }).pipe(Effect.mapError(fileFailure))
}

function verifyWorkerSource(
  input: JobFileCall,
  key: string,
  lookup: JobReceiptLookup,
  source: StagedFolderFile,
  peer: string,
) {
  return Effect.gen(function* () {
    const { request, actor } = input
    if ((yield* fileComputer) !== request.executor.computerId)
      return yield* Effect.fail(
        fileIdentityFailure(
          "Only the original worker can attest to the staged output.",
        ),
      )
    const output = yield* jobOutput(input, key, peer, {
      lookup,
      action: "transfer",
      custodian: { folderId: source.target.folder.id, outputKey: key },
    })
    yield* output.authorize("stage")
    const entry = yield* output.identify(source)
    if ((yield* output.custodian) !== peer)
      return yield* Effect.fail(
        fileIdentityFailure(
          "Only the current Folder custodian can retrieve this output.",
        ),
      )
    yield* verifyWorkerStage({ actor, request, lookup, source })
    const record = yield* originalJob("worker", lookup)
    if (
      !sameFileValue(input.evidence, {
        ...record.access,
        receipt: record.physical,
      })
    )
      return yield* Effect.fail(
        fileIdentityFailure(
          "The worker did not record this execution authority.",
        ),
      )
    const row = yield* stageRecord(output, "worker", source)
    if (!row)
      return yield* Effect.fail(
        fileIdentityFailure(
          "The original worker could not find the staged output.",
        ),
      )
    return { entry, row, output }
  })
}
export function readJobPiece(
  input: JobFileCall,
  key: string,
  peer: string,
  action: Extract<TransferAction, { kind: "piece" }>,
) {
  return Effect.gen(function* () {
    const { lookup, transfer, index } = action
    const source = transfer.object
    if (!("stageId" in source)) return yield* Effect.fail(fileMismatch())
    const { output, entry, row } = yield* verifyWorkerSource(
      input,
      key,
      lookup,
      source,
      peer,
    )
    if (row.state === "released") return yield* Effect.fail(fileWait())
    if (
      row.state !== "staged" ||
      !sameFileValue(transfer, output.transfer(source, peer))
    )
      return yield* Effect.fail(
        fileIdentityFailure(
          "The original worker no longer retains the requested private stage.",
        ),
      )
    const disk = yield* volumeDisk(
      output.actor,
      output.folder.id,
      "job-stages-v1",
    )
    const manifest = yield* disk.manifest(entry)
    const result: PieceReply =
      index === null
        ? { kind: "manifest", manifest }
        : yield* disk.reply(entry, manifest, index)
    yield* output.authorize("stage")
    return result
  }).pipe(Effect.mapError(fileFailure))
}

function receiveChunks(
  input: JobFileCall,
  key: string,
  transfer: FolderTransferRequest,
  reauthorize: ReturnType<JobOutput["authorize"]>,
  lookup?: JobReceiptLookup,
) {
  return Effect.gen(function* () {
    const { object, source, transferId } = transfer
    const stage = "stageId" in object
    const folder = stage ? object.target.folder : object.file.folder
    const disk = yield* volumeDisk(
      input.actor,
      folder.id,
      stage ? "job-stages-v1" : "job-inputs-v1",
    )
    const request = (index: number | null) => {
      const action: TransferAction = lookup
        ? { kind: "piece", lookup, transfer, index }
        : { kind: "input", transfer, index }
      return transfer.destination === source
        ? action.kind === "piece"
          ? readJobPiece(input, key, source, action)
          : readJobInput(input, key, source, action)
        : askJobFolder(input, key, source, action)
    }
    const start = yield* request(null)
    if (start.kind !== "manifest" || start.manifest.bytes !== object.bytes)
      return yield* Effect.fail(fileMismatch())
    const { manifest } = start
    const manifestDigest = yield* volumeHash(canonicalJson(manifest))
    if (
      object.integrity.kind === "verified_ranges" &&
      (object.integrity.chunkBytes !== manifest.chunkBytes ||
        object.integrity.manifestDigest !== manifestDigest)
    )
      return yield* Effect.fail(fileMismatch())
    const entry = {
      commitId: stage
        ? object.stageId
        : object.file.revision.mode === "volume"
          ? yield* volumeHash(
              canonicalJson([
                "outer.volume-input-cache.v1",
                transfer.scope,
                transfer.destination,
                key,
                object,
              ]),
            )
          : transferId,
      manifestDigest,
      bytes: object.bytes,
    }
    if (!stage || transfer.destination !== source)
      yield* disk.putManifest(entry, manifest)
    yield* transferChunks(disk.store, entry, manifest, {
      concurrency: source === transfer.destination ? 1 : 4,
      verify: Effect.asVoid(reauthorize),
      checkCapacity: disk.capacity,
      fetch: (index) =>
        Effect.gen(function* () {
          const reply = yield* request(index)
          if (reply.kind !== "piece" || reply.index !== index)
            return yield* Effect.fail(fileMismatch())
          const bytes = Base64.decode(reply.dataBase64)
          if (bytes._tag === "Failure")
            return yield* Effect.fail(fileMismatch())
          return { data: bytes.success, proof: reply.proof }
        }),
    })
    const check =
      object.integrity.kind === "file"
        ? yield* (yield* StreamingHash).makeSha256
        : null
    if (check)
      for (let i = 0; i < chunkCount(manifest); i++) {
        const piece = yield* disk.piece(entry, manifest, i)
        yield* check.update(piece)
      }
    if (
      check &&
      object.integrity.kind === "file" &&
      "sha256:" + Hex.encode(yield* check.finalize) !== object.integrity.digest
    )
      return yield* Effect.fail(fileMismatch())
    return { entry, manifest, disk }
  }).pipe(Effect.provide(nodeStreamingHashLayer), Effect.mapError(fileFailure))
}

export function jobInputChunks(input: JobFileCall, key: string) {
  return Stream.unwrap(
    Effect.gen(function* () {
      const here = yield* fileComputer
      const { sources, grant, transferFrom } = yield* inputOf(input, key, here)
      const { disk, manifest, entry } = yield* readFolderSource(
        input.actor,
        sources,
        (source) =>
          Effect.gen(function* () {
            const transfer = yield* transferFrom(source)
            return yield* receiveChunks(
              input,
              key,
              transfer,
              grant.authorize("read"),
            )
          }).pipe(Effect.mapError(fileFailure)),
      )
      yield* Effect.addFinalizer(() =>
        disk.discard(entry).pipe(
          Effect.catch((failure) =>
            Effect.logWarning("A temporary job input could not be removed.", {
              code: failure.code,
            }),
          ),
        ),
      )
      yield* grant.authorize("read")
      if (!chunkCount(manifest)) return Stream.empty
      return Stream.range(0, chunkCount(manifest) - 1, 1).pipe(
        Stream.mapEffect((i) =>
          Effect.gen(function* () {
            const bytes = yield* disk.piece(entry, manifest, i)
            yield* grant.authorize("read")
            return bytes
          }).pipe(Effect.mapError(fileFailure)),
        ),
      )
    }),
  )
}

export function stageJobOutput(
  input: JobFileCall,
  key: string,
  chunks: Stream.Stream<Uint8Array, SpaceResourceFailure>,
  permit?: PrivateJobOutputAdmission,
) {
  return Effect.gen(function* () {
    const here = yield* fileComputer
    if (here !== input.request.executor.computerId)
      return yield* Effect.fail(fileMismatch())
    const output = yield* jobOutput(input, key, here)
    const localReceipt = Effect.gen(function* () {
      const record = yield* originalJob("worker", jobLookup(input.request))
      const status = record.receipt?.outcome
      if (
        record.canceled ||
        status?.state !== "running" ||
        !status.independent ||
        !sameFileValue(record.request, input.request) ||
        !sameFileValue(input.evidence, {
          ...record.access,
          receipt: record.physical,
        })
      )
        return yield* Effect.fail(fileReview())
      return yield* Effect.void
    })
    const check = permit
      ? localReceipt
      : output.authorize("stage").pipe(Effect.asVoid)
    if (permit) {
      const { actor, binding, alias, admission } = output
      const authorized = yield* consumePrivateJobOutput(permit, {
        actor,
        binding,
        alias,
        admission,
        outputKey: key,
      })
      if (!sameFileValue(authorized, output.folder))
        return yield* Effect.fail(fileMismatch())
    }
    return yield* stageWrites.withPermit(
      "worker:" + output.commitId,
      Effect.gen(function* () {
        yield* check
        const prior = yield* stageRecord(output, "worker")
        if (prior && prior.state !== "staged")
          return yield* Effect.fail(fileReview())
        const disk = yield* volumeDisk(
          output.actor,
          output.folder.id,
          "job-stages-v1",
        )
        const { manifestDigest, bytes } = yield* disk.capture(
          output.commitId,
          chunks,
          input.request.job.policy.resources.storageBytes,
        )
        const source: StagedFolderFile = {
          scope: output.scope,
          target: output.target,
          computerId: here,
          stageId: output.commitId,
          bytes,
          integrity: {
            kind: "verified_ranges",
            manifestDigest,
            chunkBytes: VOLUME_CHUNK_BYTES,
          },
        }
        yield* check
        const row = yield* storeStage(output, "worker", source, here)
        return row.source
      }),
    )
  }).pipe(Effect.mapError(fileFailure))
}

export function receiveJobStage(
  input: JobFileCall,
  output: JobOutput,
  source: StagedFolderFile,
  lookup: JobReceiptLookup,
) {
  return Effect.gen(function* () {
    const here = yield* output.assertLocal
    yield* output.authorize("stage")
    const entry = yield* output.identify(source)
    const prior = yield* stageRecord(output, "custodian", source)
    if (prior) {
      if (prior.state === "abandoned")
        return yield* Effect.fail(
          jobFailure("canceled", "The staged output was abandoned."),
        )
      if (prior.accepted.computerId !== here || prior.state === "conflict")
        return yield* Effect.fail(fileReview())
      if (prior.state === "accepted") {
        const disk = yield* volumeDisk(
          output.actor,
          output.folder.id,
          "job-stages-v1",
        )
        yield* disk.confirm(entry).pipe(Effect.mapError(fileReview))
      }
      return prior
    }
    const transfer = output.transfer(source, here)
    const received = yield* receiveChunks(
      input,
      output.key,
      transfer,
      output.authorize("stage"),
      lookup,
    )
    yield* received.disk.confirm(entry)
    return yield* acceptCustody(output, source, here)
  }).pipe(Effect.mapError(fileFailure))
}

export function releaseWorkerStage(
  input: JobFileCall,
  key: string,
  peer: string,
  lookup: JobReceiptLookup,
  source: StagedFolderFile,
  discard: boolean,
) {
  return Effect.gen(function* () {
    const { actor, request } = input
    if ((yield* fileComputer) !== request.executor.computerId)
      return yield* Effect.fail(fileMismatch())
    const output = yield* jobOutput(input, key, peer, {
      lookup,
      action: "transfer",
      custodian: { folderId: source.target.folder.id, outputKey: key },
    })
    return yield* stageWrites.withPermit(
      "worker:" + output.commitId,
      Effect.gen(function* () {
        const entry = yield* output.identify(source)
        yield* output.authorize("stage")
        if (peer !== (yield* output.custodian))
          return yield* Effect.fail(fileMismatch())
        const row = yield* stageRecord(output, "worker", source)
        if (!row) return yield* Effect.fail(fileMismatch())
        const goal = discard ? "abandoned" : "released"
        if (row.state === "staged") {
          if (discard) {
            const record = yield* originalJob("worker", lookup)
            const state = record.receipt?.outcome.state
            if (state !== "canceled" && state !== "failed")
              return yield* Effect.fail(fileReview())
          } else yield* verifyWorkerSource(input, key, lookup, source, peer)
          yield* recordStageDecision(row, { state: goal })
        } else if (row.state !== goal) return yield* Effect.fail(fileReview())
        if (discard || peer !== request.executor.computerId) {
          const disk = yield* volumeDisk(
            actor,
            output.folder.id,
            "job-stages-v1",
          )
          yield* disk.discard(entry)
        }
        return yield* Effect.void
      }),
    )
  }).pipe(Effect.mapError(fileFailure))
}
export function finishWorkerStage(
  input: JobFileCall,
  output: JobOutput,
  source: StagedFolderFile,
  lookup: JobReceiptLookup,
  discard: boolean,
) {
  return Effect.gen(function* () {
    const here = yield* output.assertLocal
    if (output.worker === here)
      return yield* releaseWorkerStage(
        input,
        output.key,
        here,
        lookup,
        source,
        discard,
      )
    const result = yield* askJobFolder(input, output.key, output.worker, {
      kind: discard ? "discard" : "release",
      lookup,
      source,
    })
    if (result.kind !== "released") return yield* Effect.fail(fileMismatch())
    return yield* Effect.void
  })
}
