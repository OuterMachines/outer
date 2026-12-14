import {
  admitPrivateJobOutput,
  type PrivateJobOutputAdmission,
} from "#outer/spaces/resource-access"
import { volumeDisk } from "#outer/folders/volume-storage"
import {
  stageWrites,
  stageRecord,
  recordStageDecision,
} from "#outer/folders/job-folder-ledger"
import {
  jobOutputCommitIdV1,
  DeclaredJobRequestSchema,
  JobReceiptLookupSchema,
  StagedFolderFileSchema,
  type StagedFolderFile,
  type FolderCallScope,
  type SpaceResourceFailure,
  type FolderTransferRequest,
} from "@outer/gate/contracts/space-resources"
import type { JobFolderPeerRequest } from "@outer/gate/contracts/space-resources/folder-peer"
import { JobWorkerEvidenceSchema } from "@outer/gate/contracts/space-resources/job-peer"
import type {
  ResourceFolderProvider,
  ResourceFileTransfer,
} from "@outer/services/space-resources"
import { Effect, Schema, Stream } from "effect"
import {
  jobFailure,
  jobLookup,
  originalJob,
} from "#outer/execution-host/declared-job-store"
import {
  fileComputer,
  fileIdentityFailure,
  fileMismatch,
  fileFailure,
  fileReview,
  jobOutput,
  sameFileValue,
  type JobFilesInput,
  type JobFileCall,
} from "#outer/folders/job-file-identity"
import { jobFolderControl } from "#outer/folders/job-folder-peer"
import {
  jobInputChunks,
  stageJobOutput,
} from "#outer/folders/job-folder-transfer"
import { askJobFolder } from "#outer/folders/job-folder-wire"

type JobFilesServices =
  | Effect.Services<ReturnType<typeof jobFolderControl>>
  | Effect.Services<ReturnType<typeof askJobFolder>>
  | Effect.Services<ReturnType<typeof stageJobOutput>>
  | Stream.Services<ReturnType<typeof jobInputChunks>>
type Control = Exclude<
  JobFolderPeerRequest["action"],
  { kind: "input" | "piece" }
>
const exact = { onExcessProperty: "error" } as const
const forbidden = () =>
  Effect.fail(
    jobFailure(
      "denied",
      "Output custody does not grant a read of this Folder.",
    ),
  )

