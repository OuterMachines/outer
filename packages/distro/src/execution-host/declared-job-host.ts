import { permitsProgramFolder } from "#outer/execution-host/program-folders"
import {
  sandboxCommand,
  selectWorkspace,
  needsGpu,
} from "#outer/execution-host/program-place-selection"
import { TaskHolders } from "#outer/lead/task-holders"
import { AttemptSchedulerService } from "#outer/task/invocation/scheduler-contracts"
import {
  mutateProgramFolder,
  serveTaskFile,
  type FileApprovals,
} from "#outer/execution-host/program-file-host"
import {
  describeProgramVolume,
  listProgramVolumes,
  readScopedProgramFolder,
  serveTaskVolumePiece,
} from "#outer/execution-host/program-volume-read"
import { programFolderDescriptors } from "#outer/spaces/resource-access"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import { TOOL_JOB_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import {
  planToolInput,
  resolveJobTool,
  type ToolPlan,
} from "#outer/execution-host/declared-tool-catalog"
import {
  type DeclaredJobRequest,
  type TaskFileResult,
  type JobReceiptLookup,
  SpaceResourceFailureSchema,
} from "@outer/gate/contracts/space-resources"
import {
  DeclaredJobPeerReplySchema,
  jobResultMatches,
  type DeclaredJobPeerRequest,
} from "@outer/gate/contracts/space-resources/job-peer"
import { VOLUME_PROVIDER } from "@outer/gate/contracts/volume"
import {
  ELIGIBLE_JOB_PLACE,
  type ProgramJobCommand,
  type ProgramJobInput,
  type ProgramWorkItem,
  type RunnerJobResult,
} from "@outer/services/sandbox/runner"
import { canonicalJson } from "@outer/utils/canonical-json"
import {
  Clock,
  Duration,
  Effect,
  Result,
  Schedule,
  Schema,
  type Types,
} from "effect"
import {
  DeclaredJobHost,
  type JobControl,
  type ProgramJobCall,
} from "#outer/execution-host/declared-job-peer"
import {
  checkedJobTarget,
  programFolderAccess,
  jobCandidates,
  discoverJobCommand,
  taskJobSeat,
  currentJobSeat,
  listProgramFolder,
  declaredOperation,
  planDeclaredJob,
} from "#outer/execution-host/declared-job-plan"
import { recoverJobOutput } from "#outer/execution-host/declared-job-recovery"
import {
  startJob,
  requestJobStop,
  keepJobReceipt,
} from "#outer/execution-host/declared-job-journal"
import {
  jobTaskStatus,
  pendingJobKeys,
  pendingJob,
  taskHasJobs,
  jobRunning,
  jobLookup,
  findJob,
  jobForStage,
  listedJobs,
  jobFailure,
  type RecordedJob,
} from "#outer/execution-host/declared-job-store"
import { blockingHandlesOfTask } from "#outer/handles/store"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import {
  makeJobWorker,
  releaseInterruptedJobs,
} from "#outer/execution-host/declared-job-worker"
import { askComputerService } from "#outer/fleet/computer-services"
import { fileComputer, fileFailure } from "#outer/folders/job-file-identity"
import { HandleService } from "#outer/handles/service"
import { taskJobFiles } from "#outer/folders/job-files"
import {
  recordJobReceiptHandoff,
  verifyJobReceiptAuthority,
} from "#outer/spaces/job-receipt-authority"

type Summary = Extract<RunnerJobResult, { ok: true; receiptId: string }>
type Status = Summary["outputs"][string]
type Action = "lookup" | "cancel" | "transfer" | "commit"
type Target = DeclaredJobRequest["executor"]
const protocol = "outer.declared-job.v1"

const mismatch = () =>
  jobFailure(
    "identity_mismatch",
    "The worker response does not match the original assignment.",
  )
const denied = () =>
  jobFailure("denied", "This Task cannot perform that job operation.")
const unknown = () =>
  jobFailure(
    "needs_review",
    "The worker did not confirm this operation. Query its existing receipt before taking another action.",
  )

type ManagedJob =
  | ProgramJobCall
  | Pick<ProgramJobCall, "personId" | "spaceId" | "taskId">

function askWorker(
  call: Pick<ProgramJobCall, "personId">,
  target: Target,
  message: DeclaredJobPeerRequest,
  tool = false,
) {
  return Effect.gen(function* () {
    const fromComputer = yield* fileComputer
    const { personId } = call
    const { computerId } = target
    const changes = message.kind === "admit" || message.kind === "cancel"
    const route =
      tool ||
      message.kind === "tool_probe" ||
      (message.kind === "admit" && message.request.job.workload.kind === "tool")
        ? ({ service: TOOL_JOB_SERVICE, name: "tool-job.request" } as const)
        : message.kind === "capacity"
          ? ({
              service: "declared-job-capacity-v1",
              name: "declared-job-capacity.request",
            } as const)
          : message.kind === "result"
            ? ({
                service: "declared-job-result-v1",
                name: "declared-job-result.request",
              } as const)
            : message.kind === "assignment"
              ? ({
                  service: "declared-job-handoff-v1",
                  name: "declared-job-handoff.request",
                } as const)
              : ({
                  service: "declared-jobs-v1",
                  name: "declared-job.request",
                } as const)
    const received =
      computerId === fromComputer
        ? yield* (yield* DeclaredJobHost).serve({
            personId,
            fromComputer,
            toolService: route.service === TOOL_JOB_SERVICE,
            message,
          })
        : yield* askComputerService({
            personId,
            computerId,
            computerName: computerId,
            ...route,
            value: message,
            within: Duration.seconds(
              message.kind === "capacity" ||
                message.kind === "probe" ||
                message.kind === "tool_probe"
                ? 8
                : 30,
            ),
            changes,
            what: "Checking a declared job",
            cannot: "contact the selected worker",
          }).pipe(
            Effect.mapError((cause) =>
              cause.older
                ? jobFailure(
                    "unsupported",
                    "This computer does not support declared job receipts.",
                  )
                : changes && cause.reached === "unknown"
                  ? unknown()
                  : jobFailure(
                      "unavailable",
                      "The selected worker is offline. Wait for it to reconnect.",
                    ),
            ),
          )
    const reply = yield* Schema.decodeUnknownEffect(
      DeclaredJobPeerReplySchema,
      { onExcessProperty: "error" },
    )(received).pipe(Effect.mapError(mismatch))
    if (reply.kind === "refused") return yield* Effect.fail(reply.error)
    return reply
  })
}

function canReadJob(call: ProgramJobCall, record: RecordedJob) {
  const { job } = record.request
  const allowed = (
    folder: (typeof job.outputs)[string]["folder"],
    action: "read" | "stage",
  ) => {
    const alias = record.access.aliases[folder.id]
    return (
      !!alias &&
      permitsProgramFolder(
        call.dispatch.bindings,
        { alias },
        folder,
        folder.providerId === VOLUME_PROVIDER ? "volume" : "versioned",
        action,
      )
    )
  }
  return (
    Object.values(job.inputs).every(({ file }) =>
      allowed(file.folder, "read"),
    ) &&
    Object.values(job.outputs).every(({ folder }) => allowed(folder, "stage"))
  )
}

function authority(call: ManagedJob, record: RecordedJob, action: Action) {
  return Effect.gen(function* () {
    if ("dispatch" in call && !canReadJob(call, record))
      return yield* Effect.fail(denied())
    const actor = personRef(call.personId)
    const { request } = record
    if (request.job.workload.kind === "tool" && action !== "cancel") {
      if (
        "dispatch" in call &&
        !(yield* call.dispatch.admitsTool(request.job.workload.tool))
      )
        return yield* Effect.fail(denied())
      const current = yield* resolveJobTool(call, request.job.workload.tool)
      if (
        current.catalogFingerprint !== request.job.workload.catalogFingerprint
      )
        return yield* Effect.fail(denied())
    }
    if (
      call.taskId !== request.attempt.operationRef.taskId ||
      call.spaceId !== request.spaceId
    )
      return yield* Effect.fail(denied())
    const currentSeat = yield* "physical" in call
      ? currentJobSeat(call)
      : taskJobSeat(call)
    const origin = jobLookup(request)
    const lookup: JobReceiptLookup =
      currentSeat.epoch === request.attempt.taskSeat.epoch
        ? origin
        : yield* recordJobReceiptHandoff({
            actor,
            request,
            receiptId: origin.receiptId,
            currentSeat,
            action,
          })
    const fromComputer = currentSeat.holderComputer.computerId
    yield* verifyJobReceiptAuthority({
      actor,
      lookup,
      fromComputer,
      request,
      action,
    })
    return { actor, lookup, fromComputer }
  })
}

function readWorker(
  call: ManagedJob,
  record: RecordedJob,
  action: "lookup" | "cancel" | "admit",
) {
  const once = Effect.gen(function* () {
    const { request, access } = record
    const { lookup } = yield* authority(
      call,
      record,
      action === "cancel" ? "cancel" : "lookup",
    )
    if (action === "admit" && lookup.kind !== "origin")
      return yield* Effect.fail(denied())
    if (action !== "admit" && record.startEntry && !jobRunning(record))
      return record
    const response = yield* askWorker(
      call,
      request.executor,
      action === "admit"
        ? { schemaVersion: protocol, kind: "admit", request, access }
        : { schemaVersion: protocol, kind: action, lookup },
      request.job.workload.kind === "tool",
    )
    if (response.kind !== "receipt") return yield* Effect.fail(mismatch())
    const { evidence, receipt } = response
    if (
      receipt.receiptId !== lookup.receiptId ||
      receipt.reservationId !==
        "declared-job:" + request.attempt.operationRef.operationHash ||
      receipt.requestDigest !== lookup.requestDigest
    )
      return yield* Effect.fail(mismatch())
    if (evidence) {
      const { receipt: physical, ...actual } = evidence
      if (
        canonicalJson(access) !== canonicalJson(actual) ||
        physical.executionIdentity.identityClass !== "task" ||
        physical.executionIdentity.attemptId !==
          request.attempt.operationRef.attemptId ||
        physical.executionIdentity.taskId !== call.taskId ||
        physical.ranIn.placeId !== request.executor.placeId
      )
        return yield* Effect.fail(mismatch())
    } else if (receipt.outcome.state === "completed")
      return yield* Effect.fail(mismatch())
    if (
      record.startEntry &&
      record.receipt &&
      record.receipt.revision >= receipt.revision
    )
      return yield* keepJobReceipt(call.personId, record, receipt)
    const result = evidence
      ? yield* commandOutput(call, record, receipt).pipe(
          Effect.catch((error) =>
            error.code === "unavailable" || error.code === "unsupported"
              ? Effect.succeed(undefined)
              : Effect.fail(error),
          ),
        )
      : undefined
    const accepted = yield* keepJobReceipt(
      call.personId,
      record,
      receipt,
      evidence?.receipt,
      result,
    )
    if (
      jobRunning(record) &&
      !jobRunning(accepted) &&
      !(yield* taskHasJobs(call.taskId)) &&
      (yield* blockingHandlesOfTask(
        yield* SqliteGatewayDatabase,
        call.taskId,
      ).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "Could not check blocking handles before advancing the Task after the worker returned its receipt.",
            { taskId: call.taskId, cause },
          ).pipe(Effect.as([] as const)),
        ),
      )).length === 0
    ) {
      const scheduler = yield* AttemptSchedulerService
      yield* scheduler.release({ taskIds: [call.taskId] }).pipe(
        Effect.retry({ schedule: Schedule.spaced("1 second"), times: 2 }),
        Effect.catch((cause) =>
          Effect.logWarning(
            "The Task could not advance after the worker returned its receipt.",
            { taskId: call.taskId, cause },
          ),
        ),
        Effect.forkScoped,
      )
    }
    return accepted
  })
  if (action !== "lookup" || !("physical" in call)) return once
  return once.pipe(
    Effect.retry({
      times: 5,
      schedule: Schedule.exponential("150 millis"),
      while: (error) => error.code === "unavailable",
    }),
  )
}

