import type { ComputerId } from "@outer/gate/contracts/computer-identity"
import {
  DeclaredJobReceiptSchema,
  DeclaredJobRequestSchema,
  FolderCommitStatusSchema,
  FolderStageHandoffSchema,
  JobReceiptLookupSchema,
  jobOutputCommitIdV1,
  jobRequestDigestV1,
  type DeclaredJobReceipt,
  type DeclaredJobRequest,
  type JobReceiptLookup,
  type SpaceResourceFailure,
  type StagedFolderFile,
} from "@outer/gate/contracts/space-resources"
import { canonicalJson } from "@outer/utils/canonical-json"
import type {
  DeclaredJobExecutor,
  ResourceFileTransfer,
  ResourceFolderProvider,
} from "@outer/services/space-resources"
import {
  type ExecutionSurfaceOffer,
  type ExecutionSurfaceReservationReceipt,
  ExecutionSurfaceReservationReceiptSchema,
  ExecutionSurfaceOfferSchema,
} from "@outer/gate/contracts/execution-surface-placement"
import { Effect, Result, Schema } from "effect"

type Check<A, R = never> = Effect.Effect<A, SpaceResourceFailure, R>
type Recovery<R> = {
  readonly worker: Pick<DeclaredJobExecutor, "lookup">
  readonly transfer: ResourceFileTransfer
  readonly authorize: (input: {
    request: DeclaredJobRequest
    lookup: JobReceiptLookup
    action: "lookup" | "transfer" | "commit"
    output?: StagedFolderFile
    receipt?: DeclaredJobReceipt
  }) => Check<void, R>
  readonly custodian: (
    output: StagedFolderFile,
  ) => Check<{ computerId: ComputerId; folder: ResourceFolderProvider }, R>
}

const mismatch = (): SpaceResourceFailure => ({
  _tag: "SpaceResourceFailure",
  code: "identity_mismatch",
  next: "stop",
  message:
    "The worker reply does not match this job, its original authority or its output target.",
})
const exact = <S extends Schema.Decoder<unknown>>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(schema, { onExcessProperty: "error" })(value).pipe(
    Effect.mapError(mismatch),
  )

function matchingReceipt(
  request: DeclaredJobRequest,
  receipt: DeclaredJobReceipt | JobReceiptLookup,
) {
  return (
    receipt.requestDigest === jobRequestDigestV1(request) &&
    receipt.spaceId === request.spaceId &&
    canonicalJson(receipt.principal) === canonicalJson(request.principal) &&
    canonicalJson(receipt.attempt) === canonicalJson(request.attempt) &&
    canonicalJson(receipt.executor) === canonicalJson(request.executor)
  )
}

