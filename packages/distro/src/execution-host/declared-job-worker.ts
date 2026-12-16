import { retireInterruptedJobDirectory } from "#outer/execution-host/declared-job-directory"
import { declaredJobExecution } from "#outer/execution-host/declared-job-profile"
import {
  declaredJobRoom,
  jobAllocation,
} from "#outer/execution-host/declared-job-capacity"
import {
  jobGpuAvailable,
  jobPlaceRequirements,
} from "#outer/execution-host/job-gpu"
import { packsOffered } from "#outer/execution-host/runtime-pack-offer"
import { releaseUnreported } from "#outer/folders/job-files"
import { personRef } from "@outer/gate/contracts/context-identity"
import { leadDigest } from "@outer/gate/contracts/lead"
import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts/execution-surface-placement"
import type {
  DeclaredJobReceipt,
  DeclaredJobRequest,
  SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import {
  DeclaredJobPeerRequestSchema,
  type DeclaredJobPeerRequest,
  type DeclaredJobPeerReply,
} from "@outer/gate/contracts/space-resources/job-peer"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { canonicalJson } from "@outer/utils/canonical-json"
import { localPlaceHub } from "@outer/services/host-process"
import { and, eq, gt, like } from "drizzle-orm"
import { outerExecutionSurfaceReservations as reservations } from "#outer/database/execution-host-schema"
import {
  Clock,
  Deferred,
  Effect,
  Result,
  Schema,
  type Scope,
  Semaphore,
} from "effect"
import {
  advanceWorker,
  executeDeclaredJob,
  type JobPrivateOutput,
} from "#outer/execution-host/declared-job-execution"
import type { JobCall } from "#outer/execution-host/declared-job-peer"
import { noJobPlace } from "#outer/execution-host/declared-job-plan"
import { validateJobReservation } from "#outer/execution-host/declared-job-recovery"
import {
  findJob,
  findWorkerAssignment,
  jobFailure,
  jobTaskStatus,
  jobStopRequested,
  jobLookup,
  originalJob,
  rememberJob,
  type RecordedJob,
} from "#outer/execution-host/declared-job-store"
import { spaceVmSizeAttemptCapacity } from "#outer/execution-host/space-vm-size"
import {
  activeAttemptSlots,
  SurfacePlacementRepository,
} from "#outer/execution-host/surface-placement-repository"
import { ExecutionSurfaceSelectionService } from "#outer/execution-host/surface-selection-service"
import { TaskPlaceAuthority } from "#outer/execution-host/task-place"
import { checkedWorker } from "#outer/execution-host/declared-job-place"
import { TaskPlaces } from "#outer/execution-host/task-places-service"
import { fileFailure } from "#outer/folders/job-file-identity"
import {
  verifyJobProbeAuthority,
  verifyJobResumeAuthority,
  verifyJobWorkerAuthority,
  verifyJobReceiptAuthority,
} from "#outer/spaces/job-receipt-authority"

import {
  resolveJobTool,
  verifyToolProbe,
  workerTool,
} from "#outer/execution-host/declared-tool-catalog"
import { programCommandPlan } from "#outer/task/invocation/runtime/program-command"

type Probe = Extract<
  DeclaredJobPeerRequest,
  { kind: "probe" | "capacity" | "tool_probe" }
>
type Admission = Extract<DeclaredJobPeerRequest, { kind: "admit" }>
type Active = Map<string, Deferred.Deferred<void>>
const mismatch = () =>
  jobFailure(
    "identity_mismatch",
    "The job does not match the admitted worker, source, seat or requirements.",
  )
const protocol = "outer.declared-job.v1"
const instant = Clock.currentTimeMillis.pipe(
  Effect.map((now) => new Date(now).toISOString()),
)
const interruption = () =>
  jobFailure(
    "needs_review",
    "The worker stopped before confirming this command’s outcome. Review its effects before running it again.",
  )

function offerJob({ personId, fromComputer }: JobCall, probe: Probe) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const { spaceId, placeId, attempt } = probe
    const computerId = yield* (yield* TaskPlaceAuthority).localComputerId
    const executor = { computerId, placeId }
    const checked = verifyJobProbeAuthority({
      actor,
      fromComputer,
      spaceId,
      attempt,
      executor,
    })
    yield* checked
    const {
      placement,
      vmSize,
      checked: place,
    } = yield* checkedWorker(actor, spaceId, executor)
    const { taskId, rootId } = attempt.operationRef
    const selection = yield* ExecutionSurfaceSelectionService
    const { runtimePackRequirementPlan: plan } = attempt
    const { runtimePacks = [], accelerator } = probe.require
    const requirements = jobPlaceRequirements(probe.require)
    if (
      !selection.prepareTask ||
      !plan ||
      (accelerator && !probe.require.devices?.includes(accelerator.device)) ||
      canonicalJson(plan.requirements) !== canonicalJson(runtimePacks) ||
      canonicalJson(plan.placeRequirements ?? {}) !==
        canonicalJson(requirements)
    )
      return yield* Effect.fail(noJobPlace())
    const requestedAt = yield* instant
    const selected = yield* selection.prepareTask({
      placement,
      requestedAt,
      runtimePackRequirementPlan: plan,
      taskRef: { taskId, rootId },
    })
    if (
      !selected ||
      selected.offer.profile.place.placeId !== placeId ||
      selected.offer.targetComputer.computerId !== computerId ||
      !packsOffered(selected.offer, runtimePacks)
    )
      return yield* Effect.fail(noJobPlace())
    const { profile, capacity } = selected.offer
    const execution = declaredJobExecution(profile, runtimePacks.length)
    if (!execution) return yield* Effect.fail(noJobPlace())
    if (probe.kind === "tool_probe") {
      const resolved = yield* resolveJobTool(
        { personId, taskId, spaceId },
        probe.tool,
      )
      if (
        execution !== "host" ||
        place.attachment?.toolServersOff?.some(
          (id) =>
            id === resolved.server.serverId || id === resolved.worker.serverId,
        ) ||
        !verifyToolProbe(resolved, probe, computerId, fromComputer)
      )
        return yield* Effect.fail(noJobPlace())
    }
    const sized = spaceVmSizeAttemptCapacity({
      vmSize,
      confinementClass: profile.confinementClass,
      placeCapabilities: profile.placeCapabilities,
    })
    const resources = jobAllocation(
      selected.offer,
      sized,
      probe.kind !== "probe" ? probe.resources : undefined,
    )
    if (!resources) return yield* Effect.fail(noJobPlace())
    const database = yield* SqliteGatewayDatabase
    const slots = resources.concurrentAttempts
    const hostRoom = yield* declaredJobRoom(
      database,
      selected.offer,
      resources,
      requestedAt,
    )
    const inUse = yield* activeAttemptSlots({
      database,
      host: executor,
      at: requestedAt,
    })
    const availableSlots =
      capacity.attempts === null
        ? hostRoom
        : Math.max(
            0,
            Math.min(hostRoom, Math.floor((capacity.attempts - inUse) / slots)),
          )
    if (availableSlots === 0) return yield* Effect.fail(noJobPlace())
    const status =
      probe.kind === "tool_probe"
        ? "present"
        : execution === "disposable"
          ? "unknown"
          : runtimePacks.some((pack) => pack.entrypoint === probe.executable)
            ? "present"
            : yield* (yield* TaskPlaces).lookupExecutable({
                taskId,
                placeId,
                computerId,
                name: probe.executable,
                worker: {
                  spaceId,
                  personId,
                  holder: fromComputer,
                  discoveryScope: leadDigest(
                    canonicalJson([
                      spaceId,
                      personId,
                      taskId,
                      executor,
                      attempt.taskSeat,
                      plan.requirements,
                      plan.placeRequirements ?? {},
                    ]),
                  ),
                },
              })
    yield* checked
    const current = yield* checkedWorker(actor, spaceId, executor)
    const gpu = yield* jobGpuAvailable(
      current.checked,
      accelerator,
      selected.offer,
    )
    if (accelerator && !gpu) return yield* Effect.fail(noJobPlace())
    return {
      schemaVersion: protocol,
      kind: "offer",
      executable: status,
      availableSlots,
      accelerator: gpu,
      resources,
    } satisfies DeclaredJobPeerReply
  }).pipe(Effect.mapError(fileFailure))
}

