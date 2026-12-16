import { byteCount } from "@outermachines/volume"
import type { SpaceFolderVersionRef } from "@outer/gate/contracts/space-folders"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { PhysicalExecutionReceipt } from "@outer/gate/contracts/execution-host"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  jobRequestDigestV1,
  jobOutputCommitIdV1,
  SpaceResourceFailureSchema,
  ResourceBindingStampSchema,
  type DeclaredJobRequest,
  type JobReceiptLookup,
  type FolderCallScope,
  type LibraryFolderRef,
  type StagedFolderFile,
  type FolderTransferRequest,
} from "@outer/gate/contracts/space-resources"
import type { JobFolderPeerRequest } from "@outer/gate/contracts/space-resources/folder-peer"
import {
  VOLUME_CHUNK_BYTES,
  VOLUME_PROVIDER,
} from "@outer/gate/contracts/volume"
import type {
  ResourceFolderAction,
  TaskResourceAdmission,
} from "@outer/services/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Option, Schema } from "effect"
import { jobFailure } from "#outer/execution-host/declared-job-store"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadMembers } from "#outer/lead/lead-members"
import { jobFolderCustodian } from "#outer/folders/job-folder-custody"
import {
  resourceAccess,
  authorizeBoundMerge,
} from "#outer/spaces/resource-access"
export type JobFilesInput = {
  readonly actor: ContextIdentityRef
  readonly request: DeclaredJobRequest
  readonly aliases: Readonly<Record<string, string>>
  readonly receipt: PhysicalExecutionReceipt
  readonly taskActions: readonly ResourceFolderAction[]
  readonly placeActions: readonly ResourceFolderAction[]
  readonly lookup?: JobReceiptLookup
  readonly fromComputer?: string
}
export type JobFileCall = Pick<JobFilesInput, "actor" | "request"> & {
  readonly evidence: JobFolderPeerRequest["evidence"]
}
type Recovery = NonNullable<TaskResourceAdmission["recovery"]>
type JobFileValue =
  | DeclaredJobRequest
  | FolderCallScope
  | StagedFolderFile
  | StagedFolderFile["target"]
  | FolderTransferRequest
  | DeclaredJobRequest["job"]["bindings"][number]["resource"]
  | SpaceFolderVersionRef
  | (Omit<JobFolderPeerRequest["evidence"], "receipt"> & {
      receipt: PhysicalExecutionReceipt | null
    })
export const sameFileValue = (a: JobFileValue, b: JobFileValue) =>
  canonicalJson(a) === canonicalJson(b)
export const fileIdentityFailure = (message: string) =>
  jobFailure("identity_mismatch", message)
export const fileMismatch = () =>
  jobFailure(
    "identity_mismatch",
    "The file, Task, receipt or operation does not match this job.",
  )
export const fileWait = () =>
  jobFailure(
    "unavailable",
    "The authenticated Folder or its durable storage is temporarily unavailable.",
  )
export const fileConflict = () =>
  jobFailure(
    "conflict",
    "The output’s target changed. The private candidate is retained for review.",
  )
export const fileReview = () =>
  jobFailure(
    "needs_review",
    "Check this output’s durable status before trying to publish it again.",
  )
export const fileFailure = (error: unknown) =>
  Schema.is(SpaceResourceFailureSchema)(error) ? error : fileWait()
export const fileComputer = Effect.flatMap(
  LeadClients,
  (clients) => clients.computer,
).pipe(Effect.mapError(fileWait))

