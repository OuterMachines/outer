import type { ProgramFolder } from "#outer/execution-host/program-folders"
import { checkTaskSeat } from "#outer/spaces/resource-seat"
import type { RunnerPlaceListResult } from "@outer/services/sandbox/runner"
import { LeadClients } from "#outer/lead/lead-client"
import type {
  DeclaredJobRequest,
  LibraryFolderRef,
  ResourceBindingStamp,
  SpaceResourceFailure,
  TaskFileMutation,
} from "@outer/gate/contracts/space-resources"
import {
  verifyJobReceiptAuthority,
  verifyJobWorkerAuthority,
} from "#outer/spaces/job-receipt-authority"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import {
  type PhysicalExecutionReceipt,
  executionReceiptSatisfies,
} from "@outer/gate/contracts/execution-host"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type {
  SpaceResourceAuthority,
  ResourceFolderAction,
  TaskResourceAdmission,
} from "@outer/services/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { eq } from "drizzle-orm"
import { Effect, Option, Schema } from "effect"
import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { readAttempt } from "#outer/execution-core/rows"
import { taskRows } from "#outer/execution-core/task-row-schema"
import { SpaceFolderRepository } from "#outer/folders/repository"
import {
  hiddenResource,
  resourceFailure,
  resourceView,
  taskResourceGuide,
} from "#outer/spaces/resource-authority"

const denied = () =>
  resourceFailure(
    "denied",
    "This operation is outside the admitted Folder permissions.",
  )
const unavailable = () =>
  resourceFailure(
    "unavailable",
    "The committed Folder or its authority is unavailable.",
  )

function isolated(receipt: PhysicalExecutionReceipt) {
  return (
    receipt.confinementClass !== "unconfined" &&
    receipt.claims.filesystem === "profile_enforced" &&
    receipt.claims.process !== "ambient" &&
    receipt.custody === "validator_constructed"
  )
}