function submission(record: RecordedJob) {
  const { receipt } = record
  return receipt?.revision === 1 && receipt.outcome.state === "failed"
    ? Effect.fail(receipt.outcome.error)
    : Effect.succeed(summary(record))
}

function summary(record: RecordedJob, outputs?: Summary["outputs"]): Summary {
  const { request, receipt } = record
  const outcome = receipt?.outcome
  const status: Summary = {
    ok: true,
    receiptId: jobLookup(request).receiptId,
    computerId: request.executor.computerId,
    placeId: request.executor.placeId,
    resources: request.job.policy.resources,
    revision: receipt?.revision ?? 0,
    state:
      record.canceled && jobRunning(record)
        ? "cancel_pending"
        : (outcome?.state ?? "unconfirmed"),
    independent:
      outcome?.state === "completed" ||
      ((outcome?.state === "running" || outcome?.state === "admitted") &&
        outcome.independent),
    outputs:
      outputs ??
      (outcome?.state === "completed"
        ? Object.fromEntries(
            Object.keys(outcome.outputs).map((key) => [
              key,
              { status: "staged" as const },
            ]),
          )
        : {}),
  }
  if (outcome?.state === "failed") return { ...status, error: outcome.error }
  if (outcome?.state === "needs_review")
    return { ...status, error: jobFailure("needs_review", outcome.reason) }
  return status
}