function reply(record: RecordedJob) {
  return Effect.gen(function* () {
    if (!record.receipt) return yield* Effect.fail(mismatch())
    const result: DeclaredJobPeerReply = record.physical
      ? {
          schemaVersion: protocol,
          kind: "receipt",
          receipt: record.receipt,
          evidence: { ...record.access, receipt: record.physical },
        }
      : { schemaVersion: protocol, kind: "receipt", receipt: record.receipt }
    return result
  })
}

function unfinished(record: RecordedJob) {
  const state = record.receipt?.outcome.state
  return (
    state === "running" || state === "admitted" || state === "cancel_pending"
  )
}

function releaseAfterRetirement(
  scope: Scope.Scope,
  retire: Effect.Effect<boolean>,
  release: Effect.Effect<void>,
) {
  return retire.pipe(
    Effect.delay("5 seconds"),
    Effect.repeat({ while: (stopped) => !stopped }),
    Effect.andThen(release),
    Effect.interruptible,
    Effect.forkIn(scope),
    Effect.asVoid,
  )
}

function runWorker(input: {
  scope: Scope.Scope
  record: RecordedJob
  reservation: ExecutionSurfaceReservationReceipt
  cancel: Deferred.Deferred<void>
  active: Active
}) {
  return Effect.gen(function* () {
    const { record, reservation, cancel, active } = input
    const lookup = jobLookup(record.request)
    const remaining =
      Date.parse(reservation.expiresAt) - (yield* Clock.currentTimeMillis)
    const pending: JobPrivateOutput = { stages: new Map(), lifetime: {} }
    const finish = (error: SpaceResourceFailure) =>
      Effect.gen(function* () {
        const latest = yield* originalJob("worker", lookup)
        if (!unfinished(latest)) return yield* Effect.void
        const state = latest.receipt?.outcome
        const uncertain =
          pending.lifetime.retire !== undefined ||
          error.code === "needs_review" ||
          (error.code === "interrupted" &&
            state?.state === "running" &&
            state.independent &&
            !pending.commandResult)
        yield* advanceWorker(
          latest,
          pending.lifetime.retire
            ? {
                state: "needs_review",
                reason:
                  "The worker could not confirm that the private Place stopped.",
              }
            : latest.canceled
              ? { state: "canceled" }
              : uncertain
                ? {
                    state: "needs_review",
                    reason:
                      record.request.job.workload.kind === "tool" &&
                      error.code === "interrupted"
                        ? error.message.slice(0, 256)
                        : interruption().message,
                  }
                : { state: "failed", error },
          undefined,
          latest.canceled || uncertain ? undefined : pending.commandResult,
        )
        if (pending.binding)
          for (const [key, stage] of pending.stages)
            yield* releaseUnreported(pending.binding, key, stage).pipe(
              Effect.ignore,
            )
        return yield* Effect.void
      })
    const ended = Effect.gen(function* () {
      while (true) {
        yield* Effect.sleep(800)
        const status = yield* jobTaskStatus(
          lookup.attempt.operationRef.taskId,
          lookup.spaceId,
        )
        if (status !== "ended" && !(yield* jobStopRequested(lookup))) continue
        const latest = yield* originalJob("worker", lookup)
        if (unfinished(latest) && !latest.canceled)
          yield* advanceWorker(latest, { state: "cancel_pending" })
        return yield* Effect.fail(
          jobFailure(
            "canceled",
            status === "ended"
              ? "The job’s Task ended."
              : "The Task stopped this job.",
          ),
        )
      }
    })
    const selection = yield* ExecutionSurfaceSelectionService
    const release = (selection.release?.(reservation) ?? Effect.void).pipe(
      Effect.ignore,
    )
    yield* executeDeclaredJob(record, reservation, pending).pipe(
      Effect.raceFirst(
        Deferred.await(cancel).pipe(
          Effect.andThen(
            Effect.fail(jobFailure("canceled", "The Task canceled this job.")),
          ),
        ),
      ),
      Effect.raceFirst(ended),
      Effect.timeout(Math.max(1, remaining)),
      Effect.interruptible,
      Effect.ensuring(
        Effect.suspend(() =>
          pending.lifetime.retire
            ? releaseAfterRetirement(
                input.scope,
                pending.lifetime.retire,
                release,
              )
            : release,
        ),
      ),
      Effect.catch((error) =>
        finish(error._tag === "SpaceResourceFailure" ? error : interruption()),
      ),
      Effect.onExit((exit) =>
        exit._tag === "Failure"
          ? finish(interruption()).pipe(Effect.ignore)
          : Effect.void,
      ),
      Effect.ensuring(Effect.sync(() => active.delete(lookup.receiptId))),
    )
  }).pipe(
    Effect.catchCause(() =>
      Effect.logWarning(
        "A declared job needs reconciliation against its original receipt.",
      ),
    ),
  )
}

