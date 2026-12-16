import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  ExecutionConfinementRequirementSchema,
  ExecutionNetworkPostureSchema,
  ExecutionEgressPolicyRefSchema,
} from "@outer/gate/contracts/execution-host"
import {
  ExecutionSurfaceAttemptBindingSchema,
  ExecutionSurfaceReservationReceiptSchema,
  ExecutionSurfaceResourceQuantitiesSchema,
} from "@outer/gate/contracts/execution-surface-placement"
import {
  SpaceIdSchema,
  SpaceTimestampSchema,
} from "@outer/gate/contracts/folder-space"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { PlaceIdSchema } from "@outer/gate/contracts/place"
import { PlaceRequirementsSchema } from "@outer/gate/contracts/place-requirements"
import { RuntimePackRequirementProjectionSchema } from "@outer/gate/contracts/runtime-packs"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Schema, Struct } from "effect"
import {
  Digest,
  Id,
  Path,
  Positive,
  SpaceResourceFailureSchema,
  digest,
  sortedUnique,
} from "#space-resources/common.js"
import {
  FolderPublishFileSchema,
  ResolvedFolderFileSchema,
  StagedFolderFileSchema,
} from "#space-resources/files.js"
import { ResourceBindingStampSchema } from "#space-resources/library.js"
import {
  checkToolFiles,
  JobToolProviderRefSchema,
  JobToolWorkloadSchema,
} from "#space-resources/tool-workload.js"

const Place = Schema.Struct({
  computerId: ComputerIdSchema,
  placeId: PlaceIdSchema,
})
export const DeclaredJobPolicySchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.job-policy.v1"),
  rulesRevision: Id,
  confinement: ExecutionConfinementRequirementSchema,
  network: ExecutionNetworkPostureSchema,
  egressPolicy: ExecutionEgressPolicyRefSchema,
  residency: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("unrestricted") }),
    Schema.Struct({
      kind: Schema.Literal("allow"),
      computers: Schema.NonEmptyArray(ComputerIdSchema).check(
        Schema.makeFilter(sortedUnique),
      ),
    }),
  ]),
  resources: ExecutionSurfaceResourceQuantitiesSchema,
})
export type DeclaredJobPolicy = Schema.Schema.Type<
  typeof DeclaredJobPolicySchema
>
export function jobPolicyDigestV1(policy: DeclaredJobPolicy) {
  return digest("outer.job-policy.v1", policy)
}

const Require = Schema.Struct({
  ...Struct.omit(PlaceRequirementsSchema.fields, ["computerId"]),
  runtimePacks: Schema.optionalKey(
    Schema.NonEmptyArray(
      Schema.Struct(
        Struct.omit(RuntimePackRequirementProjectionSchema.fields, ["usage"]),
      ),
    ).check(
      Schema.isMaxLength(256),
      Schema.makeFilter((packs) =>
        sortedUnique(
          packs.map(({ packId, entrypoint }) => packId + "\0" + entrypoint),
        ),
      ),
    ),
  ),
  accelerator: Schema.optional(
    Schema.Struct({
      kind: Schema.Literal("gpu"),
      device: Id,
      minimumMemoryBytes: Schema.optional(Positive),
    }),
  ),
})
const CommandWorkload = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("command"),
    argv: Schema.NonEmptyArray(
      Schema.String.check(
        Schema.makeFilter((arg) =>
          arg.includes("\0") ? "Invalid argument." : undefined,
        ),
      ),
    ).check(
      Schema.makeFilter((argv) =>
        argv[0].trim() === argv[0] &&
        argv[0] !== "" &&
        argv[0] !== "." &&
        argv[0] !== ".." &&
        !/[\\/]/u.test(argv[0])
          ? undefined
          : "Expected an executable name within the Place.",
      ),
    ),
  }),
])
const commandJob = Schema.Struct({
  schemaVersion: Schema.Literal("outer.job-requirements.v2"),
  operationId: Id,
  spaceId: SpaceIdSchema,
  bindings: Schema.Array(ResourceBindingStampSchema),
  workload: CommandWorkload,
  inputs: Schema.Record(Path, ResolvedFolderFileSchema),
  outputs: Schema.Record(Path, FolderPublishFileSchema),
  require: Require,
  prefer: Schema.Struct({
    accelerator: Schema.optional(Schema.Literal("gpu")),
  }),
  placement: Schema.Union([
    Schema.Struct({ kind: Schema.Literal("automatic") }),
    Schema.Struct({ kind: Schema.Literal("pinned"), place: Place }),
  ]),
  policy: DeclaredJobPolicySchema,
  policyDigest: Digest,
})
const toolBinding = Schema.Struct({
  ...ResourceBindingStampSchema.fields,
  resource: JobToolProviderRefSchema,
})
const jobRequirements = Schema.Struct({
  ...commandJob.fields,
  bindings: Schema.Array(
    Schema.Union([ResourceBindingStampSchema, toolBinding]),
  ),
  workload: Schema.Union([...CommandWorkload.members, JobToolWorkloadSchema]),
})