function commandOutput(
  call: ManagedJob,
  record: RecordedJob,
  receipt: NonNullable<RecordedJob["receipt"]>,
) {
  return Effect.gen(function* () {
    if (
      receipt.outcome.state !== "completed" &&
      receipt.outcome.state !== "failed"
    )
      return undefined
    const { lookup } = yield* authority(call, record, "lookup")
    const response = yield* askWorker(
      call,
      record.request.executor,
      {
        schemaVersion: protocol,
        kind: "result",
        lookup,
        revision: receipt.revision,
      },
      record.request.job.workload.kind === "tool",
    ).pipe(
      Effect.catch((error) =>
        error.code === "unsupported"
          ? Effect.succeed(null)
          : Effect.fail(error),
      ),
    )
    if (response === null) return undefined
    if (
      response.kind !== "result" ||
      response.receiptId !== receipt.receiptId ||
      response.requestDigest !== lookup.requestDigest ||
      response.revision !== receipt.revision ||
      (response.result &&
        !jobResultMatches(
          record.request.job.workload,
          response.result,
          receipt.outcome.state === "completed",
        ))
    )
      return yield* Effect.fail(mismatch())
    if (!response.result) return undefined
    const current = yield* authority(call, record, "lookup")
    if (canonicalJson(current.lookup) !== canonicalJson(lookup))
      return yield* Effect.fail(mismatch())
    return response.result
  })
}