function recordAdmission(
  { request, access }: Pick<Admission, "request" | "access">,
  outcome: DeclaredJobReceipt["outcome"],
  reservationId = "declared-job:" + request.attempt.operationRef.operationHash,
) {
  return Effect.gen(function* () {
    const { kind: _kind, ...identity } = jobLookup(request)
    const receipt: DeclaredJobReceipt = {
      ...identity,
      schemaVersion: "outer.job-receipt.v1",
      revision: 1,
      reservationId,
      observedAt: yield* instant,
      outcome,
    }
    return yield* rememberJob({ side: "worker", request, access, receipt })
  })
}

function reserveAdmission(
  request: DeclaredJobRequest,
  actor: ReturnType<typeof personRef>,
  check: ReturnType<typeof verifyJobWorkerAuthority>,
) {
  return Effect.gen(function* () {
    const { attempt, executor, spaceId, job } = request
    const { taskId } = attempt.operationRef
    const { runtimePackRequirementPlan } = attempt
    if (!runtimePackRequirementPlan) return yield* Effect.fail(mismatch())
    if ((yield* jobTaskStatus(taskId, spaceId)) === "ended")
      return yield* Effect.fail(
        jobFailure("canceled", "The job’s Task already ended."),
      )
    const { placement } = yield* checkedWorker(actor, spaceId, executor)
    const selection = yield* ExecutionSurfaceSelectionService
    const selected = yield* selection
      .reserve({
        job: request,
        placement,
        requestedAt: yield* instant,
        operationRef: attempt.operationRef,
        runtimePackRequirementPlan,
      })
      .pipe(Effect.mapError(noJobPlace))
    if (selected.kind !== "reserved") return yield* Effect.fail(noJobPlace())
    const { selectedOffer, passedOver: _passed, ...reservation } = selected
    const release = selection.release?.(reservation) ?? Effect.void
    yield* Effect.gen(function* () {
      const packs = job.require.runtimePacks ?? []
      if (
        !declaredJobExecution(selectedOffer.profile, packs.length) ||
        !packsOffered(selectedOffer, packs)
      )
        return yield* Effect.fail(noJobPlace())
      if (job.require.accelerator) {
        const fresh = yield* checkedWorker(actor, spaceId, executor)
        if (
          !(yield* jobGpuAvailable(
            fresh.checked,
            job.require.accelerator,
            selectedOffer,
          ))
        )
          return yield* Effect.fail(noJobPlace())
      }
      yield* validateJobReservation({
        request,
        reservation,
        offer: selectedOffer,
      })
      return yield* check
    }).pipe(Effect.onError(() => release.pipe(Effect.ignore)))
    return { reservation, release }
  })
}

