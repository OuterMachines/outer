import { CryptoHasher } from "bun"
import {
  canonicalJson,
  type CanonicalJsonInput,
} from "@outer/utils/canonical-json"
import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import {
  LeadTaskHolderSchema,
  LeadSpaceRulesValueSchema,
  leadFolderHeadKey,
  leadSpaceRulesKey,
  leadTaskHolderKey,
} from "@outer/gate/contracts/lead"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { Effect, Option, Schema } from "effect"
import { LeadClients } from "#outer/lead/lead-client"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { SpaceRepository } from "#outer/spaces/space-repository"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { resourceFailure } from "#outer/spaces/resource-failure"
import {
  askResourceReader,
  confirmsSpaceRules,
} from "#outer/spaces/resource-readers"

type TaskProof = Extract<
  PeerWireType<"resource-bindings.request">,
  { kind: "task" }
>
export function resourceRevision(input: CanonicalJsonInput) {
  return (
    "sha256:" +
    new CryptoHasher("sha256").update(canonicalJson(input)).digest("hex")
  )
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

export const handoffKey = (holder: string, digest: string) =>
  "computer/" + holder + "/job-handoff-" + digest.slice(7)

export function checkTaskSeatHere(
  actor: ContextIdentityRef,
  request: TaskProof,
) {
  return Effect.gen(function* () {
    const connections = yield* LeadConnections
    if (!(yield* connections.leads(actor)))
      return yield* Effect.fail(unavailable())
    const { seat, taskId, spaceId } = request
    const required = request.handoffDigest
      ? handoffKey(seat.holderComputer.computerId, request.handoffDigest)
      : undefined
    const key = leadTaskHolderKey(taskId)
    const owner = actor
    const rulesKey = leadSpaceRulesKey(spaceId)
    const scope = { kind: "space", space: { kind: "space", spaceId } }
    if (
      seat.seatId !== key ||
      !same(seat.object, { family: "task", objectId: taskId, scope }) ||
      !same(seat.lawFrontier.scope, scope) ||
      seat.lawFrontier.sourceComputer.computerId !==
        seat.holderComputer.computerId
    )
      return yield* Effect.fail(denied())
    const currentRules = yield* (yield* SpaceRulesStore)
      .current(spaceId)
      .pipe(Effect.mapError(unavailable))
    if (
      currentRules.revision.versionId !== request.rulesRevision ||
      !ownerPrincipalRefsEqual(currentRules.owner, actor)
    )
      return yield* Effect.fail(stale())
    const law = yield* (yield* SpaceRepository)
      .loadCurrentLaw(spaceId)
      .pipe(Effect.mapError(unavailable))
    const namespace = "outer.execution-surface.space-law.v1"
    const lawDigest = resourceRevision({ namespace, law })
    const partOf = (part: string) =>
      resourceRevision({ namespace, part, spaceId, lawDigest })
    const frontier = seat.lawFrontier
    if (
      frontier.lawFrontierDigest !== lawDigest ||
      frontier.frontierId !== partOf("frontier") ||
      frontier.admittedSetDigest !== partOf("admitted") ||
      frontier.entitlementFrontierDigest !== partOf("entitlement") ||
      frontier.gaps.length > 0
    )
      return yield* Effect.fail(stale())
    const members = yield* LeadMembers
    for (const computer of new Set([
      seat.holderComputer.computerId,
      request.executor,
    ])) {
      if (Option.isNone(yield* members.keyOf({ owner, computer })))
        return yield* Effect.fail(denied())
    }
    const headKey = leadFolderHeadKey(currentRules.revision.folderId)
    const answer = yield* (yield* LeadClients)
      .of(owner)
      .read({
        keys: required
          ? [key, rulesKey, headKey, required]
          : [key, rulesKey, headKey],
      })
      .pipe(Effect.mapError(unavailable))
    if (answer.outcome !== "read") return yield* Effect.fail(unavailable())
    const held = answer.objects.find((o) => o.key === key)
    const rules = answer.objects.find((o) => o.key === rulesKey)
    const current = Schema.decodeUnknownOption(LeadTaskHolderSchema)(
      held?.value,
    )
    const approved = Schema.decodeUnknownOption(LeadSpaceRulesValueSchema)(
      rules?.value,
    )
    if (!held?.revision || Option.isNone(current) || Option.isNone(approved))
      return yield* Effect.fail(unavailable())
    if (
      current.value.computer !== seat.holderComputer.computerId ||
      held.revision + 1 !== seat.epoch ||
      !ownerPrincipalRefsEqual(approved.value.access.owner, owner) ||
      !(yield* confirmsSpaceRules(
        actor,
        currentRules.revision,
        approved.value.versionId,
        answer.objects.find((object) => object.key === headKey)?.version,
      ))
    )
      return yield* Effect.fail(stale())
    if (required) {
      const recorded = answer.objects.find((o) => o.key === required)
      if (
        !recorded?.revision ||
        recorded.revision <= held.revision ||
        resourceRevision(recorded.value) !== request.handoffDigest
      )
        return yield* Effect.fail(denied())
    }
    if (!(yield* connections.leads(actor)))
      return yield* Effect.fail(unavailable())
    return yield* Effect.void
  })
}

export function checkTaskSeat(actor: ContextIdentityRef, request: TaskProof) {
  return Effect.gen(function* () {
    const connections = yield* LeadConnections
    if (yield* connections.leads(actor))
      return yield* checkTaskSeatHere(actor, request)
    const lead = yield* connections.followsNow(actor)
    if (!lead) return yield* Effect.fail(unavailable())
    const answer = yield* askResourceReader(actor, lead, request)
    if (
      answer.kind !== "confirmed" ||
      (yield* connections.followsNow(actor)) !== lead
    )
      return yield* Effect.fail(unavailable())
    return yield* Effect.void
  })
}