function validateJob(job: typeof jobRequirements.Type) {
  if (job.policyDigest !== jobPolicyDigestV1(job.policy))
    return "Job policy digest mismatch."
  const { accelerator, devices } = job.require
  if (accelerator && !devices?.includes(accelerator.device))
    return "Required GPU must also appear in devices."
  if (
    job.placement.kind === "pinned" &&
    job.policy.residency.kind === "allow" &&
    !job.policy.residency.computers.includes(job.placement.place.computerId)
  )
    return "Pinned Place violates residency."
  const inputs = new Set(Object.keys(job.inputs))
  const outputs = new Set(Object.keys(job.outputs))
  const paths = new Set([...inputs, ...outputs])
  if (
    paths.size !== inputs.size + outputs.size ||
    [...paths].some((path) => {
      const parts = path.split("/")
      parts.pop()
      while (parts.length) {
        if (paths.has(parts.join("/"))) return true
        parts.pop()
      }
      return false
    })
  )
    return "Workspace file paths must be disjoint."
  const stamps = job.bindings.map((binding) => canonicalJson(binding.resource))
  if (
    sortedUnique(stamps) ||
    job.bindings.some((binding) => binding.spaceId !== job.spaceId)
  )
    return "Expected one ordered binding per resource in this Space."
  const provider =
    job.workload.kind === "tool" ? job.workload.provider : undefined
  const refs = [
    ...Object.values(job.inputs).map((input) => input.file.folder),
    ...Object.values(job.outputs).map((output) => output.folder),
    ...(provider ? [provider] : []),
  ]
  const bound = new Set(stamps)
  if (refs.some((ref) => !bound.has(canonicalJson(ref))))
    return "Missing input or output binding."
  if (job.workload.kind === "tool") {
    if (new Set(refs.map((ref) => canonicalJson(ref))).size !== bound.size)
      return "Unreferenced tool binding."
    return checkToolFiles(job.workload.input, inputs, outputs)
  }
  if (job.bindings.some((stamp) => stamp.resource.kind !== "folder"))
    return "A command only binds Folders."
  return undefined
}
export const DeclaredJobRequirementsSchema = jobRequirements.check(
  Schema.makeFilter(validateJob),
)
export type DeclaredJobRequirements = Schema.Schema.Type<
  typeof DeclaredJobRequirementsSchema
>

