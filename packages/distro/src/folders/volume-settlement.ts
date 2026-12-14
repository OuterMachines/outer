import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  jobOutputCommitIdV1,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import type {
  VolumeCatalog,
  VolumeEntry,
  VolumeInput,
  VolumeResult,
} from "@outer/gate/contracts/volume"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  chunkCount,
  requireWriter,
  type VolumeError,
} from "@outermachines/volume"
import { and, count, eq, max } from "drizzle-orm"
import { Effect } from "effect"
import { readStoredTask } from "#outer/execution-core/task-rows"
import { findJob } from "#outer/execution-host/declared-job-store"
import { outerTaskJobFolderCommits as commits } from "#outer/folders/copy-on-edit/schema"
import {
  recordedStage,
  recordStageDecision,
  type StageRecord,
} from "#outer/folders/job-folder-ledger"
import { pendingCustody } from "#outer/folders/volume-custody"
import type { volumeIndex } from "#outer/folders/volume-index"
import {
  inaccessible,
  invalid,
  mismatch,
  staleVolume,
  volumeDisk,
  waitForVolume,
  type volumeSnapshot,
} from "#outer/folders/volume-storage"
import { volumeMoveLead } from "#outer/folders/volume-switch"
import { resourceView } from "#outer/spaces/resource-authority"

type Pending = Extract<VolumeResult, { kind: "pending" }>["entries"][number]
type Action = Extract<VolumeInput, { action: "pending" | "review" | "discard" }>
type Writer = {
  readonly actor: ContextIdentityRef
  readonly catalog: VolumeCatalog
  readonly here: string
  readonly version: string | null
  readonly files: Effect.Success<ReturnType<typeof volumeIndex>>
}
const busy = (reason: Extract<Pending, { kind: "busy" }>["reason"]) =>
  ({ kind: "busy", reason }) as const

function candidateOf({ actor, catalog, here }: Writer, row: StageRecord) {
  return Effect.gen(function* () {
    const { commitId, source, state, alias, path, taskId, requestDigest } = row
    const { scope, integrity, target, bytes } = source
    if (
      scope.kind !== "task" ||
      !ownerPrincipalRefsEqual(scope.principal, actor) ||
      canonicalJson(target.folder) !== canonicalJson(catalog.resource) ||
      canonicalJson(scope.binding.resource) !== canonicalJson(catalog.resource)
    )
      return yield* Effect.fail(inaccessible)
    const { operationRef } = scope.attempt
    const job = jobOutputCommitIdV1(requestDigest, row.key) === commitId
    if (
      source.stageId !== commitId ||
      row.accepted.computerId !== here ||
      target.path !== path ||
      integrity.kind !== "verified_ranges" ||
      operationRef.taskId !== taskId ||
      scope.operationId !== operationRef.operationId ||
      (state !== "accepted" && state !== "conflict") ||
      (!job &&
        (row.key !== "ordinary-file" ||
          leadDigest(
            canonicalJson(["outer.task-stage-commit.v1", requestDigest]),
          ) !== commitId))
    )
      return yield* Effect.fail(mismatch)
    const { spaceId } = scope.binding
    const task = yield* readStoredTask(
      yield* SqliteGatewayDatabase,
      taskId,
    ).pipe(Effect.mapError(() => waitForVolume))
    if (
      !task ||
      task.identity.personId !== actor.contextIdentityId ||
      task.identity.spaceId !== spaceId ||
      task.rootRef.taskId !== operationRef.rootId
    )
      return busy("authority")
    if (task.settlement?.lifecycle !== "terminal") return busy("task")
    if (
      job &&
      (source.computerId === here ||
        scope.attempt.taskSeat.holderComputer.computerId === here)
    ) {
      const record = yield* findJob({
        side: source.computerId === here ? "worker" : "holder",
        principal: actor,
        spaceId,
        taskId,
        identity: { operationId: scope.operationId },
      })
      const receipt = record?.receipt
      if (
        receipt?.requestDigest !== requestDigest ||
        receipt.executor.computerId !== source.computerId
      )
        return busy("authority")
      const result = receipt.outcome
      if (result.state === "completed") {
        const output = result.outputs[row.key]
        if (!output || canonicalJson(output) !== canonicalJson(source))
          return busy("authority")
      } else if (result.state !== "canceled" && result.state !== "failed")
        return busy("job")
    }
    const digest = leadDigest(
      canonicalJson(["outer.volume.discard.v1", requestDigest, source]),
    )
    const grant = yield* resourceView(actor, spaceId).pipe(Effect.result)
    if (grant._tag === "Failure" && grant.failure.code === "unavailable")
      return busy("authority")
    const binding =
      grant._tag === "Success"
        ? grant.success.bindings.find((item) => item.alias === alias)
        : undefined
    if (
      !binding ||
      canonicalJson(binding.stamp) !== canonicalJson(scope.binding) ||
      !binding.actions.includes("read") ||
      !binding.actions.includes("stage")
    )
      return { kind: "restricted", commitId, digest } as const
    return {
      kind: "candidate",
      commitId,
      digest,
      source: job ? "job" : "file",
      state,
      path,
      alias,
      taskId,
      bytes,
      manifestDigest: integrity.manifestDigest,
    } as const
  })
}