function receiveJob(
  state: { scope: Scope.Scope; active: Active },
  call: JobCall,
  admission: Admission,
) {
  return Effect.gen(function* () {
    const { request, access } = admission
    const { attempt, spaceId, job } = request
    const { personId, fromComputer } = call
    const actor = personRef(personId)
    if (
      fromComputer !== attempt.taskSeat.holderComputer.computerId ||
      !attempt.runtimePackRequirementPlan
    )
      return yield* Effect.fail(mismatch())
    const { runtimePacks = [] } = job.require
    const required = jobPlaceRequirements(job.require)
    if (
      canonicalJson(attempt.runtimePackRequirementPlan.requirements) !==
        canonicalJson(runtimePacks) ||
      new Set(runtimePacks.map((pack) => pack.entrypoint)).size !==
        runtimePacks.length ||
      canonicalJson(
        attempt.runtimePackRequirementPlan.placeRequirements ?? {},
      ) !== canonicalJson(required)
    )
      return yield* Effect.fail(mismatch())
    const check = verifyJobWorkerAuthority({
      actor,
      request,
      fromComputer: yield* (yield* TaskPlaceAuthority).localComputerId,
    })
    yield* check
    if (job.workload.kind === "tool") {
      yield* workerTool(request, access.aliases)
      const plan = yield* programCommandPlan({
        tool: job.workload.tool,
        catalogFingerprint: job.workload.catalogFingerprint,
        require: job.require,
      })
      if (
        !plan ||
        canonicalJson(plan) !==
          canonicalJson(attempt.runtimePackRequirementPlan)
      )
        return yield* Effect.fail(mismatch())
    }
    const lookup = jobLookup(request)
    const { taskId, operationId } = attempt.operationRef
    const existing = yield* findJob({
      side: "worker",
      principal: request.principal,
      spaceId,
      taskId,
      identity: { operationId },
    })
    if (existing) {
      if (canonicalJson(existing.access) !== canonicalJson(access))
        return yield* Effect.fail(mismatch())
      return yield* reply(yield* originalJob("worker", lookup))
    }
    const held = yield* Effect.result(reserveAdmission(request, actor, check))
    if (Result.isFailure(held)) {
      const error = fileFailure(held.failure)
      return yield* reply(
        yield* recordAdmission(admission, { state: "failed", error }),
      )
    }
    const { reservation, release } = held.success
    const record = yield* recordAdmission(
      admission,
      {
        state: "admitted",
        independent: false,
      },
      reservation.reservationId,
    ).pipe(Effect.onError(() => release.pipe(Effect.ignore)))
    if (record.fresh) {
      const cancel = yield* Deferred.make<void>()
      state.active.set(lookup.receiptId, cancel)
      yield* runWorker({
        scope: state.scope,
        record,
        reservation,
        cancel,
        active: state.active,
      }).pipe(Effect.forkIn(state.scope))
    }
    return yield* reply(record)
  }).pipe(Effect.uninterruptible)
}

