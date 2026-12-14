import { personRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import {
  TaskFileMutationSchema,
  type SpaceResourceFailure,
  type TaskFileMutation,
  type TaskFilePeerReply,
  type TaskFilePeerRequest,
  type TaskFileResult,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import type { ResourceFolderAction } from "@outer/services/space-resources"
import { Duration, Effect, Option, Schema } from "effect"
import type {
  FileCall,
  ProgramJobCall,
} from "#outer/execution-host/declared-job-peer"
import {
  checkedJobTarget,
  currentJobSeat,
  programFolderAccess,
} from "#outer/execution-host/declared-job-plan"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { readAttempt } from "#outer/execution-core/rows"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  fileComputer,
  fileFailure,
  fileReview,
  fileWait,
} from "#outer/folders/job-file-identity"
import { jobFolderCustodian } from "#outer/folders/job-folder-custody"
import { applyTaskFile } from "#outer/folders/program-file-stage"
import { LeadMembers } from "#outer/lead/lead-members"
import {
  authorizeBoundMerge,
  authorizeTaskFileAtCustodian,
} from "#outer/spaces/resource-access"
import { checkTaskSeat } from "#outer/spaces/resource-seat"

type Confirmation = Effect.Effect<void, SpaceResourceFailure>
type PendingFile = {
  readonly personId: string
  readonly custodian: string
  readonly confirm: Confirmation
}
export type FileApprovals = Map<string, PendingFile>
export function withFileApproval<A, R>(
  approvals: FileApprovals,
  approvalId: string,
  pending: PendingFile,
  use: Effect.Effect<A, SpaceResourceFailure, R>,
) {
  return Effect.acquireUseRelease(
    Effect.gen(function* () {
      if (approvals.has(approvalId)) return yield* Effect.fail(denied())
      approvals.set(approvalId, pending)
      return yield* Effect.void
    }),
    () => use,
    () =>
      Effect.sync(() => {
        approvals.delete(approvalId)
      }),
  )
}
type Operation = TaskFileMutation["operation"]
const denied = () =>
  jobFailure(
    "denied",
    "This Task cannot complete the requested file operation.",
  )
const unsupported = () =>
  jobFailure(
    "unsupported",
    "Update the Folder custodian before sending Task files.",
  )
const mismatch = () =>
  jobFailure(
    "identity_mismatch",
    "The file operation no longer matches its approval.",
  )
const approvalFor = (mutation: TaskFileMutation) =>
  leadDigest(canonicalJson(["outer.task-file-approval.v1", mutation]))
const operationAction = (operation: Operation) =>
  operation.kind === "folder_stage"
    ? "stage"
    : operation.kind === "folder_merge"
      ? "merge"
      : "publish"

function ask(personId: string, computerId: string, value: TaskFilePeerRequest) {
  return Effect.gen(function* () {
    const response = yield* askComputerService({
      personId,
      computerId,
      computerName: computerId,
      service: "resource-files-v1",
      name: "resource-file.request",
      value,
      within: Duration.seconds(value.kind === "apply" ? 60 : 15),
      changes: value.kind === "apply",
      what: "Checking an approved Task file",
      cannot: "confirm the Task file operation",
    }).pipe(
      Effect.mapError((cause) =>
        cause.older
          ? unsupported()
          : value.kind === "apply" && cause.reached === "unknown"
            ? fileReview()
            : fileWait(),
      ),
    )
    if ("_tag" in response) return yield* Effect.fail(response)
    return response
  })
}

function apply(
  personId: string,
  holder: string,
  mutation: TaskFileMutation,
  confirm: Confirmation,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const { scope, operation, custodian } = mutation
    const folder = scope.binding.resource
    if (folder.kind !== "folder") return yield* Effect.fail(denied())
    const assertLocal = Effect.gen(function* () {
      const here = yield* fileComputer
      if (
        here !== custodian ||
        (yield* jobFolderCustodian(actor, folder)) !== here
      )
        return yield* Effect.fail(mismatch())
      return here
    })
    const authorize = (action: ResourceFolderAction) =>
      authorizeTaskFileAtCustodian(actor, { mutation, holder, confirm }, action)
    const action = operationAction(operation)
    yield* assertLocal
    yield* authorize(action)
    const context =
      yield* Effect.context<Effect.Services<ReturnType<typeof authorize>>>()
    const result = yield* applyTaskFile(actor, mutation, {
      assertLocal,
      authorize: (requested) =>
        authorize(requested).pipe(Effect.provide(context)),
    })
    yield* assertLocal.pipe(Effect.mapError(fileReview))
    yield* authorize(action).pipe(Effect.mapError(fileReview))
    return result
  })
}