function jobStatus(
  call: ProgramJobCall,
  record: RecordedJob,
  outputs?: Summary["outputs"],
) {
  return Effect.gen(function* () {
    const status = summary(record, outputs)
    if (!record.receipt) return status
    const result =
      record.commandResult ??
      (yield* commandOutput(call, record, record.receipt))
    return result ? { ...status, ...result, independent: true } : status
  })
}

function finishJobFile(
  call: ProgramJobCall,
  record: RecordedJob,
  input: Extract<ProgramJobInput, { stageId: string }>,
) {
  return Effect.gen(function* () {
    const outcome = record.receipt?.outcome
    if (outcome?.state !== "completed") return yield* Effect.fail(mismatch())
    const entry = Object.entries(outcome.outputs).find(
      ([, stage]) => stage.stageId === input.stageId,
    )
    if (!entry) return yield* Effect.fail(mismatch())
    const [key, source] = entry
    const { target, integrity } = source
    const live = yield* programFolderAccess(call, input)
    if (canonicalJson(live.folder) !== canonicalJson(target.folder))
      return yield* Effect.fail(denied())
    yield* live.authorize(input.kind === "folder_merge" ? "merge" : "publish")
    const merge = input.kind === "folder_merge"
    if (
      record.access.aliases[target.folder.id] !== input.alias ||
      target.path !== input.path ||
      integrity.kind !== "verified_ranges" ||
      (target.folder.providerId === VOLUME_PROVIDER) === merge
    )
      return yield* Effect.fail(mismatch())
    const result = yield* recoverOutput(
      call,
      record,
      key,
      merge ? "merge" : "publish",
    )
    const file = {
      alias: input.alias,
      path: input.path,
      stageId: input.stageId,
      bytes: source.bytes,
      manifestDigest: integrity.manifestDigest,
      ...(result.status === "merged"
        ? {
            status: "merged" as const,
            mode: "versioned" as const,
            versionId: result.versionId,
          }
        : {
            status: "published" as const,
            mode: "volume" as const,
            revision: { mode: "volume" as const, revision: input.stageId },
          }),
    } satisfies TaskFileResult
    return { ok: true as const, file }
  })
}

function recoverOutput(
  call: ProgramJobCall,
  record: RecordedJob,
  key: string,
  action: "wait" | "merge" | "publish",
) {
  return Effect.gen(function* () {
    const { request, receipt, physical } = record
    if (
      !receipt ||
      !physical ||
      receipt.outcome.state !== "completed" ||
      !Object.hasOwn(request.job.outputs, key)
    )
      return yield* Effect.fail(mismatch())
    const target = request.job.outputs[key]!
    const volume = target.folder.providerId === VOLUME_PROVIDER
    const merge = action === "merge"
    const privateStage = action === "wait" && volume
    const alias = record.access.aliases[target.folder.id]
    const source = receipt.outcome.outputs[key]
    if (!source || !alias || (action === "publish" && !volume))
      return yield* Effect.fail(mismatch())
    if (merge && volume)
      return yield* Effect.fail(
        jobFailure(
          "invalid_request",
          "A Volume publishes against its revision and cannot be merged.",
        ),
      )
    const { actor, lookup, fromComputer } = yield* authority(
      call,
      record,
      "lookup",
    )
    if (action !== "wait") {
      const place = yield* checkedJobTarget({ call, target: request.executor })
      if (
        !record.access.taskActions.includes(action) ||
        !record.access.placeActions.includes(action)
      )
        return yield* Effect.fail(denied())
      const path = alias + "/" + target.path
      const allowed = yield* call.authorize({
        permission: "edit",
        pattern: path,
        place,
        ...(request.job.workload.kind === "tool" && {
          inputDigest: leadDigest(
            canonicalJson([
              "outer.tool-output-approval.v1",
              lookup,
              alias,
              action,
              source,
            ]),
          ),
        }),
        message:
          (merge
            ? "Merge the approved Task change into "
            : "Publish the verified output to ") +
          path +
          "?",
      })
      if (!allowed) return yield* Effect.fail(denied())
    }
    for (const step of ["transfer", "commit"] as const) {
      if (step === "commit" && privateStage) continue
      const proof = yield* authority(call, record, step)
      if (canonicalJson(proof.lookup) !== canonicalJson(lookup))
        return yield* Effect.fail(mismatch())
    }
    const files = yield* taskJobFiles({
      actor,
      request,
      receipt: physical,
      ...record.access,
      lookup,
      fromComputer,
    })
    const recovered = yield* recoverJobOutput(
      {
        transfer: files.transfer,
        custodian: files.custodian,
        worker: { lookup: () => Effect.succeed(receipt) },
        authorize: ({ action }) =>
          verifyJobReceiptAuthority({
            actor,
            lookup,
            request,
            action,
            fromComputer,
          }),
      },
      {
        request,
        lookup,
        key,
        reservationId: receipt.reservationId,
        previous: receipt,
        stageVolume: privateStage,
      },
    )
    const stage = {
      stageId: source.stageId,
      alias,
      path: target.path,
      expected: target.expected,
    }
    if (privateStage && (recovered.accepted || recovered.retained))
      return { ...stage, status: "staged" } as const
    if (
      !("status" in recovered) ||
      !recovered.status ||
      !["task_change", "published"].includes(recovered.status.kind)
    )
      return yield* Effect.fail(unknown())
    if (!merge) return { ...stage, status: "committed" } as const
    yield* verifyJobReceiptAuthority({
      actor,
      lookup,
      request,
      action: "commit",
      fromComputer,
    })
    const merged = yield* files.merge(key)
    return { ...stage, status: "merged", versionId: merged.versionId } as const
  })
}