const jobIdentity = {
  principal: OwnerPrincipalRefSchema,
  spaceId: SpaceIdSchema,
  attempt: ExecutionSurfaceAttemptBindingSchema,
  executor: Place,
}
const requestSchema = Schema.Struct({
  ...jobIdentity,
  job: DeclaredJobRequirementsSchema,
})
function validateJobRequest(request: typeof requestSchema.Type) {
  const { job, executor } = request
  if (
    request.attempt.operationRef.operationId !== job.operationId ||
    request.spaceId !== job.spaceId
  )
    return "Job identity mismatch."
  if (
    job.placement.kind === "pinned" &&
    canonicalJson(job.placement.place) !== canonicalJson(executor)
  )
    return "Executor differs from the pinned Place."
  if (
    job.policy.residency.kind === "allow" &&
    !job.policy.residency.computers.includes(executor.computerId)
  )
    return "Executor violates residency."
  return undefined
}
export const DeclaredJobRequestSchema = requestSchema.check(
  Schema.makeFilter(validateJobRequest),
)
export const DeclaredCommandJobRequestSchema = Schema.Struct({
  ...jobIdentity,
  job: commandJob.check(Schema.makeFilter(validateJob)),
}).check(Schema.makeFilter(validateJobRequest))
export type DeclaredJobRequest = Schema.Schema.Type<
  typeof DeclaredJobRequestSchema
>
export function jobRequestDigestV1(request: DeclaredJobRequest) {
  return digest("outer.job-request.v1", request)
}
export function jobOutputCommitIdV1(requestDigest: string, key: string) {
  return digest("outer.job-output.v1", { requestDigest, key })
}

const outcome = Schema.Union([
  Schema.Struct({
    state: Schema.Literals(["admitted", "running"]),
    independent: Schema.Boolean,
  }),
  Schema.Struct({ state: Schema.Literals(["cancel_pending", "canceled"]) }),
  Schema.Struct({
    state: Schema.Literal("completed"),
    outputs: Schema.Record(Path, StagedFolderFileSchema),
  }),
  Schema.Struct({
    state: Schema.Literal("failed"),
    error: SpaceResourceFailureSchema,
  }),
  Schema.Struct({ state: Schema.Literal("needs_review"), reason: Id }),
])
const receiptKey = { ...jobIdentity, receiptId: Id, requestDigest: Digest }
export const DeclaredJobReceiptSchema = Schema.Struct({
  schemaVersion: Schema.Literal("outer.job-receipt.v1"),
  ...receiptKey,
  reservationId: ExecutionSurfaceReservationReceiptSchema.fields.reservationId,
  revision: Positive,
  observedAt: SpaceTimestampSchema,
  outcome,
}).check(
  Schema.makeFilter((receipt) => {
    if (receipt.outcome.state !== "completed") return undefined
    return Object.values(receipt.outcome.outputs).every(
      (stage) =>
        stage.computerId === receipt.executor.computerId &&
        stage.scope.kind === "task" &&
        stage.scope.binding.spaceId === receipt.spaceId &&
        canonicalJson(stage.scope.principal) ===
          canonicalJson(receipt.principal) &&
        canonicalJson(stage.scope.attempt) === canonicalJson(receipt.attempt),
    )
      ? undefined
      : "Output belongs to another job."
  }),
)
export type DeclaredJobReceipt = Schema.Schema.Type<
  typeof DeclaredJobReceiptSchema
>

// A successor lookup needs separate seat verification by the receiving authority.
export const JobReceiptLookupSchema = Schema.Union([
  Schema.Struct({ ...receiptKey, kind: Schema.Literal("origin") }),
  Schema.Struct({
    ...receiptKey,
    kind: Schema.Literal("successor"),
    currentSeat: ExecutionSurfaceAttemptBindingSchema.fields.taskSeat,
    handoffId: Id,
  }).check(
    Schema.makeFilter(({ attempt, currentSeat }) =>
      currentSeat.epoch > attempt.taskSeat.epoch &&
      currentSeat.seatId === attempt.taskSeat.seatId &&
      canonicalJson(currentSeat.object) ===
        canonicalJson(attempt.taskSeat.object)
        ? undefined
        : "A handoff requires a newer epoch of the same Task seat.",
    ),
  ),
])
export type JobReceiptLookup = Schema.Schema.Type<typeof JobReceiptLookupSchema>
