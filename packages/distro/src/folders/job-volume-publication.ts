import type { StagedFolderFile } from "@outer/gate/contracts/space-resources"
import type { VolumeEntry } from "@outer/gate/contracts/volume"
import { Effect } from "effect"
import {
  transferChunks,
  publishRevision,
  VolumeError,
} from "@outermachines/volume"
import { asVolumeFailure } from "#outer/folders/volume-errors"
import { volumeIndex } from "#outer/folders/volume-index"
import {
  fileFailure,
  fileConflict,
  fileMismatch,
  fileReview,
  sameFileValue,
  type CustodyOutput,
} from "#outer/folders/job-file-identity"
import {
  recordStageDecision,
  stageStatus,
  type StageRecord,
} from "#outer/folders/job-folder-ledger"
import { validVolumePath } from "#outer/folders/volume"
import {
  resolveVolumeFile,
  volumeDisk,
  volumeSnapshot,
  staleVolume,
} from "#outer/folders/volume-storage"

function priorVolumeRevision(output: CustodyOutput) {
  const expected = output.target.expected
  return expected.kind === "revision" && expected.value.mode === "volume"
    ? expected.value.revision
    : null
}
function samePublication(
  output: CustodyOutput,
  source: StagedFolderFile,
  entry: VolumeEntry,
) {
  return (
    entry.status === "published" &&
    entry.path === output.target.path &&
    !entry.source &&
    entry.expected === priorVolumeRevision(output) &&
    entry.bytes === source.bytes &&
    source.integrity.kind === "verified_ranges" &&
    entry.manifestDigest === source.integrity.manifestDigest
  )
}
export function volumeJobStatus(
  output: CustodyOutput,
  source: StagedFolderFile,
  prior: StageRecord | null,
) {
  return Effect.gen(function* () {
    const { actor, folder, commitId } = output
    const { here, catalog } = yield* volumeSnapshot(actor, folder.id)
    if (
      !catalog ||
      catalog.writer !== here ||
      !sameFileValue(catalog.resource, folder)
    )
      return yield* Effect.fail(staleVolume)
    const entry = yield* (yield* volumeIndex(actor, catalog)).lookup(commitId)
    if (!entry) return null
    if (
      !samePublication(output, source, entry) ||
      (prior && prior.state !== "accepted" && prior.state !== "published")
    )
      return yield* Effect.fail(fileReview())
    if (prior?.state === "accepted")
      yield* recordStageDecision(prior, { state: "published" })
    return {
      kind: "published",
      file: resolveVolumeFile(catalog, entry).file,
    } as const
  }).pipe(Effect.mapError(fileFailure))
}

export function publishJobFile(output: CustodyOutput, row: StageRecord) {
  return Effect.gen(function* () {
    const { actor, folder, target, commitId } = output
    const here = yield* output.assertLocal
    yield* output.authorize("publish")
    if (
      output.mode !== "volume" ||
      row.state !== "accepted" ||
      !validVolumePath(target.path)
    )
      return yield* Effect.fail(fileMismatch())
    const disk = yield* volumeDisk(actor, folder.id)
    const candidate = yield* output.identify(row.source)
    const expected = priorVolumeRevision(output)
    const snapshot = yield* volumeSnapshot(actor, folder.id)
    const { catalog } = snapshot
    if (
      !catalog ||
      catalog.writer !== here ||
      catalog.moves.some((m) => m.state === "switching") ||
      !sameFileValue(folder, catalog.resource)
    )
      return yield* Effect.fail(staleVolume)
    const accepted: VolumeEntry = {
      ...candidate,
      path: target.path,
      expected,
      status: "accepted",
      generation: catalog.generation,
    }
    const files = yield* volumeIndex(actor, catalog)
    const previous = yield* files.lookup(commitId)
    if (previous) {
      if (!samePublication(output, row.source, previous))
        return yield* Effect.fail(fileReview())
    } else {
      yield* publishRevision(accepted, {
        record: files.record,
        retain: () =>
          Effect.gen(function* () {
            yield* output.authorize("publish")
            yield* output.assertLocal
            yield* recordStageDecision(row, { state: "conflict" })
            return yield* Effect.void
          }),
        publish: (next, published) =>
          Effect.gen(function* () {
            const stages = yield* volumeDisk(actor, folder.id, "job-stages-v1")
            const manifest = yield* stages.manifest(candidate)
            yield* disk.putManifest(published, manifest)
            yield* transferChunks(disk.store, published, manifest, {
              verify: output.authorize("publish").pipe(Effect.asVoid),
              fetch: (index) =>
                Effect.andThen(
                  disk.capacity(manifest.chunkBytes),
                  stages.verified(candidate, manifest, index),
                ),
            })
            yield* disk.confirm(published)
            yield* output.authorize("publish")
            yield* output.assertLocal
            yield* snapshot.save(next)
            return yield* Effect.void
          }),
      }).pipe(
        Effect.mapError((error) =>
          error instanceof VolumeError
            ? error.code === "conflict"
              ? fileConflict()
              : asVolumeFailure(error)
            : error,
        ),
      )
    }
    yield* recordStageDecision(row, { state: "published" })
    return yield* stageStatus({ ...row, state: "published" })
  }).pipe(Effect.mapError(fileFailure))
}