function recoverAssignment(
  call: ProgramJobCall,
  spaceId: DeclaredJobRequest["spaceId"],
  receiptId: string,
) {
  return Effect.gen(function* () {
    const currentSeat = yield* currentJobSeat(call)
    const { candidates } = yield* jobCandidates(call)
    const targets = new Map<string, Target>()
    for (const target of candidates.values())
      targets.set(target.computerId, target)
    const assignments = yield* Effect.forEach(
      targets.values(),
      (target) =>
        Effect.gen(function* () {
          yield* checkedJobTarget({ call, target })
          const lookup = {
            schemaVersion: protocol,
            kind: "assignment",
            receiptId,
            spaceId,
            currentSeat,
          } as const
          const reply = yield* askWorker(call, target, lookup, true).pipe(
            Effect.catchIf(
              (error) => error.code === "unsupported",
              () => askWorker(call, target, lookup),
            ),
          )
          if (reply.kind !== "assignment") return null
          const { request } = reply
          if (
            request.executor.computerId !== target.computerId ||
            request.spaceId !== spaceId ||
            request.attempt.operationRef.taskId !== call.taskId ||
            request.attempt.operationRef.rootId !== call.rootId ||
            request.attempt.taskSeat.epoch >= currentSeat.epoch ||
            jobLookup(request).receiptId !== receiptId
          )
            return null
          yield* checkedJobTarget({ call, target: request.executor })
          return reply
        }).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 4 },
    )
    const found = assignments.filter((value) => value !== null)
    if (found.length > 1) return yield* Effect.fail(mismatch())
    const match = found[0]
    if (!match)
      return yield* Effect.fail(
        jobFailure(
          "not_found",
          "No authorized worker could confirm this Task’s assignment. Reconnect to the original worker and check the receipt.",
        ),
      )
    const { request, access } = match
    const record = {
      side: "holder",
      request,
      access,
      receipt: null,
      physical: null,
      commandResult: null,
      canceled: false,
    } as const
    yield* authority(call, record, "lookup")
    return yield* startJob(call.personId, { request, access })
  })
}

function taskWork(
  call: ProgramJobCall,
  input: Extract<ProgramJobInput, { kind: "list" | "cancel_child" }>,
) {
  return Effect.gen(function* () {
    yield* currentJobSeat(call)
    if (input.kind === "cancel_child") {
      yield* call.dispatch.children(input)
      return { ok: true as const, taskId: input.taskId }
    }
    const limit = input.limit ?? 24
    const cursor = input.cursor
    if (cursor?.startsWith("child-")) {
      const page = yield* call.dispatch.children(input)
      return { ok: true as const, ...page }
    }
    if (cursor !== undefined && !/^sha256:[a-f0-9]{64}$/u.test(cursor))
      return yield* Effect.fail(mismatch())
    const jobs = yield* listedJobs(call, cursor, limit + 1)
    const work = jobs.slice(0, limit).map((job) => {
      const {
        receiptId,
        computerId,
        placeId,
        state,
        error,
        independent,
        resources,
      } = summary(job)
      const item: Types.Mutable<
        Extract<ProgramWorkItem, { receiptId: string }>
      > = {
        receiptId,
        computerId,
        placeId,
        state,
        attemptId: job.request.attempt.operationRef.attemptId,
        independent,
      }
      if (resources) item.resources = resources
      if (Schema.is(SpaceResourceFailureSchema)(error)) item.error = error
      return item
    })
    const last = work.at(-1)
    if (jobs.length > limit && last)
      return { ok: true as const, work, nextCursor: last.receiptId }
    const page = yield* call.dispatch.children({
      kind: "list",
      limit: Math.max(1, limit - work.length),
    })
    if (last && work.length === limit)
      return {
        ok: true as const,
        work,
        ...(page.work.length ? { nextCursor: last.receiptId } : {}),
      }
    return { ok: true as const, ...page, work: [...work, ...page.work] }
  })
}