function taskStatus(
  actor: ContextIdentityRef,
  taskId: string,
  rootId: string,
  spaceId: string,
) {
  return Effect.gen(function* () {
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({
        person: taskRows.personId,
        space: taskRows.spaceId,
        root: taskRows.rootId,
        status: taskRows.status,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(Effect.mapError(unavailable))
    if (
      row &&
      (row.person !== actor.contextIdentityId ||
        row.space !== spaceId ||
        row.root !== rootId ||
        row.status === "stopped" ||
        row.status === "crashed" ||
        row.status === "failed" ||
        row.status === "canceled")
    )
      return yield* Effect.fail(denied())
    return row?.status
  })
}

function currentAttempt(
  taskId: string,
  attemptId: string,
  status: string | undefined,
) {
  return Effect.gen(function* () {
    if (status !== "running") return yield* Effect.fail(denied())
    const attempt = yield* readAttempt(attemptId).pipe(
      Effect.mapError(unavailable),
    )
    if (
      Option.isNone(attempt) ||
      attempt.value.taskId !== taskId ||
      attempt.value.endedAt !== null
    )
      return yield* Effect.fail(denied())
    return yield* Effect.void
  })
}

function folderPermitsReceipt(
  actor: ContextIdentityRef,
  resource: LibraryFolderRef,
  mode: "versioned" | "volume" | undefined,
  receipt: PhysicalExecutionReceipt,
) {
  return Effect.gen(function* () {
    if (mode === "volume") return true
    const folder = yield* (yield* SpaceFolderRepository)
      .get(actor, resource.id)
      .pipe(Effect.mapError(unavailable))
    return (
      !folder.boundaryRequirement ||
      executionReceiptSatisfies({
        receipt,
        requirement: folder.boundaryRequirement,
      })
    )
  })
}

export function programFolderDescriptors(input: {
  readonly actor: ContextIdentityRef
  readonly spaceId: string
  readonly rootId: string
  readonly taskId: string
  readonly attemptId: string
  readonly physical: PhysicalExecutionReceipt
  readonly sessionKey: string
  readonly seat: DeclaredJobRequest["attempt"]["taskSeat"]
  readonly commandPlanning: boolean
}) {
  return Effect.gen(function* () {
    const {
      actor,
      taskId,
      rootId,
      spaceId,
      seat,
      physical,
      attemptId,
      sessionKey,
    } = input
    if (
      !isolated(physical) ||
      !sessionKey.startsWith(`harness-session:${taskId}:`)
    )
      return yield* Effect.fail(denied())
    const guide = yield* taskResourceGuide(actor, spaceId)
    const folders: ProgramFolder[] = []
    const rows: NonNullable<RunnerPlaceListResult["resources"]>[number][] = []
    for (const { stamp, mode, alias, actions, ceiling } of guide.bindings) {
      const { resource } = stamp
      if (
        resource.kind !== "folder" ||
        !ownerPrincipalRefsEqual(resource.owner, actor) ||
        !(yield* folderPermitsReceipt(actor, resource, mode, physical).pipe(
          Effect.orElseSucceed(() => false),
        ))
      )
        continue
      const permitted = input.commandPlanning
        ? actions
        : actions.filter((a) => a === "list" || a === "read")
      if (permitted.length) {
        const row: NonNullable<RunnerPlaceListResult["resources"]>[number] = {
          alias,
          mode,
          actions: permitted,
          ceiling: input.commandPlanning ? ceiling : "read_only",
        }
        rows.push(row)
        folders.push({ ...row, resource })
      }
    }
    const view = { rows, folders, revision: guide.revision }
    if (!rows.length) return view
    yield* checkTaskSeat(actor, {
      protocol: 1,
      kind: "task",
      taskId,
      spaceId: yield* Schema.decodeUnknownEffect(SpaceIdSchema)(spaceId).pipe(
        Effect.mapError(denied),
      ),
      seat,
      executor: seat.holderComputer.computerId,
      rulesRevision: guide.revision,
    })
    const status = yield* taskStatus(actor, taskId, rootId, spaceId)
    yield* currentAttempt(taskId, attemptId, status)
    return view
  })
}

function checkAttempt(
  actor: ContextIdentityRef,
  admission: TaskResourceAdmission,
  action: ResourceFolderAction,
  proof?: FileProof,
) {
  return Effect.gen(function* () {
    const { receipt, scope } = admission
    const { taskId, rootId, attemptId } = scope.attempt.operationRef
    if (
      !ownerPrincipalRefsEqual(scope.principal, actor) ||
      !ownerPrincipalRefsEqual(scope.binding.resource.owner, actor) ||
      scope.operationId !== scope.attempt.operationRef.operationId ||
      !!(admission.worker && admission.recovery) ||
      receipt.executionIdentity.identityClass !== "task" ||
      receipt.executionIdentity.taskId !== taskId ||
      (admission.sessionKey !== undefined &&
        (!!admission.worker ||
          !!admission.recovery ||
          !admission.sessionKey.startsWith(`harness-session:${taskId}:`))) ||
      receipt.executionIdentity.attemptId !==
        (admission.sessionKey ?? attemptId)
    )
      return yield* Effect.fail(denied())
    if (admission.workspace !== "private_staging" || !isolated(receipt))
      return yield* Effect.fail(
        resourceFailure(
          "unsupported",
          "The Place must isolate native tools, processes and staged files.",
        ),
      )
    const status = yield* taskStatus(
      actor,
      taskId,
      rootId,
      scope.binding.spaceId,
    )
    if (proof) {
      if (
        admission.worker ||
        admission.recovery ||
        admission.scope !== proof.mutation.scope
      )
        return yield* Effect.fail(denied())
      return yield* Effect.void
    }
    const delegated = admission.worker ?? admission.recovery
    if (delegated) {
      const { request } = delegated
      const resource = canonicalJson(scope.binding.resource)
      const { job } = request
      if (
        request.spaceId !== scope.binding.spaceId ||
        request.executor.placeId !== receipt.ranIn.placeId ||
        !executionReceiptSatisfies({
          receipt,
          requirement: job.policy.confinement,
        }) ||
        receipt.network?.posture !== job.policy.network ||
        canonicalJson(request.attempt) !== canonicalJson(scope.attempt) ||
        !job.bindings.some(
          (binding) => canonicalJson(binding) === canonicalJson(scope.binding),
        )
      )
        return yield* Effect.fail(denied())
      if (action === "list" || action === "read") {
        if (
          !admission.worker ||
          !Object.values(job.inputs).some(
            (input) => canonicalJson(input.file.folder) === resource,
          )
        )
          return yield* Effect.fail(denied())
      } else if (
        !Object.entries(job.outputs).some(
          ([key, file]) =>
            canonicalJson(file.folder) === resource &&
            (!admission.recovery?.custodian ||
              admission.recovery.custodian.outputKey === key),
        ) ||
        (action !== "stage" && admission.recovery?.action !== "commit")
      )
        return yield* Effect.fail(denied())
      if (admission.recovery)
        return yield* verifyJobReceiptAuthority({
          actor,
          ...admission.recovery,
        })
      if (admission.worker)
        return yield* verifyJobWorkerAuthority({ actor, ...admission.worker })
    }
    return yield* currentAttempt(taskId, attemptId, status)
  })
}

type AuthorityServices =
  | Effect.Services<ReturnType<typeof resourceView>>
  | Effect.Services<ReturnType<typeof checkAttempt>>
  | SqliteGatewayDatabase
function authorizeFolder(
  {
    actor,
    binding,
    alias,
    action,
    admission,
  }: Parameters<SpaceResourceAuthority<AuthorityServices>["authorize"]>[0],
  proof?: FileProof,
) {
  return Effect.gen(function* () {
    const view = yield* resourceView(actor, binding.spaceId)
    if (proof && proof.mutation.rulesRevision !== view.revision)
      return yield* Effect.fail(denied())
    const match = view.bindings.find((item) => item.alias === alias)
    if (!match || match.stamp.resource.kind !== "folder")
      return yield* Effect.fail(hiddenResource())
    if (canonicalJson(match.stamp) !== canonicalJson(binding))
      return yield* Effect.fail(
        resourceFailure(
          "stale_revision",
          "The Folder binding changed. Refresh the Space.",
        ),
      )
    if (!match.actions.includes(action)) return yield* Effect.fail(denied())
    if ("scope" in admission) {
      if (
        canonicalJson(admission.scope.binding) !== canonicalJson(binding) ||
        !admission.taskActions.includes(action) ||
        !admission.placeActions.includes(action)
      )
        return yield* Effect.fail(denied())
      yield* checkAttempt(actor, admission, action, proof)
      if (
        !(yield* folderPermitsReceipt(
          actor,
          match.stamp.resource,
          match.mode,
          admission.receipt,
        ))
      )
        return yield* Effect.fail(denied())
    } else if (action !== "read" && action !== "list")
      return yield* Effect.fail(denied())
    return match.stamp.resource
  })
}
export const resourceAccess: SpaceResourceAuthority<AuthorityServices> = {
  authorize: authorizeFolder,
}

type FileProof = {
  readonly holder: string
  readonly mutation:
    | TaskFileMutation
    | (Omit<TaskFileMutation, "operation"> & {
        readonly operation: {
          readonly kind: "folder_read"
          readonly alias: string
          readonly path: string
        }
      })
  readonly confirm: Effect.Effect<void, SpaceResourceFailure>
}

export function authorizeTaskFileAtCustodian(
  actor: ContextIdentityRef,
  proof: FileProof,
  action: ResourceFolderAction,
) {
  return Effect.gen(function* () {
    const { mutation, holder, confirm } = proof
    const { operation, receipt, scope, custodian, rulesRevision } = mutation
    const { binding, attempt } = scope
    const seat = attempt.taskSeat
    const { taskId } = attempt.operationRef
    if (
      receipt.executionIdentity.identityClass !== "task" ||
      holder !== seat.holderComputer.computerId ||
      !(
        (action === "read" && operation.kind === "folder_read") ||
        (action === "stage" && operation.kind !== "folder_read") ||
        (action === "merge" && operation.kind === "folder_merge") ||
        (action === "publish" && operation.kind === "folder_publish")
      )
    )
      return yield* Effect.fail(denied())
    const access = yield* authorizeFolder(
      {
        actor,
        binding,
        alias: operation.alias,
        action,
        admission: {
          sessionKey: receipt.executionIdentity.attemptId,
          scope,
          taskActions: [action],
          placeActions: [action],
          receipt,
          workspace: "private_staging",
        },
      },
      proof,
    )
    yield* checkTaskSeat(actor, {
      protocol: 1,
      kind: "task",
      taskId,
      spaceId: binding.spaceId,
      seat,
      executor: custodian,
      rulesRevision,
    })
    yield* confirm
    return access
  })
}

type PrivateOutput = {
  readonly actor: ContextIdentityRef
  readonly binding: ResourceBindingStamp
  readonly alias: string
  readonly admission: TaskResourceAdmission
  readonly outputKey: string
}

const privateJobOutput = Symbol("private-job-output")
export type PrivateJobOutputAdmission = { readonly [privateJobOutput]: true }
const privateOutputs = new WeakMap<PrivateJobOutputAdmission, string>()

function privateOutputIdentity({
  actor,
  binding,
  alias,
  admission,
  outputKey,
}: PrivateOutput) {
  return canonicalJson([actor, binding, alias, admission, outputKey])
}

export function admitPrivateJobOutput(input: PrivateOutput) {
  return Effect.gen(function* () {
    const { actor, binding, alias, admission, outputKey } = input
    const worker = admission.worker
    const output = worker?.request.job.outputs[outputKey]
    if (
      !worker ||
      !output ||
      !Object.hasOwn(worker.request.job.outputs, outputKey) ||
      canonicalJson(output.folder) !== canonicalJson(binding.resource)
    )
      return yield* Effect.fail(denied())
    const here = yield* (yield* LeadClients).computer.pipe(
      Effect.mapError(unavailable),
    )
    if (worker.fromComputer !== here) return yield* Effect.fail(denied())
    const identity = privateOutputIdentity(input)
    yield* resourceAccess.authorize({
      actor,
      binding,
      alias,
      action: "stage",
      admission,
    })
    const ticket: PrivateJobOutputAdmission = Object.freeze({
      [privateJobOutput]: true as const,
    })
    privateOutputs.set(ticket, identity)
    return ticket
  })
}

export function consumePrivateJobOutput(
  ticket: PrivateJobOutputAdmission,
  input: PrivateOutput,
) {
  return Effect.suspend(() => {
    const identity = privateOutputs.get(ticket)
    privateOutputs.delete(ticket)
    if (
      !identity ||
      input.binding.resource.kind !== "folder" ||
      identity !== privateOutputIdentity(input)
    )
      return Effect.fail(denied())
    return Effect.succeed(input.binding.resource)
  })
}

export function authorizeBoundMerge(input: {
  readonly actor: ContextIdentityRef
  readonly binding: ResourceBindingStamp
  readonly alias: string
  readonly taskId: string
}) {
  return Effect.gen(function* () {
    const { actor, binding, alias, taskId } = input
    const row = yield* (yield* SqliteGatewayDatabase).db
      .select({
        person: taskRows.personId,
        space: taskRows.spaceId,
        status: taskRows.status,
      })
      .from(taskRows)
      .where(eq(taskRows.taskId, taskId))
      .get()
      .pipe(Effect.mapError(unavailable))
    if (
      row?.person !== actor.contextIdentityId ||
      row.space !== binding.spaceId ||
      row.status === "canceled" ||
      row.status === "failed" ||
      row.status === "crashed" ||
      row.status === "stopped"
    )
      return yield* Effect.fail(denied())
    const view = yield* taskResourceGuide(actor, binding.spaceId)
    const held = view.bindings.find((item) => item.alias === alias)
    if (!held || held.stamp.resource.kind !== "folder")
      return yield* Effect.fail(hiddenResource())
    if (canonicalJson(held.stamp) !== canonicalJson(binding))
      return yield* Effect.fail(
        resourceFailure(
          "stale_revision",
          "The proposed merge refers to an earlier Folder grant or binding. Review it again.",
        ),
      )
    if (
      held.mode !== "versioned" ||
      held.ceiling !== "read_write" ||
      !held.actions.includes("merge") ||
      !held.actions.includes("stage")
    )
      return yield* Effect.fail(denied())
    return held.stamp.resource
  })
}