export function taskJobFiles(input: JobFilesInput) {
  return Effect.gen(function* () {
    const context = yield* Effect.context<JobFilesServices>()
    const { actor, receipt, aliases, taskActions, placeActions } = input
    const request = yield* Schema.decodeUnknownEffect(
      DeclaredJobRequestSchema,
      exact,
    )(input.request).pipe(
      Effect.mapError(() =>
        fileIdentityFailure(
          "Check the original job request before resuming this output.",
        ),
      ),
    )
    const lookup = yield* Schema.decodeUnknownEffect(
      JobReceiptLookupSchema,
      exact,
    )(input.lookup ?? jobLookup(request)).pipe(
      Effect.mapError(() =>
        fileIdentityFailure(
          "The recovery proof does not match a supported holder identity.",
        ),
      ),
    )
    const evidence = yield* Schema.decodeUnknownEffect(
      JobWorkerEvidenceSchema,
      exact,
    )({ aliases, taskActions, placeActions, receipt }).pipe(
      Effect.mapError(() =>
        fileIdentityFailure(
          "The worker receipt or its approved Folder actions are incomplete.",
        ),
      ),
    )
    const call: JobFileCall = { actor, request, evidence }
    const here = yield* fileComputer
    const holder =
      lookup.kind === "successor"
        ? lookup.currentSeat.holderComputer.computerId
        : request.attempt.taskSeat.holderComputer.computerId
    const control = (key: string, custodian: string, action: Control) =>
      Effect.gen(function* () {
        if (here !== holder)
          return yield* Effect.fail(
            fileIdentityFailure(
              "Only the current Task holder can coordinate this output.",
            ),
          )
        if (custodian === here)
          return yield* jobFolderControl(call, key, here, action)
        return yield* askJobFolder(call, key, custodian, action)
      }).pipe(Effect.provide(context))
    const prepared = (source: StagedFolderFile) =>
      Effect.gen(function* () {
        const stage = yield* Schema.decodeUnknownEffect(
          StagedFolderFileSchema,
          exact,
        )(source).pipe(
          Effect.mapError(() =>
            fileIdentityFailure(
              "The recorded output is missing its verified staging details.",
            ),
          ),
        )
        const key = Object.keys(request.job.outputs).find(
          (name) =>
            jobOutputCommitIdV1(lookup.requestDigest, name) === stage.stageId,
        )
        if (key === undefined)
          return yield* Effect.fail(
            fileIdentityFailure(
              "No declared output matches this stage and receipt digest.",
            ),
          )
        const output = yield* jobOutput(call, key, here, {
          lookup,
          action: "transfer",
        })
        yield* output.identify(stage)
        yield* output.authorize("stage")
        return { output, computerId: yield* output.custodian }
      }).pipe(Effect.provide(context))
    const receive = (
      scope: FolderCallScope,
      id: string,
      source: StagedFolderFile,
      transfer?: FolderTransferRequest,
    ) =>
      Effect.gen(function* () {
        const { output, computerId } = yield* prepared(source)
        if (
          id !== output.transferId ||
          !sameFileValue(scope, output.scope) ||
          (transfer &&
            !sameFileValue(transfer, output.transfer(source, computerId)))
        )
          return yield* Effect.fail(
            fileIdentityFailure(
              "The transferred stage does not match the approved request.",
            ),
          )
        const reply = yield* control(output.key, computerId, {
          kind: "receive",
          source,
          lookup,
        })
        if (
          reply.kind !== "handoff" ||
          reply.handoff.transferId !== id ||
          !sameFileValue(reply.handoff.source, source) ||
          !sameFileValue(reply.handoff.accepted, { ...source, computerId })
        )
          return yield* Effect.fail(
            fileIdentityFailure(
              "The Folder host did not confirm the same verified output.",
            ),
          )
        return reply.handoff
      })
    const transfer: ResourceFileTransfer = {
      transfer: (item) =>
        "stageId" in item.object
          ? receive(item.scope, item.transferId, item.object, item).pipe(
              Effect.asVoid,
            )
          : Effect.fail(fileMismatch()),
      acceptStage: receive,
    }
    const custodian = (source: StagedFolderFile) =>
      Effect.gen(function* () {
        const { output, computerId } = yield* prepared(source)
        const { key, commitId } = output
        const accepted = { ...source, computerId }
        const status = (scope: FolderCallScope, id: string, commit: boolean) =>
          Effect.gen(function* () {
            if (id !== commitId || !sameFileValue(scope, output.scope))
              return yield* Effect.fail(
                fileIdentityFailure(
                  "The output status key or Task scope changed.",
                ),
              )
            const reply = yield* control(key, computerId, {
              kind: commit ? "commit" : "status",
              source,
              lookup,
            })
            if (reply.kind !== "status")
              return yield* Effect.fail(
                fileIdentityFailure(
                  "The Folder host could not confirm the requested publication status.",
                ),
              )
            return reply.status
          })
        const folder: ResourceFolderProvider = {
          mode: output.mode,
          describe: forbidden,
          list: forbidden,
          resolve: forbidden,
          read: forbidden,
          getCommit: (scope, id) => status(scope, id, false),
          commit: (scope, intent) =>
            Effect.gen(function* () {
              if (!sameFileValue(intent.staged, accepted))
                return yield* Effect.fail(
                  fileIdentityFailure(
                    "The candidate was accepted on a different Folder host.",
                  ),
                )
              const result = yield* status(scope, intent.commitId, true)
              if (result.kind !== "task_change" && result.kind !== "published")
                return yield* Effect.fail(fileReview())
              return result
            }),
          releaseStage: (scope, release) =>
            Effect.gen(function* () {
              if ("accepted" in release) {
                if (
                  release.transferId !== output.transferId ||
                  !sameFileValue(release.source, source) ||
                  !sameFileValue(release.accepted, accepted)
                )
                  return yield* Effect.fail(fileMismatch())
              } else if (
                release.commitId !== commitId ||
                !sameFileValue(release.staged, accepted)
              )
                return yield* Effect.fail(fileMismatch())
              const result = yield* status(scope, commitId, false)
              if (result.kind !== "task_change" && result.kind !== "published")
                return yield* Effect.fail(fileReview())
              return yield* Effect.void
            }),
        }
        return { computerId, folder }
      })
    const merge = (key: string) =>
      Effect.gen(function* () {
        const output = yield* jobOutput(call, key, here, {
          lookup,
          action: "commit",
        })
        yield* output.authorize("merge")
        const response = yield* control(key, yield* output.custodian, {
          kind: "merge",
          lookup,
        })
        if (response.kind !== "merged")
          return yield* Effect.fail(
            fileIdentityFailure(
              "The Folder host did not confirm the requested merge.",
            ),
          )
        return { versionId: response.versionId }
      }).pipe(Effect.provide(context))
    const abandon = (key: string, source: StagedFolderFile) =>
      Effect.gen(function* () {
        const { output, computerId } = yield* prepared(source)
        if (output.key !== key) return yield* Effect.fail(fileMismatch())
        const result = yield* control(key, computerId, {
          kind: "abandon",
          source,
          lookup,
        })
        if (result.kind !== "released") return yield* Effect.fail(fileReview())
        return yield* Effect.void
      })
    const inputChunks = (key: string) =>
      jobInputChunks(call, key).pipe(Stream.provideContext(context))
    const privateStages = new Map<string, PrivateJobOutputAdmission | null>()
    const admitPrivateStage = (key: string) =>
      Effect.gen(function* () {
        if (
          input.lookup ||
          here !== request.executor.computerId ||
          privateStages.has(key)
        )
          return yield* Effect.fail(fileMismatch())
        const { binding, alias, admission } = yield* jobOutput(call, key, here)
        const permit = yield* admitPrivateJobOutput({
          actor,
          binding,
          alias,
          admission,
          outputKey: key,
        })
        if (privateStages.has(key)) return yield* Effect.fail(fileMismatch())
        privateStages.set(key, permit)
        return yield* Effect.void
      }).pipe(Effect.provide(context))
    const stageChunks = (
      key: string,
      chunks: Stream.Stream<Uint8Array, SpaceResourceFailure>,
    ) =>
      Effect.suspend(() => {
        const admission = privateStages.get(key)
        if (admission === null) return Effect.fail(fileMismatch())
        if (admission) privateStages.set(key, null)
        return stageJobOutput(call, key, chunks, admission)
      }).pipe(Effect.provide(context))
    return {
      inputChunks,
      admitPrivateStage,
      stageChunks,
      merge,
      abandon,
      custodian,
      transfer,
    }
  })
}