export function confirmTaskFile(
  personId: string,
  fromComputer: string,
  approvalId: string,
) {
  return Effect.gen(function* () {
    const answer = yield* ask(personId, fromComputer, {
      protocol: 1,
      kind: "confirm",
      approvalId,
    })
    if (answer.kind !== "confirmed" || answer.approvalId !== approvalId)
      return yield* Effect.fail(mismatch())
    return yield* Effect.void
  })
}
export function serveTaskFile(
  approvals: FileApprovals,
  { personId, fromComputer, message }: FileCall,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const members = yield* LeadMembers
    if (
      Option.isNone(
        yield* members.keyOf({ owner: actor, computer: fromComputer }),
      )
    )
      return yield* Effect.fail(denied())
    if (message.kind === "support")
      return { protocol: 1, kind: "supported" } satisfies TaskFilePeerReply
    const { approvalId } = message
    if (message.kind === "confirm") {
      const active = approvals.get(approvalId)
      if (
        !active ||
        active.personId !== personId ||
        active.custodian !== fromComputer
      )
        return yield* Effect.fail(denied())
      yield* active.confirm
      if (approvals.get(approvalId) !== active)
        return yield* Effect.fail(denied())
      return {
        protocol: 1,
        kind: "confirmed",
        approvalId,
      } satisfies TaskFilePeerReply
    }
    const { mutation } = message
    if (
      approvalFor(mutation) !== approvalId ||
      mutation.scope.attempt.taskSeat.holderComputer.computerId !== fromComputer
    )
      return yield* Effect.fail(mismatch())
    const verify = confirmTaskFile(personId, fromComputer, approvalId)
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const file = yield* apply(
      personId,
      fromComputer,
      mutation,
      verify.pipe(Effect.provide(context)),
    )
    return {
      protocol: 1,
      kind: "applied",
      approvalId,
      file,
    } satisfies TaskFilePeerReply
  }).pipe(Effect.mapError(fileFailure))
}

function currentPlace(call: ProgramJobCall) {
  return Effect.gen(function* () {
    const row = yield* readAttempt(call.attemptId).pipe(
      Effect.mapError(fileWait),
    )
    if (
      Option.isNone(row) ||
      row.value.taskId !== call.taskId ||
      row.value.endedAt !== null
    )
      return yield* Effect.fail(
        jobFailure("denied", "This Attempt is no longer active."),
      )
    const { placeId, computerId } = row.value
    if (
      !placeId ||
      !computerId ||
      (call.physical.ranIn.placeId !== null &&
        placeId !== call.physical.ranIn.placeId)
    )
      return yield* Effect.fail(
        jobFailure(
          "denied",
          "This Attempt has no confirmed Place for file changes.",
        ),
      )
    return yield* checkedJobTarget({ call, target: { placeId, computerId } })
  })
}

function confirmedFile(
  operation: Operation,
  mode: TaskFileResult["mode"],
  file: TaskFileResult,
) {
  if (
    operation.alias !== file.alias ||
    operation.path !== file.path ||
    mode !== file.mode
  )
    return false
  if (operation.kind === "folder_stage")
    return (
      file.status === "staged" &&
      file.versionId === undefined &&
      file.revision === undefined
    )
  if (file.stageId !== operation.stageId) return false
  return operation.kind === "folder_merge"
    ? file.status === "merged" &&
        !!file.versionId &&
        file.revision === undefined
    : file.status === "published" &&
        file.revision?.mode === "volume" &&
        file.revision.revision === file.stageId &&
        file.versionId === undefined
}

