import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import { jobFolderCustodian } from "#outer/folders/job-folder-custody"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { LEAD_WRITE_SCHEMA } from "@outer/gate/contracts/lead"
import { checkTaskSeat, handoffKey } from "#outer/spaces/resource-seat"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import {
  type DeclaredJobRequest,
  type JobReceiptLookup,
  jobRequestDigestV1,
} from "@outer/gate/contracts/space-resources"
import {
  canonicalJson,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import { Clock, Effect } from "effect"
import { LeadClients, LeadSigner } from "#outer/lead/lead-client"
import {
  hiddenResource,
  resourceFailure,
  resourceRevision,
  taskResourceGuide,
} from "#outer/spaces/resource-authority"

type Seat = DeclaredJobRequest["attempt"]["taskSeat"]
type Action = "lookup" | "cancel" | "transfer" | "commit"
type JobScope = {
  readonly actor: ContextIdentityRef
  readonly request: DeclaredJobRequest
}
type Handoff = JobScope & {
  readonly currentSeat: Seat
  readonly receiptId: string
  readonly action: Action
}
const same = (a: CanonicalJsonInput, b: CanonicalJsonInput) =>
  canonicalJson(a) === canonicalJson(b)
const denied = () =>
  resourceFailure("denied", "This computer cannot act for this Task receipt.")
const unavailable = () =>
  resourceFailure(
    "unavailable",
    "Wait for the current Task holder and Space permissions to be confirmed by the lead.",
  )
const stale = () =>
  resourceFailure(
    "stale_revision",
    "The Task holder, Space rules or Folder permissions changed. Reconcile this job before continuing.",
  )

function receiptKey(request: DeclaredJobRequest, receiptId: string) {
  const { principal, spaceId, attempt, executor } = request
  return {
    principal,
    spaceId,
    attempt,
    executor,
    receiptId,
    requestDigest: jobRequestDigestV1(request),
  }
}

function handoff(input: Handoff) {
  const { request, currentSeat, receiptId, action } = input
  const identity = {
    domain: "outer.job-handoff.v1",
    principal: request.principal,
    spaceId: request.spaceId,
    receiptId,
    requestDigest: jobRequestDigestV1(request),
    attempt: resourceRevision(request.attempt),
    executor: request.executor,
    currentSeat: resourceRevision(currentSeat),
  }
  const record = { ...identity, action }
  const id = resourceRevision(identity)
  const key = handoffKey(
    currentSeat.holderComputer.computerId,
    resourceRevision(record),
  )
  return { id, key, record }
}

function checkScope({ actor, request }: JobScope) {
  return Effect.gen(function* () {
    if (!ownerPrincipalRefsEqual(actor, request.principal))
      return yield* Effect.fail(hiddenResource())
    const { job, spaceId } = request
    const view = yield* taskResourceGuide(actor, spaceId)
    if (view.revision !== job.policy.rulesRevision)
      return yield* Effect.fail(stale())
    for (const stamp of job.bindings) {
      if (stamp.resource.kind !== "folder") continue
      const binding = view.bindings.find((entry) => same(entry.stamp, stamp))
      if (!binding) return yield* Effect.fail(stale())
      if (
        Object.values(job.inputs).some((source) =>
          same(source.file.folder, stamp.resource),
        ) &&
        !binding.actions.includes("read")
      )
        return yield* Effect.fail(denied())
      if (
        Object.values(job.outputs).some((target) =>
          same(target.folder, stamp.resource),
        ) &&
        !binding.actions.includes("stage")
      )
        return yield* Effect.fail(denied())
    }
    return undefined
  })
}

type ProbeScope = Pick<DeclaredJobRequest, "attempt" | "spaceId" | "executor">

function verifySeat(
  { actor, request }: JobScope,
  seat: Seat,
  required?: ReturnType<typeof handoff>,
) {
  return checkTaskSeat(actor, {
    protocol: 1,
    kind: "task",
    taskId: request.attempt.operationRef.taskId,
    spaceId: request.spaceId,
    seat,
    executor: request.executor.computerId,
    rulesRevision: request.job.policy.rulesRevision,
    ...(required ? { handoffDigest: resourceRevision(required.record) } : {}),
  })
}

export function verifyJobProbeAuthority(
  input: ProbeScope & {
    readonly actor: ContextIdentityRef
    readonly fromComputer: string
  },
) {
  return Effect.gen(function* () {
    const { actor, attempt, spaceId, executor, fromComputer } = input
    const clients = yield* LeadClients
    if (
      fromComputer !== attempt.taskSeat.holderComputer.computerId ||
      (yield* clients.computer.pipe(Effect.mapError(unavailable))) !==
        executor.computerId
    )
      return yield* Effect.fail(denied())
    const { revision } = yield* taskResourceGuide(actor, spaceId)
    return yield* checkTaskSeat(actor, {
      protocol: 1,
      kind: "task",
      taskId: attempt.operationRef.taskId,
      spaceId,
      seat: attempt.taskSeat,
      executor: executor.computerId,
      rulesRevision: revision,
    })
  })
}

export function verifyJobWorkerAuthority(
  input: JobScope & { readonly fromComputer: string },
) {
  return Effect.gen(function* () {
    if (input.fromComputer !== input.request.executor.computerId)
      return yield* Effect.fail(denied())
    yield* checkScope(input)
    yield* verifySeat(input, input.request.attempt.taskSeat)
    return undefined
  })
}

export function verifyJobReceiptAuthority(
  input: JobScope & {
    readonly lookup: JobReceiptLookup
    readonly custodian?: {
      readonly folderId: SpaceFolderId
      readonly outputKey: string
    }
    readonly fromComputer: string
    readonly action: Action
  },
) {
  return Effect.gen(function* () {
    const { request, lookup, fromComputer, action } = input
    const identity = receiptKey(request, lookup.receiptId)
    const seat =
      lookup.kind === "successor"
        ? lookup.currentSeat
        : request.attempt.taskSeat
    const required =
      lookup.kind === "successor"
        ? handoff({
            ...input,
            currentSeat: seat,
            receiptId: lookup.receiptId,
            action,
          })
        : undefined
    if (input.custodian) {
      const target = request.job.outputs[input.custodian.outputKey]
      if (
        action !== "transfer" ||
        !target ||
        target.folder.id !== input.custodian.folderId ||
        (yield* jobFolderCustodian(input.actor, target.folder)) !== fromComputer
      )
        return yield* Effect.fail(denied())
    } else if (fromComputer !== seat.holderComputer.computerId)
      return yield* Effect.fail(denied())
    if (
      !same(
        lookup,
        lookup.kind === "origin"
          ? { ...identity, kind: "origin" }
          : {
              ...identity,
              kind: "successor",
              currentSeat: seat,
              handoffId: lookup.handoffId,
            },
      ) ||
      (lookup.kind === "successor" &&
        (lookup.handoffId !== required?.id ||
          seat.epoch <= request.attempt.taskSeat.epoch ||
          !same(seat.object, request.attempt.taskSeat.object) ||
          seat.seatId !== request.attempt.taskSeat.seatId))
    )
      return yield* Effect.fail(denied())
    yield* checkScope(input)
    yield* verifySeat(input, seat, required)
    return undefined
  })
}

export function verifyJobResumeAuthority(
  input: JobScope & {
    readonly currentSeat: Seat
    readonly fromComputer: string
  },
) {
  return Effect.gen(function* () {
    const { request, currentSeat, fromComputer } = input
    const original = request.attempt.taskSeat
    if (
      fromComputer !== currentSeat.holderComputer.computerId ||
      currentSeat.epoch <= original.epoch ||
      !same(currentSeat.object, original.object) ||
      currentSeat.seatId !== original.seatId
    )
      return yield* Effect.fail(denied())
    yield* checkScope(input)
    return yield* verifySeat(input, currentSeat)
  })
}

export function recordJobReceiptHandoff(input: Handoff) {
  return Effect.gen(function* () {
    const { request, actor, currentSeat, receiptId } = input
    const clients = yield* LeadClients
    const here = yield* clients.computer.pipe(Effect.mapError(unavailable))
    yield* verifyJobResumeAuthority({ ...input, fromComputer: here })
    const { id, key, record } = handoff(input)
    const write = yield* (yield* LeadSigner)
      .write({
        schema: LEAD_WRITE_SCHEMA,
        author: here,
        owner: actor,
        key,
        expected: null,
        value: record,
        content: [],
        writtenAt: new Date(yield* Clock.currentTimeMillis).toISOString(),
      })
      .pipe(Effect.mapError(unavailable))
    const answer = yield* clients
      .of(actor)
      .write({ write })
      .pipe(Effect.mapError(unavailable))
    if (answer.outcome !== "written" && answer.reason !== "version_moved")
      return yield* Effect.fail(unavailable())
    const lookup: JobReceiptLookup = {
      ...receiptKey(request, receiptId),
      kind: "successor",
      currentSeat,
      handoffId: id,
    }
    yield* verifyJobReceiptAuthority({ ...input, lookup, fromComputer: here })
    return lookup
  })
}