function noteJobFiles(
  taskId: string,
  toolName: string,
  files: readonly { readonly alias: string; readonly path: string }[],
) {
  return Effect.gen(function* () {
    if (!files.length) return
    const handles = yield* HandleService
    if (!(yield* handles.hasHookWork(taskId))) return
    yield* handles.observeToolActivity({
      taskId,
      toolName,
      input: { files: files.map(({ alias, path }) => ({ alias, path })) },
    })
  })
}

function invokeJob(call: ProgramJobCall, approvals: FileApprovals) {
  return Effect.gen(function* () {
    const { input } = call.payload
    const { personId, taskId } = call
    if (input.kind === "select_account") return yield* Effect.fail(denied())
    if (
      (input.kind === "tool" ||
        (input.kind === "run" && (input.inputs || input.outputs))) &&
      !call.dispatch.bindings
    )
      return yield* Effect.fail(denied())
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceIdSchema)(
      call.spaceId,
    ).pipe(Effect.mapError(denied))
    const probe =
      (
        executable: string,
        require: DeclaredJobRequest["job"]["require"] = {},
        resources?: ProgramJobCommand["resources"],
        tool?: ToolPlan,
      ) =>
      (target: Target, attempt: DeclaredJobRequest["attempt"]) =>
        askWorker(call, target, {
          schemaVersion: protocol,
          ...(tool
            ? ({
                kind: "tool_probe",
                tool: tool.workload.tool,
                catalogFingerprint: tool.workload.catalogFingerprint,
                ...(resources ? { resources } : {}),
              } as const)
            : resources
              ? ({ kind: "capacity", executable, resources } as const)
              : ({ kind: "probe", executable } as const)),
          spaceId,
          placeId: target.placeId,
          attempt,
          require,
        }).pipe(
          Effect.timeout("8 seconds"),
          Effect.map((reply) => (reply.kind === "offer" ? reply : null)),
          Effect.orElseSucceed(() => null),
        )
    if (input.kind === "select_workspace")
      return yield* selectWorkspace(call, input)
    if (input.kind === "list" || input.kind === "cancel_child")
      return yield* taskWork(call, input)
    if (input.kind === "volume_list")
      return yield* listProgramVolumes(call, input)
    if (input.kind === "volume_describe")
      return yield* describeProgramVolume(call, input)
    if (input.kind === "folder_read")
      return yield* readScopedProgramFolder(approvals, call, input).pipe(
        Effect.tap(() => noteJobFiles(taskId, input.kind, [input])),
      )
    if (input.kind === "folder_list")
      return yield* listProgramFolder(call, input)
    if ("stageId" in input) {
      const source = yield* jobForStage(call, input.stageId)
      if (source)
        return yield* finishJobFile(call, source, input).pipe(
          Effect.tap(() => noteJobFiles(taskId, input.kind, [input])),
        )
    }
    if ("alias" in input)
      return yield* mutateProgramFolder(approvals, call, input).pipe(
        Effect.tap(() => noteJobFiles(taskId, input.kind, [input])),
      )
    if (input.kind === "availability") {
      const executable = yield* discoverJobCommand(
        call,
        input.name,
        probe(input.name),
      )
      return { ok: true as const, executable }
    }
    const key = {
      side: "holder",
      spaceId,
      principal: personRef(personId),
      taskId,
    } as const
    if (input.kind === "run" || input.kind === "tool") {
      const { operationId, operationHash } = declaredOperation(call, input)
      const existing = yield* findJob({ ...key, identity: { operationId } })
      if (existing) {
        if (
          existing.request.attempt.operationRef.operationHash !== operationHash
        )
          return yield* Effect.fail(mismatch())
        return yield* submission(
          yield* readWorker(call, existing, "lookup").pipe(
            Effect.mapError((error) =>
              error.code === "denied" ? unknown() : error,
            ),
          ),
        )
      }
      const before = yield* currentJobSeat(call)
      const command = yield* input.kind === "tool"
        ? planToolInput(call, input)
        : sandboxCommand(call, input)
      const plan = yield* planDeclaredJob(
        call,
        command,
        "workload" in command
          ? probe(command.toolName, command.require, command.resources, command)
          : probe(command.command[0], command.require, command.resources),
        input.kind === "run" && needsGpu(input),
      ).pipe(Effect.result)
      if (Result.isFailure(plan)) {
        const error = plan.failure
        if (
          !Schema.is(SpaceResourceFailureSchema)(error) ||
          error.code !== "unavailable" ||
          error.missingRequirement !== undefined
        )
          return yield* Effect.fail(error)
        const after = yield* currentJobSeat(call).pipe(Effect.mapError(unknown))
        if (
          before.seatId !== after.seatId ||
          before.epoch !== after.epoch ||
          before.holderComputer.computerId !==
            after.holderComputer.computerId ||
          (yield* findJob({ ...key, identity: { operationId } }))
        )
          return yield* Effect.fail(unknown())
        return {
          ok: false as const,
          error: {
            _tag: error._tag,
            code: error.code,
            message: error.message,
            next: error.next,
            missingRequirement: ELIGIBLE_JOB_PLACE,
          },
        }
      }
      if ((yield* jobTaskStatus(taskId, spaceId)) !== "open")
        return yield* Effect.fail(denied())
      const record = yield* startJob(
        call.personId,
        plan.success,
        call.payload.executionId,
      )
      const confirmed = yield* readWorker(
        call,
        record,
        record.fresh ? "admit" : "lookup",
      ).pipe(
        Effect.catch((error) =>
          error.code === "needs_review"
            ? readWorker(call, record, "lookup").pipe(
                Effect.orElseSucceed(() => record),
              )
            : Effect.fail(
                !record.fresh && error.code === "denied" ? unknown() : error,
              ),
        ),
      )
      const result = yield* submission(confirmed)
      if (result.revision > 0) {
        yield* noteJobFiles(
          taskId,
          "job_inputs",
          Object.values(command.inputs ?? {}),
        )
        yield* noteJobFiles(
          taskId,
          "job_outputs_write",
          Object.values(command.outputs ?? {}),
        )
      }
      return result
    }
    const local = yield* findJob({
      ...key,
      identity: { receiptId: input.receiptId },
    })
    const current =
      local ?? (yield* recoverAssignment(call, spaceId, input.receiptId))
    if (
      input.kind === "cancel" ||
      (input.kind === "lookup" && current.canceled && jobRunning(current))
    ) {
      yield* currentJobSeat(call)
      if (controlsFor(current)?.personId !== call.personId)
        return yield* Effect.fail(denied())
      return summary(
        input.kind === "cancel"
          ? yield* requestJobStop(call.personId, current)
          : current,
      )
    }
    const waitSliceMs =
      input.kind === "wait" && input.timeoutMs !== undefined
        ? Math.min(10000, Math.max(0, Math.ceil(input.timeoutMs)))
        : 10000
    const deadline = (yield* Clock.currentTimeMillis) + waitSliceMs
    const read = (record: RecordedJob) =>
      Effect.gen(function* () {
        if (record.canceled && jobRunning(record)) {
          yield* currentJobSeat(call)
          const update = yield* findJob({
            ...key,
            identity: { receiptId: input.receiptId },
          })
          if (!update || controlsFor(update)?.personId !== call.personId)
            return yield* Effect.fail(denied())
          if (jobRunning(update)) return update
          return yield* readWorker(call, update, "lookup")
        }
        return yield* readWorker(call, record, "lookup")
      })
    let updated = yield* read(current)
    if (input.kind === "lookup") return yield* jobStatus(call, updated)
    let delay = 350
    while (input.kind === "wait" && jobRunning(updated)) {
      const remaining = deadline - (yield* Clock.currentTimeMillis)
      if (remaining <= 0) break
      yield* Effect.sleep(Math.min(remaining, delay))
      delay = Math.min(2400, delay * 2)
      updated = yield* read(updated)
    }
    if (updated.receipt?.outcome.state !== "completed")
      return yield* jobStatus(call, updated)
    const outputs = new Map<string, Status>()
    for (const key of Object.keys(updated.receipt.outcome.outputs)) {
      outputs.set(key, yield* recoverOutput(call, updated, key, "wait"))
    }
    return yield* jobStatus(call, updated, Object.fromEntries(outputs))
  }).pipe(
    Effect.mapError((cause) => {
      const error = fileFailure(cause)
      return error.code === "unavailable" &&
        error.missingRequirement === ELIGIBLE_JOB_PLACE
        ? jobFailure(error.code, error.message)
        : error
    }),
  )
}