export function recoverJobOutput<R>(
  host: Recovery<R>,
  input: {
    readonly request: DeclaredJobRequest
    readonly lookup: JobReceiptLookup
    readonly reservationId: DeclaredJobReceipt["reservationId"]
    readonly key: string
    readonly previous?: DeclaredJobReceipt
    readonly stageVolume?: boolean
  },
) {
  return Effect.gen(function* () {
    const request = yield* exact(DeclaredJobRequestSchema, input.request)
    const lookup = yield* exact(JobReceiptLookupSchema, input.lookup)
    const { key } = input
    if (
      !matchingReceipt(request, lookup) ||
      !Object.hasOwn(request.job.outputs, key)
    )
      return yield* Effect.fail(mismatch())
    yield* host.authorize({ request, lookup, action: "lookup" })
    const receipt = yield* exact(
      DeclaredJobReceiptSchema,
      yield* host.worker.lookup(lookup),
    )
    if (
      !matchingReceipt(request, receipt) ||
      receipt.receiptId !== lookup.receiptId ||
      receipt.reservationId !== input.reservationId
    )
      return yield* Effect.fail(mismatch())
    if (input.previous) {
      const prior = yield* exact(DeclaredJobReceiptSchema, input.previous)
      if (
        !matchingReceipt(request, prior) ||
        prior.receiptId !== receipt.receiptId ||
        prior.reservationId !== receipt.reservationId ||
        prior.revision > receipt.revision ||
        (prior.revision === receipt.revision &&
          canonicalJson(prior) !== canonicalJson(receipt)) ||
        (prior.outcome.state === "cancel_pending" &&
          receipt.outcome.state !== "canceled" &&
          receipt.outcome.state !== "cancel_pending" &&
          receipt.outcome.state !== "needs_review") ||
        (prior.outcome.state === "running" &&
          receipt.outcome.state === "admitted") ||
        (!["admitted", "running", "cancel_pending"].includes(
          prior.outcome.state,
        ) &&
          canonicalJson(prior.outcome) !== canonicalJson(receipt.outcome))
      )
        return yield* Effect.fail(mismatch())
    }
    if (receipt.outcome.state !== "completed") return { receipt }
    const { outputs } = receipt.outcome
    if (Object.keys(outputs).length !== Object.keys(request.job.outputs).length)
      return yield* Effect.fail(mismatch())
    for (const [name, stage] of Object.entries(outputs)) {
      if (
        !Object.hasOwn(request.job.outputs, name) ||
        canonicalJson(stage.target) !==
          canonicalJson(request.job.outputs[name]) ||
        stage.scope.kind !== "task"
      )
        return yield* Effect.fail(mismatch())
      const binding = stage.scope.binding
      if (
        !request.job.bindings.some(
          (b) => canonicalJson(b) === canonicalJson(binding),
        )
      )
        return yield* Effect.fail(mismatch())
    }
    const output = outputs[key]!
    const commitId = jobOutputCommitIdV1(receipt.requestDigest, key)
    const { scope } = output
    yield* host.authorize({
      request,
      lookup,
      action: "transfer",
      receipt,
      output,
    })
    const { computerId, folder } = yield* host.custodian(output)
    const stageOnly = input.stageVolume && folder.mode === "volume"
    const decision = yield* folder
      .getCommit(scope, commitId)
      .pipe(Effect.result)
    if (Result.isFailure(decision)) {
      if (stageOnly && decision.failure.code === "conflict")
        return { receipt, commitId, retained: true as const }
      return yield* Effect.fail(decision.failure)
    }
    const status = yield* exact(FolderCommitStatusSchema, decision.success)
    const expected = folder.mode === "versioned" ? "task_change" : "published"
    if (
      ["task_change", "published"].includes(status.kind) &&
      status.kind !== expected
    )
      return yield* Effect.fail(mismatch())
    if (status.kind !== "absent") return { receipt, commitId, status }
    let staged = output
    if (stageOnly || output.computerId !== computerId) {
      const transferId = "output-" + commitId
      if (output.computerId !== computerId)
        yield* host.transfer.transfer({
          schemaVersion: "outer.folder-transfer.v1",
          transferId,
          scope,
          source: output.computerId,
          destination: computerId,
          object: output,
          range: { offset: 0, length: output.bytes },
          traffic: "bulk",
        })
      const handoff = yield* exact(
        FolderStageHandoffSchema,
        yield* host.transfer.acceptStage(scope, transferId, output),
      )
      if (
        handoff.transferId !== transferId ||
        canonicalJson(handoff.source) !== canonicalJson(output) ||
        handoff.accepted.computerId !== computerId
      )
        return yield* Effect.fail(mismatch())
      staged = handoff.accepted
    }
    if (stageOnly) return { receipt, commitId, accepted: staged }
    yield* host.authorize({
      request,
      lookup,
      action: "commit",
      receipt,
      output: staged,
    })
    const result = yield* exact(
      FolderCommitStatusSchema,
      yield* folder.commit(scope, { commitId, staged }),
    )
    if (result.kind !== expected) return yield* Effect.fail(mismatch())
    return { receipt, commitId, status: result }
  })
}

export function validateJobReservation(input: {
  readonly request: DeclaredJobRequest
  readonly reservation: ExecutionSurfaceReservationReceipt
  readonly offer: ExecutionSurfaceOffer
}) {
  return Effect.gen(function* () {
    const request = yield* exact(DeclaredJobRequestSchema, input.request)
    const reservation = yield* exact(
      ExecutionSurfaceReservationReceiptSchema,
      input.reservation,
    )
    const offer = yield* exact(ExecutionSurfaceOfferSchema, input.offer)
    const attempt = request.attempt
    if (
      reservation.bindingContentAddress !== attempt.bindingContentAddress ||
      canonicalJson(reservation.operationRef) !==
        canonicalJson(attempt.operationRef) ||
      canonicalJson(reservation.taskSeat) !== canonicalJson(attempt.taskSeat) ||
      canonicalJson(reservation.resources) !==
        canonicalJson(request.job.policy.resources) ||
      reservation.offer.targetComputer.computerId !==
        request.executor.computerId ||
      offer.profile.place.placeId !== request.executor.placeId ||
      offer.targetComputer.computerId !== request.executor.computerId ||
      reservation.offer.payloadSha256 !== offer.payloadSha256 ||
      reservation.offer.generation !== offer.generation ||
      reservation.offer.offerId !== offer.offerId
    )
      return yield* Effect.fail(mismatch())
    return { reservation, offer }
  })
}