export const releaseInterruptedJobs = Effect.gen(function* () {
  const { db } = yield* SqliteGatewayDatabase
  const computerId = yield* (yield* TaskPlaceAuthority).localComputerId
  const repository = yield* SurfacePlacementRepository
  const scope = yield* Effect.scope
  let after: string | undefined
  for (;;) {
    const jobs = yield* db
      .select({
        reservationId: reservations.reservationId,
        requestContentAddress: reservations.requestContentAddress,
      })
      .from(reservations)
      .where(
        and(
          eq(reservations.targetComputerId, computerId),
          eq(reservations.status, "active"),
          like(reservations.reservationId, "declared-job:%"),
          after === undefined
            ? undefined
            : gt(reservations.reservationId, after),
        ),
      )
      .orderBy(reservations.reservationId)
      .limit(64)
      .all()
    for (const job of jobs) {
      yield* retireInterruptedJobDirectory(job.reservationId)
      const retire = localPlaceHub.pipe(
        Effect.flatMap((hub) => hub.retireJob(job.reservationId)),
        Effect.orElseSucceed(() => false),
      )
      const release = Effect.gen(function* () {
        const releasedAt = new Date(
          yield* Clock.currentTimeMillis,
        ).toISOString()
        yield* repository.release({ ...job, releasedAt })
      })
      if (yield* retire) yield* release
      else
        yield* releaseAfterRetirement(
          scope,
          retire,
          release.pipe(Effect.ignore),
        )
      after = job.reservationId
    }
    if (jobs.length < 64) return
  }
})