function pendingPage(
  writer: Writer,
  body: Extract<Action, { action: "pending" }>,
) {
  return Effect.gen(function* () {
    const db = (yield* SqliteGatewayDatabase).db
    const { files, catalog, version } = writer
    const scope = pendingCustody(catalog.resource.id)
    const revision = yield* db
      .select({ count: count(), latest: max(commits.updatedAt) })
      .from(commits)
      .where(scope)
      .get()
      .pipe(Effect.mapError(() => waitForVolume))
    if (!revision) return yield* Effect.fail(waitForVolume)
    const cursor = (offset: number) =>
      offset +
      "-" +
      leadDigest(canonicalJson([catalog.resource, version, revision, offset]))
    const start =
      body.cursor === undefined ? 0 : Number(body.cursor.split("-")[0])
    if (
      body.cursor !== undefined &&
      (!Number.isSafeInteger(start) ||
        start <= 0 ||
        body.cursor !== cursor(start))
    )
      return yield* Effect.fail(staleVolume)
    const entries: Pending[] = []
    let seen = start
    if (start < revision.count) {
      const rows = yield* db
        .select()
        .from(commits)
        .where(scope)
        .orderBy(commits.commitId)
        .offset(start)
        .limit(body.limit)
        .all()
        .pipe(Effect.mapError(() => waitForVolume))
      for (const item of rows) {
        const row = yield* recordedStage(item)
        if (
          canonicalJson(row.source.target.folder) ===
          canonicalJson(catalog.resource)
        )
          entries.push(yield* candidateOf(writer, row))
      }
      seen += rows.length
      if (
        seen < revision.count ||
        (files.pending && rows.length === body.limit)
      )
        return { kind: "pending", entries, nextCursor: cursor(seen) }
    }
    if (files.pending) {
      const page = yield* files.revisions(
        seen - revision.count,
        body.limit - entries.length,
      )
      for (const entry of page.entries)
        if (entry.status !== "published" && entry.status !== "canceled")
          entries.push({ kind: "upload", entry })
      seen += page.entries.length
      if (seen < revision.count + page.total)
        return { kind: "pending", entries, nextCursor: cursor(seen) }
    }
    return { kind: "pending", entries }
  })
}

export function settleVolume<R>(
  writer: Writer & {
    readonly save: Effect.Success<ReturnType<typeof volumeSnapshot>>["save"]
    readonly recheck: Effect.Effect<void, SpaceResourceFailure>
    readonly cancel: (
      id: string,
      generation: number,
    ) => Effect.Effect<VolumeEntry, VolumeError | SpaceResourceFailure, R>
  },
  body: Action,
) {
  return Effect.gen(function* () {
    const { actor, catalog, here, files } = writer
    const folderId = catalog.resource.id
    yield* requireWriter(catalog, here, body.generation)
    yield* volumeMoveLead(actor)
    if (body.action === "pending") return yield* pendingPage(writer, body)
    const { commitId, digest } = body
    const discarded = { kind: "discarded", commitId, digest } as const
    const prior = yield* files.lookup(commitId)
    const item = yield* (yield* SqliteGatewayDatabase).db
      .select()
      .from(commits)
      .where(and(pendingCustody(folderId), eq(commits.commitId, commitId)))
      .get()
      .pipe(Effect.mapError(() => waitForVolume))
    const row = item ? yield* recordedStage(item) : undefined
    const disk = yield* volumeDisk(
      actor,
      folderId,
      row ? "job-stages-v1" : "volume-v1",
    )
    if (!row) {
      if (!prior || prior.status === "published")
        return yield* Effect.fail(inaccessible)
      if (prior.manifestDigest !== digest) return yield* Effect.fail(mismatch)
      if (body.action === "discard") {
        if (prior.status !== "canceled" || prior.generation === body.generation)
          yield* writer.cancel(commitId, body.generation)
        return discarded
      }
      if (prior.status === "canceled") return yield* Effect.fail(inaccessible)
    }
    const stage = row ? yield* candidateOf(writer, row) : undefined
    if (stage?.kind === "busy") return yield* Effect.fail(inaccessible)
    if (stage && stage.digest !== digest) return yield* Effect.fail(mismatch)
    if (body.action === "discard") {
      if (!row || !stage || row.source.integrity.kind !== "verified_ranges")
        return yield* Effect.fail(inaccessible)
      const marker: VolumeEntry = {
        status: "canceled",
        generation: catalog.generation,
        commitId,
        path: "discarded",
        bytes: 0,
        expected: null,
        manifestDigest: digest,
      }
      if (prior && canonicalJson(marker) !== canonicalJson(prior))
        return yield* Effect.fail(mismatch)
      if (!prior) yield* writer.save(yield* files.record(marker))
      yield* disk.discard({
        commitId,
        manifestDigest: row.source.integrity.manifestDigest,
        bytes: row.source.bytes,
      })
      yield* recordStageDecision(row, { state: "abandoned" })
      return discarded
    }
    if (stage?.kind === "restricted" || (row && prior))
      return yield* Effect.fail(inaccessible)
    const entry = stage ?? prior
    if (!entry) return yield* Effect.fail(inaccessible)
    const manifest = yield* disk.manifest(entry)
    if (body.index !== undefined && body.index >= chunkCount(manifest))
      return yield* Effect.fail(invalid)
    const reply =
      body.index === undefined
        ? { kind: "manifest", manifest }
        : yield* disk.reply(entry, manifest, body.index)
    if (row && (yield* candidateOf(writer, row)).kind !== "candidate")
      return yield* Effect.fail(inaccessible)
    yield* writer.recheck
    return reply
  })
}