export function releaseUnreported(
  input: JobFilesInput,
  key: string,
  source: StagedFolderFile,
) {
  return Effect.gen(function* () {
    const { actor, request, receipt, aliases, taskActions, placeActions } =
      input
    const here = yield* fileComputer
    if (request.executor.computerId !== here)
      return yield* Effect.fail(fileMismatch())
    const lookup = jobLookup(request)
    const evidence = { receipt, aliases, taskActions, placeActions }
    const output = yield* jobOutput({ actor, request, evidence }, key, here)
    return yield* stageWrites.withPermit(
      "worker:" + output.commitId,
      Effect.gen(function* () {
        const record = yield* originalJob("worker", lookup)
        const state = record.receipt?.outcome.state
        if (state !== "failed" && state !== "canceled")
          return yield* Effect.fail(fileReview())
        if (
          !sameFileValue(evidence, {
            ...record.access,
            receipt: record.physical ?? receipt,
          })
        )
          return yield* Effect.fail(fileMismatch())
        const entry = yield* output.identify(source)
        const row = yield* stageRecord(output, "worker", source)
        if (!row || row.state === "released")
          return yield* Effect.fail(fileReview())
        const custody = yield* stageRecord(output, "custodian", source)
        if (custody && custody.state !== "abandoned")
          return yield* Effect.fail(fileReview())
        if (row.state === "staged")
          yield* recordStageDecision(row, { state: "abandoned" })
        const disk = yield* volumeDisk(actor, output.folder.id, "job-stages-v1")
        yield* disk.discard(entry)
        return yield* Effect.void
      }),
    )
  }).pipe(Effect.mapError(fileFailure))
}
