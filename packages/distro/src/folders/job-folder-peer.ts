import type { FolderCommitStatusSchema } from "@outer/gate/contracts/space-resources"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  JobFolderPeerRequestSchema,
  type JobFolderPeerRequest,
  type JobFolderPeerReply,
} from "@outer/gate/contracts/space-resources/folder-peer"
import { Effect, Equal, Option, Schema } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { LeadMembers } from "#outer/lead/lead-members"
import {
  mergeJobChange,
  sealJobChange,
} from "#outer/folders/job-folder-changes"
import {
  type JobFileCall,
  jobOutput,
  fileMismatch,
  fileFailure,
  fileReview,
  fileWait,
} from "#outer/folders/job-file-identity"
import {
  recordStageDecision,
  stageRecord,
  stageStatus,
  stageWrites,
  storeStage,
} from "#outer/folders/job-folder-ledger"
import {
  finishWorkerStage,
  readJobInput,
  readJobPiece,
  receiveJobStage,
  releaseWorkerStage,
} from "#outer/folders/job-folder-transfer"
import {
  publishJobFile,
  volumeJobStatus,
} from "#outer/folders/job-volume-publication"
import { reconcileJobChange } from "#outer/folders/job-version-history"
import { volumeDisk } from "#outer/folders/volume-storage"

export function jobFolderControl(
  input: JobFileCall,
  key: string,
  fromComputer: string,
  action: Exclude<JobFolderPeerRequest["action"], { kind: "input" | "piece" }>,
) {
  return Effect.gen(function* () {
    const { lookup } = action
    if (action.kind === "release" || action.kind === "discard") {
      yield* releaseWorkerStage(
        input,
        key,
        fromComputer,
        lookup,
        action.source,
        action.kind === "discard",
      )
      return { kind: "released" } as const
    }
    const output = yield* jobOutput(input, key, fromComputer, {
      lookup,
      action:
        action.kind === "commit" || action.kind === "merge"
          ? "commit"
          : "transfer",
    })
    return yield* stageWrites.withPermit(
      "custodian:" + output.commitId,
      Effect.gen(function* () {
        const here = yield* output.assertLocal
        yield* output.authorize("stage")
        if (action.kind === "merge") {
          const versionId = yield* mergeJobChange(output)
          return { kind: "merged", versionId } as const
        }
        const { source } = action
        const entry = yield* output.identify(source)
        const saved = yield* stageRecord(output, "custodian", source)
        if (saved && saved.accepted.computerId !== here)
          return yield* Effect.fail(fileReview())
        const prior =
          output.mode === "versioned"
            ? yield* reconcileJobChange(output, source, saved)
            : saved
        const report = (status: typeof FolderCommitStatusSchema.Type) =>
          Effect.gen(function* () {
            if (status.kind === "task_change" || status.kind === "published") {
              yield* Effect.gen(function* () {
                const disk = yield* volumeDisk(
                  output.actor,
                  output.folder.id,
                  "job-stages-v1",
                )
                if (!(yield* Effect.isSuccess(disk.manifest(entry))))
                  return yield* Effect.void
                yield* finishWorkerStage(input, output, source, lookup, false)
                yield* disk.discard(entry)
                return yield* Effect.void
              }).pipe(Effect.timeoutOption("2 seconds"), Effect.ignore)
            }
            return { kind: "status", status } as const
          })
        if (
          output.mode === "volume" &&
          (!prior || prior.state === "accepted")
        ) {
          const published = yield* volumeJobStatus(output, source, prior)
          if (published) {
            if (action.kind === "abandon" || action.kind === "receive")
              return yield* Effect.fail(fileReview())
            return yield* report(published)
          }
        }
        if (action.kind === "status")
          return yield* report(yield* stageStatus(prior))
        if (action.kind === "abandon") {
          if (
            prior &&
            prior.state !== "accepted" &&
            prior.state !== "abandoned"
          )
            return yield* Effect.fail(fileReview())
          yield* finishWorkerStage(input, output, source, lookup, true)
          if (!prior) yield* storeStage(output, "custodian", source, here, true)
          else if (prior.state === "accepted")
            yield* recordStageDecision(prior, { state: "abandoned" })
          const disk = yield* volumeDisk(
            output.actor,
            output.folder.id,
            "job-stages-v1",
          )
          yield* disk.discard(entry)
          return { kind: "released" } as const
        }
        if (prior?.state === "abandoned")
          return yield* Effect.fail(
            jobFailure("canceled", "This output was abandoned."),
          )
        if (action.kind === "receive") {
          const row = yield* receiveJobStage(input, output, source, lookup)
          return {
            kind: "handoff",
            handoff: {
              schemaVersion: "outer.folder-handoff.v1",
              transferId: output.transferId,
              source,
              accepted: row.accepted,
            },
          } as const
        }
        if (action.kind !== "commit") return yield* Effect.fail(fileMismatch())
        if (prior && prior.state !== "accepted")
          return yield* report(yield* stageStatus(prior))
        if (!prior && output.worker !== here)
          return yield* Effect.fail(fileReview())
        const row =
          prior ?? (yield* receiveJobStage(input, output, source, lookup))
        const status = yield* output.mode === "versioned"
          ? sealJobChange(output, row)
          : publishJobFile(output, row)
        return yield* report(status)
      }),
    )
  }).pipe(Effect.mapError(fileFailure))
}

export function answerJobFolder(
  personId: string,
  peer: string,
  raw: JobFolderPeerRequest,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const members = yield* LeadMembers
    const membership = members.keyOf({ owner: actor, computer: peer })
    const before = yield* membership
    if (Option.isNone(before)) return yield* Effect.fail(fileMismatch())
    const { key, request, evidence, action } =
      yield* Schema.decodeUnknownEffect(JobFolderPeerRequestSchema, {
        onExcessProperty: "error",
      })(raw).pipe(Effect.mapError(fileMismatch))
    const input = { actor, request, evidence }
    const reply: JobFolderPeerReply = yield* action.kind === "input"
      ? readJobInput(input, key, peer, action)
      : action.kind === "piece"
        ? readJobPiece(input, key, peer, action)
        : jobFolderControl(input, key, peer, action)
    if (!Equal.equals(before, yield* membership))
      return yield* Effect.fail(fileWait())
    return reply
  }).pipe(
    Effect.catch((error) =>
      Effect.succeed({ kind: "refused", error: fileFailure(error) } as const),
    ),
  )
}