export function mutateProgramFolder(
  approvals: FileApprovals,
  call: ProgramJobCall,
  requested: Operation & { readonly mode?: "versioned" | "volume" },
) {
  return Effect.gen(function* () {
    const { mode: _assertedMode, ...operation } = requested
    const access = yield* programFolderAccess(call, requested)
    const { actor, alias, folder, binding, scope, rulesRevision, mode } = access
    const { personId, taskId } = call
    const action = operationAction(operation)
    if (
      (action === "merge" && mode !== "versioned") ||
      (action === "publish" && mode !== "volume")
    )
      return yield* Effect.fail(denied())
    yield* access.authorize(action)
    const custodian = yield* jobFolderCustodian(actor, folder)
    const holder = yield* fileComputer
    const mutation = yield* Schema.decodeUnknownEffect(TaskFileMutationSchema, {
      onExcessProperty: "error",
    })({
      custodian,
      scope,
      rulesRevision,
      receipt: call.physical,
      operation,
    }).pipe(Effect.mapError(mismatch))
    const approvalId = approvalFor(mutation)
    const place = yield* currentPlace(call)
    const verify = Effect.gen(function* () {
      const seat = yield* currentJobSeat(call)
      if (
        holder !== seat.holderComputer.computerId ||
        canonicalJson(seat) !== canonicalJson(scope.attempt.taskSeat) ||
        canonicalJson(place) !== canonicalJson(yield* currentPlace(call)) ||
        (yield* jobFolderCustodian(actor, folder)) !== custodian
      )
        return yield* Effect.fail(mismatch())
      yield* checkTaskSeat(actor, {
        protocol: 1,
        kind: "task",
        taskId,
        spaceId: binding.spaceId,
        seat,
        executor: custodian,
        rulesRevision,
      })
      yield* access.authorize("stage")
      if (action !== "stage") yield* access.authorize(action)
      if (action === "merge")
        yield* authorizeBoundMerge({ actor, binding, alias, taskId })
      return yield* Effect.void
    })
    yield* verify
    if (custodian !== holder) {
      const supported = yield* ask(personId, custodian, {
        protocol: 1,
        kind: "support",
      })
      if (supported.kind !== "supported")
        return yield* Effect.fail(unsupported())
    }
    const path = alias + "/" + operation.path
    const message =
      action === "stage"
        ? "Stage a private Task change to "
        : action === "merge"
          ? "Merge the staged Task change into "
          : "Publish the staged file to "
    const allowed = yield* call.authorize({
      permission: "edit",
      place,
      pattern: path,
      inputDigest: approvalId,
      message: message + path + "?",
    })
    if (!allowed)
      return yield* Effect.fail(
        jobFailure("denied", "The file change was not approved."),
      )
    yield* verify
    const context = yield* Effect.context<Effect.Services<typeof verify>>()
    const confirm = verify.pipe(Effect.provide(context))
    const file =
      custodian === holder
        ? yield* apply(personId, holder, mutation, confirm)
        : yield* withFileApproval(
            approvals,
            approvalId,
            { personId, custodian, confirm },
            Effect.gen(function* () {
              const response = yield* ask(personId, custodian, {
                protocol: 1,
                kind: "apply",
                approvalId,
                mutation,
              })
              if (
                response.kind !== "applied" ||
                response.approvalId !== approvalId
              )
                return yield* Effect.fail(fileReview())
              return response.file
            }),
          )
    if (!confirmedFile(operation, mode, file))
      return yield* Effect.fail(fileReview())
    yield* verify.pipe(Effect.mapError(fileReview))
    return { ok: true as const, file }
  }).pipe(Effect.mapError(fileFailure))
}