export function makeJobWorker(scope: Scope.Scope) {
  const active: Active = new Map()
  const gate = Semaphore.makeUnsafe(1)
  return (call: JobCall) =>
    Effect.gen(function* () {
      const { personId, fromComputer } = call
      const message = yield* Schema.decodeUnknownEffect(
        DeclaredJobPeerRequestSchema,
        { onExcessProperty: "error" },
      )(call.message).pipe(Effect.mapError(mismatch))
      if (
        !call.toolService &&
        (message.kind === "tool_probe" ||
          (message.kind === "admit" &&
            message.request.job.workload.kind === "tool"))
      )
        return yield* Effect.fail(mismatch())
      if (
        message.kind === "probe" ||
        message.kind === "capacity" ||
        message.kind === "tool_probe"
      )
        return yield* offerJob(call, message)
      if (message.kind === "admit")
        return yield* gate.withPermits(1)(
          receiveJob({ scope, active }, call, message),
        )
      if (message.kind === "assignment") {
        const { currentSeat, spaceId, receiptId } = message
        const taskId = currentSeat.object.objectId
        const record = yield* findWorkerAssignment({
          taskId,
          spaceId,
          receiptId,
        })
        if (!record || jobLookup(record.request).receiptId !== receiptId)
          return yield* Effect.fail(mismatch())
        const { request, access } = record
        if (
          request.executor.computerId !==
          (yield* (yield* TaskPlaceAuthority).localComputerId)
        )
          return yield* Effect.fail(mismatch())
        yield* verifyJobResumeAuthority({
          actor: personRef(personId),
          request,
          currentSeat,
          fromComputer,
        })
        if (request.job.workload.kind === "tool") {
          if (!call.toolService) return yield* Effect.fail(mismatch())
          yield* workerTool(request, access.aliases)
        }
        return {
          schemaVersion: protocol,
          kind: "assignment",
          request,
          access,
        } as const
      }
      const { lookup } = message
      const action = message.kind === "result" ? "lookup" : message.kind
      const prior = yield* originalJob("worker", lookup).pipe(
        Effect.catchIf(
          (error) => error.code === "not_found" && message.kind !== "result",
          () => originalJob("holder", lookup),
        ),
      )
      if (
        prior.side === "holder" &&
        (!prior.startEntry ||
          prior.receipt ||
          prior.request.executor.computerId !==
            (yield* (yield* TaskPlaceAuthority).localComputerId))
      )
        return yield* Effect.fail(mismatch())
      const actor = personRef(personId)
      yield* verifyJobReceiptAuthority({
        actor,
        request: prior.request,
        fromComputer,
        lookup,
        action,
      })
      if (prior.request.job.workload.kind === "tool") {
        if (!call.toolService) return yield* Effect.fail(mismatch())
        if (action !== "cancel")
          yield* workerTool(prior.request, prior.access.aliases)
      }
      if (message.kind === "result") {
        const { receipt, commandResult, physical } = prior
        if (
          !receipt ||
          receipt.revision !== message.revision ||
          (receipt.outcome.state !== "completed" &&
            receipt.outcome.state !== "failed") ||
          (commandResult && !physical)
        )
          return yield* Effect.fail(mismatch())
        const identity = {
          schemaVersion: protocol,
          kind: "result",
          receiptId: lookup.receiptId,
          requestDigest: lookup.requestDigest,
          revision: receipt.revision,
        } as const
        return commandResult ? { ...identity, result: commandResult } : identity
      }
      return yield* gate.withPermits(1)(
        Effect.gen(function* () {
          const record =
            prior.side === "holder"
              ? yield* recordAdmission(prior, {
                  state: "needs_review",
                  reason:
                    "The worker could not confirm admission. Review this receipt before running the command again.",
                })
              : yield* originalJob("worker", lookup)
          if (!unfinished(record)) return yield* reply(record)
          const cancel = active.get(lookup.receiptId)
          if (!cancel) {
            const examined = yield* advanceWorker(record, {
              state: "needs_review",
              reason: interruption().message,
            })
            return yield* reply(examined)
          }
          if (action !== "cancel" || record.canceled)
            return yield* reply(record)
          const stopping = yield* advanceWorker(record, {
            state: "cancel_pending",
          })
          yield* Deferred.succeed(cancel, undefined)
          return yield* reply(stopping)
        }).pipe(Effect.uninterruptible),
      )
    }).pipe(Effect.mapError(fileFailure))
}