export function jobFileGrant(
  input: JobFileCall,
  folder: LibraryFolderRef,
  fromComputer: string,
  recovery?: Omit<Recovery, "fromComputer" | "request">,
) {
  return Effect.gen(function* () {
    const { actor, request, evidence } = input
    const { taskId } = request.attempt.operationRef
    const alias = Object.hasOwn(evidence.aliases, folder.id)
      ? evidence.aliases[folder.id]
      : undefined
    const binding = request.job.bindings.find((b) =>
      sameFileValue(b.resource, folder),
    )
    if (
      !alias ||
      !Schema.is(ResourceBindingStampSchema)(binding) ||
      !ownerPrincipalRefsEqual(actor, request.principal) ||
      !ownerPrincipalRefsEqual(actor, folder.owner)
    )
      return yield* Effect.fail(
        fileIdentityFailure(
          "The job principal or its scoped Folder alias changed.",
        ),
      )
    const scope = {
      kind: "task",
      principal: request.principal,
      operationId: request.job.operationId,
      attempt: request.attempt,
      binding,
    } satisfies Extract<FolderCallScope, { kind: "task" }>
    const admission: TaskResourceAdmission = {
      ...evidence,
      scope,
      workspace: "private_staging",
      ...(recovery
        ? { recovery: { ...recovery, request, fromComputer } }
        : { worker: { request, fromComputer } }),
    }
    const verify = Effect.gen(function* () {
      const members = yield* LeadMembers
      if (
        Option.isNone(
          yield* members.keyOf({ owner: actor, computer: fromComputer }),
        )
      )
        return yield* Effect.fail(
          fileIdentityFailure(
            "The current computer is no longer confirmed by this Folder owner.",
          ),
        )
      return yield* Effect.void
    }).pipe(Effect.mapError(fileFailure))
    const authorize = (action: ResourceFolderAction) =>
      Effect.gen(function* () {
        yield* verify
        const granted = yield* resourceAccess.authorize({
          actor,
          binding,
          alias,
          action,
          admission,
        })
        if (!sameFileValue(folder, granted))
          return yield* Effect.fail(
            fileIdentityFailure(
              "The alias no longer grants the registered Folder.",
            ),
          )
        if (action === "merge")
          yield* authorizeBoundMerge({ actor, binding, alias, taskId })
        return granted
      })
    const custodian = jobFolderCustodian(actor, folder)
    const assertLocal = Effect.gen(function* () {
      const here = yield* fileComputer
      if ((yield* custodian) !== here) return yield* Effect.fail(fileWait())
      return here
    })
    return {
      actor,
      binding,
      admission,
      taskId,
      scope,
      alias,
      folder,
      authorize,
      custodian,
      assertLocal,
    }
  })
}

export function jobOutput(
  input: JobFileCall,
  key: string,
  fromComputer: string,
  recovery?: Omit<Recovery, "fromComputer" | "request">,
) {
  return Effect.gen(function* () {
    const { request } = input
    const { job } = request
    const target = Object.hasOwn(job.outputs, key)
      ? job.outputs[key]
      : undefined
    if (!target)
      return yield* Effect.fail(
        fileIdentityFailure("The job does not declare this output."),
      )
    const mode =
      target.folder.providerId === VOLUME_PROVIDER
        ? ("volume" as const)
        : ("versioned" as const)
    if (
      target.expected.kind === "revision" &&
      target.expected.value.mode !== mode
    )
      return yield* Effect.fail(
        fileIdentityFailure(
          "The expected file revision uses a different Folder provider.",
        ),
      )
    const grant = yield* jobFileGrant(
      input,
      target.folder,
      fromComputer,
      recovery,
    )
    const requestDigest = jobRequestDigestV1(request)
    const commitId = jobOutputCommitIdV1(requestDigest, key)
    const worker = request.executor.computerId
    const transferId = "output-" + commitId
    const identify = (source: StagedFolderFile) =>
      Effect.gen(function* () {
        if (
          source.stageId !== commitId ||
          source.computerId !== worker ||
          source.integrity.kind !== "verified_ranges" ||
          source.integrity.chunkBytes !== VOLUME_CHUNK_BYTES ||
          byteCount(source.bytes) >
            byteCount(job.policy.resources.storageBytes) ||
          !sameFileValue(source.scope, grant.scope) ||
          !sameFileValue(source.target, target)
        )
          return yield* Effect.fail(
            fileIdentityFailure(
              "The stage does not belong to this worker, Task, target or declared size.",
            ),
          )
        return {
          commitId,
          bytes: source.bytes,
          manifestDigest: source.integrity.manifestDigest,
        }
      })
    const transfer = (
      source: StagedFolderFile,
      destination: string,
    ): FolderTransferRequest => ({
      schemaVersion: "outer.folder-transfer.v1",
      transferId,
      scope: grant.scope,
      source: worker,
      destination,
      object: source,
      range: { offset: 0, length: source.bytes },
      traffic: "bulk",
    })
    return {
      ...grant,
      target,
      mode,
      commitId,
      requestDigest,
      worker,
      key,
      transferId,
      identify,
      transfer,
    }
  })
}
export type JobOutput = Effect.Success<ReturnType<typeof jobOutput>>

export type CustodyOutput = Pick<
  JobOutput,
  | "actor"
  | "taskId"
  | "folder"
  | "target"
  | "alias"
  | "commitId"
  | "requestDigest"
  | "mode"
  | "key"
  | "authorize"
  | "assertLocal"
  | "identify"
>