function controlsFor(record: RecordedJob) {
  const { spaceId, principal, attempt } = record.request
  const personId =
    record.actorId ??
    (principal.kind === "context_identity"
      ? principal.contextIdentityId
      : undefined)
  if (!personId) return null
  return { taskId: attempt.operationRef.taskId, spaceId, personId }
}

function controlJobs(input: JobControl) {
  return Effect.gen(function* () {
    const holders = yield* TaskHolders
    if (input.mode === "cancel" && !holders.holdsHere(input.taskId))
      return yield* Effect.fail(denied())
    if (input.target) {
      const { personId, spaceId, receiptId } = input.target
      const record = yield* findJob({
        side: "holder",
        spaceId,
        taskId: input.taskId,
        principal: personRef(personId),
        identity: { receiptId },
      })
      const call = record && controlsFor(record)
      if (!record || !call || call.personId !== personId)
        return yield* Effect.fail(
          jobFailure("not_found", "This job is unavailable to this Task."),
        )
      if (input.mode === "cancel")
        return [yield* requestJobStop(personId, record)]
      yield* authority(call, record, "lookup")
      return [record]
    }
    const records: RecordedJob[] = []
    for (const row of yield* pendingJobKeys(input)) {
      const record = yield* pendingJob(row)
      if (!jobRunning(record)) continue
      if (input.mode === "check") {
        records.push(record)
        continue
      }
      const call = controlsFor(record)
      if (!call) return yield* Effect.fail(denied())
      records.push(yield* requestJobStop(call.personId, record))
    }
    return records.filter(jobRunning)
  })
}

function observeJobs(submitting: ReadonlySet<string>) {
  return Effect.gen(function* () {
    const holders = yield* TaskHolders
    type Poll = { version: string; next: number; delay: number; busy: boolean }
    const polls = new Map<string, Poll>()
    let active = 0
    while (true) {
      const seen = new Set<string>()
      let after: string | undefined
      do {
        const rows = yield* pendingJobKeys({
          limit: 128,
          after,
        })
        const now = yield* Clock.currentTimeMillis
        for (const row of rows) {
          if (!holders.holdsHere(row.taskId)) continue
          const version = [row.revision, row.stopAt, row.taskStatus].join("/")
          seen.add(row.id)
          const prior = polls.get(row.id)
          if (prior?.busy) continue
          const urgent =
            row.stopAt !== null ||
            (row.taskStatus !== null &&
              ["succeeded", "failed", "canceled"].includes(row.taskStatus))
          const poll =
            prior?.version === version
              ? prior
              : {
                  version,
                  next: now + (urgent ? 0 : 1500),
                  delay: urgent ? 750 : 3000,
                  busy: false,
                }
          polls.set(row.id, poll)
          if (active >= 8 || poll.next > now) continue
          poll.busy = true
          active++
          yield* Effect.gen(function* () {
            if (!holders.holdsHere(row.taskId)) return
            const record = yield* pendingJob(row)
            const call = controlsFor(record)
            if (!call || !jobRunning(record)) return
            const cancel =
              record.canceled ||
              (yield* jobTaskStatus(call.taskId, call.spaceId)) === "ended"
            if (
              !cancel &&
              !record.receipt &&
              submitting.has(record.request.attempt.operationRef.operationId)
            )
              return
            yield* readWorker(call, record, cancel ? "cancel" : "lookup")
          }).pipe(
            Effect.timeout("8 seconds"),
            Effect.ignore,
            Effect.ensuring(
              Effect.gen(function* () {
                poll.next = (yield* Clock.currentTimeMillis) + poll.delay
                poll.delay = Math.min(poll.delay * 2, urgent ? 15000 : 30000)
                poll.busy = false
                active--
              }),
            ),
            Effect.forkScoped,
          )
        }
        after = rows.length === 128 ? rows[rows.length - 1]?.id : undefined
      } while (after !== undefined)
      for (const [id, poll] of polls)
        if (!poll.busy && !seen.has(id)) polls.delete(id)
      yield* Effect.sleep(650)
    }
  }).pipe(Effect.retry({ schedule: Schedule.spaced("2 seconds") }))
}

export const installDeclaredJobs = Effect.gen(function* () {
  const jobs = yield* DeclaredJobHost
  const approvals: FileApprovals = new Map()
  const submitting = new Set<string>()
  yield* releaseInterruptedJobs
  const serve = makeJobWorker(yield* Effect.scope)
  const context = yield* Effect.context<
    | Effect.Services<ReturnType<typeof controlJobs>>
    | Effect.Services<ReturnType<typeof observeJobs>>
    | Effect.Services<ReturnType<typeof serve>>
    | Effect.Services<ReturnType<typeof invokeJob>>
    | Effect.Services<ReturnType<typeof serveTaskVolumePiece>>
    | Effect.Services<ReturnType<typeof serveTaskFile>>
  >()
  yield* jobs.install({
    control: (input) => controlJobs(input).pipe(Effect.provide(context)),
    resources: (call) =>
      currentJobSeat(call).pipe(
        Effect.flatMap((seat) =>
          programFolderDescriptors({
            ...call,
            actor: personRef(call.personId),
            seat,
          }),
        ),
        Effect.provide(context),
      ),
    serve: (call) => serve(call).pipe(Effect.provide(context)),
    servePiece: (call) =>
      serveTaskVolumePiece(call).pipe(Effect.provide(context)),
    serveFile: (call) =>
      serveTaskFile(approvals, call).pipe(Effect.provide(context)),
    invoke: (call) =>
      Effect.suspend(() => {
        const input = call.payload.input
        const execute = invokeJob(call, approvals)
        if (input.kind !== "run" && input.kind !== "tool") return execute
        const { operationId } = declaredOperation(call, input)
        if (submitting.has(operationId)) return Effect.fail(unknown())
        submitting.add(operationId)
        return execute.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              submitting.delete(operationId)
            }),
          ),
        )
      }).pipe(Effect.provide(context)),
  })
  yield* observeJobs(submitting).pipe(
    Effect.provide(context),
    Effect.forkScoped,
  )
  return yield* Effect.void
})
