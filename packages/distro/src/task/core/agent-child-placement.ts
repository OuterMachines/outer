import { SpaceIdSchema } from "@outer/gate/contracts/folder-space"
import { SpaceFolderSpaceIdSchema } from "@outer/gate/contracts/space-folders"
import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import type { ExecutionSurfaceReservationReceipt } from "@outer/gate/contracts"
import { personRef } from "@outer/gate/contracts/context-identity"
import type { PeerWireType } from "@outer/gate/contracts/peer-wire"
import type { TaskView } from "@outer/gate/contracts/task"
import { Clock, Effect, Option, Schema, Semaphore } from "effect"
import { ExecutionSurfaceSelectionService } from "#outer/execution-host/surface-selection-service"
import { ownerPrewarmGrantedFolders } from "#outer/folders/prewarm"
import { SpaceFolderRuntimeService } from "#outer/folders/service"
import { TaskService } from "#outer/roots/service"
import {
  childGatewayHandles,
  unconfirmedGatewayAttachment,
} from "#outer/handles/child-attachments"
import { LeadConnections } from "#outer/lead/lead-connections"
import { LeadMembers } from "#outer/lead/lead-members"
import { TaskHolders } from "#outer/lead/task-holders"
import { verifyAgentChildResourceAuthority } from "#outer/spaces/resource-authority"
import { checkTaskSeat } from "#outer/spaces/resource-seat"
import { TaskCommandService } from "#outer/task/commands/service"
import { automaticChild } from "#outer/task/core/agent-child"
import { AgentChildHost } from "#outer/task/core/agent-child-host"
import { askAgentChild } from "#outer/task/core/agent-child-readers"
import { watchTaskCommits } from "#outer/task/core/task-commit-wait"
import { TaskSelection } from "#outer/task/core/task-selection"
import { taskHasWorkNow } from "#outer/task/core/task-work"
import { TaskQueryService } from "#outer/task/queries/service"

type Request = Extract<PeerWireType<"agent-child.request">, { kind: "offer" }>
type Ready = Extract<PeerWireType<"agent-child.reply">, { kind: "ready" }>
type Seat = ExecutionSurfaceReservationReceipt["taskSeat"]
const ATTACHMENT_WAIT_MS = 30_000
const unavailable = { protocol: 1, kind: "unavailable" } as const

function allowedPlaces(task: TaskView) {
  return (task.place?.list ?? []).flatMap((entry) =>
    entry.host
      ? [
          {
            computerId: entry.host.computerId,
            placeId: entry.placeId,
          },
        ]
      : [],
  )
}

function eligibleChild(task: TaskView) {
  return (
    automaticChild(task.origin) &&
    task.taskId !== task.rootRef.taskId &&
    (task.executor?.kind ?? "agent") === "agent" &&
    !task.place?.parentWorkspace &&
    !task.standing &&
    task.settlement?.lifecycle !== "terminal" &&
    task.status !== "stopped"
  )
}

function verifyScope(task: TaskView) {
  return Effect.gen(function* () {
    const actor = personRef(task.identity.personId)
    const { spaceId } = task.identity
    const connections = yield* LeadConnections
    const view = yield* connections.view(actor)
    if (
      view.state !== "leading" &&
      !(view.state === "following" && view.caughtUp)
    )
      return null
    const handles = yield* childGatewayHandles(task)
    if (handles !== "ready") return handles
    const authority = yield* verifyAgentChildResourceAuthority({
      actor,
      spaceId,
    })
    if (
      authority.digest !== task.origin.metadata?.childResourceDigest &&
      authority.accessDigest !== task.origin.metadata?.childResourceAccessDigest
    )
      return {
        kind: "refused" as const,
        refusal:
          "This child’s Space access or Folder grants changed before placement. Check its permissions and create a new child.",
      }
    return {
      kind: "approved" as const,
      actor,
      spaceId,
      rulesRevision: authority.revision,
    }
  })
}

const warmCopies = (task: TaskView, placeId: string, onDisk: boolean) =>
  Effect.gen(function* () {
    const files = yield* SpaceFolderRuntimeService
    const owner = personRef(task.identity.personId)
    const spaceId = yield* Schema.decodeUnknownEffect(SpaceFolderSpaceIdSchema)(
      task.identity.spaceId,
    )
    const { scope } = yield* (yield* TaskService).requireFolderScopeRevision(
      task.rootRef.taskId,
    )
    const allowed = yield* ownerPrewarmGrantedFolders({
      database: yield* SqliteGatewayDatabase,
      reads: files.folderReads,
      owner,
      spaceId,
    })
    const pins = new Map(
      task.folderBindings.bindings
        .filter((binding) => binding.status === "active")
        .map((binding) => [binding.folderId, binding.baseVersionRef.versionId]),
    )
    const copies = yield* Effect.forEach(
      allowed,
      (folder) =>
        Effect.gen(function* () {
          const { folderId } = folder
          if (
            scope.kind === "restricted" &&
            !scope.folderIds.includes(folderId) &&
            !(
              folder.spaceId === spaceId &&
              (folder.role === "space_folder" || folder.role === "owner_folder")
            )
          )
            return 0
          const versionId =
            pins.get(folderId) ??
            (yield* files.folderReads.head(owner, folderId)).ref.versionId
          if (!(yield* files.versionOnThisComputer({ folderId, versionId })))
            return 0
          return (yield* files.hasPreparedVersion({
            folderId,
            versionId,
            placeId,
            onDisk,
          }))
            ? 2
            : 1
        }).pipe(Effect.orElseSucceed(() => 0)),
      { concurrency: 4 },
    )
    return copies.reduce((sum, count) => sum + count, 0)
  }).pipe(Effect.orElseSucceed(() => 0))

const localOffer = (task: TaskView, preferred?: string) =>
  Effect.gen(function* () {
    const selection = yield* ExecutionSurfaceSelectionService
    return yield* selection.shortlistAgentChild({
      taskId: task.taskId,
      spaceId: task.identity.spaceId,
      places: allowedPlaces(task),
      ...(preferred ? { preferred } : {}),
    })
  })

const admittedChild = (taskId: string) =>
  Effect.gen(function* () {
    const read = (yield* TaskQueryService).getTask(taskId)
    const current = yield* read
    if (Option.isSome(current)) return current
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const committed = yield* watchTaskCommits(
          yield* SqliteGatewayDatabase,
          taskId,
        )
        const subscribed = yield* read
        if (Option.isSome(subscribed)) return subscribed
        yield* committed.pipe(Effect.timeoutOption("1 second"))
        return yield* read
      }),
    )
  })

function offerTo(personId: string, request: Request) {
  return Effect.gen(function* () {
    const read = yield* admittedChild(request.taskId)
    if (Option.isNone(read)) return unavailable
    const task = read.value
    if (
      !eligibleChild(task) ||
      task.identity.personId !== personId ||
      task.identity.spaceId !== request.spaceId ||
      task.origin.metadata?.childResourceDigest !== request.digest ||
      task.attempts.length !== 0 ||
      !(yield* taskHasWorkNow(task))
    )
      return unavailable
    const approved = yield* verifyScope(task)
    if (!approved) return unavailable
    if (approved.kind === "refused") return approved
    const holders = yield* TaskHolders
    const current = yield* holders.claimAt({
      owner: approved.actor,
      taskId: task.taskId,
    })
    if (current.computer !== null || holders.holdsHere(task.taskId))
      return unavailable
    const offer = yield* localOffer(task)
    if (!offer || !(yield* (yield* TaskSelection).readyForChild(task)))
      return unavailable
    const { onDisk, ...ranked } = offer
    return {
      protocol: 1,
      kind: "ready",
      warm: yield* warmCopies(task, offer.placeId, onDisk),
      ...ranked,
    } satisfies Ready
  })
}

const choose = (task: TaskView) =>
  Effect.gen(function* () {
    const digest = task.origin.metadata?.childResourceDigest
    if (
      typeof digest !== "string" ||
      !eligibleChild(task) ||
      task.attempts.length !== 0
    )
      return null
    const {
      taskId,
      identity: { spaceId, personId },
    } = task
    const actor = personRef(personId)
    const holders = yield* TaskHolders
    const here = yield* holders.computer
    const request = {
      protocol: 1,
      kind: "offer",
      taskId,
      spaceId: yield* Schema.decodeUnknownEffect(SpaceIdSchema)(spaceId),
      digest,
    } satisfies Request
    const owned = yield* offerTo(personId, request)
    if (owned.kind === "refused") return owned
    if (owned.kind !== "ready") return null
    const peers = new Set(
      allowedPlaces(task).map((choice) => choice.computerId),
    )
    peers.delete(here)
    const members = yield* LeadMembers
    const others = yield* Effect.forEach(
      peers,
      (computerId) =>
        Effect.gen(function* () {
          if (
            Option.isNone(
              yield* members.keyOf({ owner: actor, computer: computerId }),
            )
          )
            return null
          const reply = yield* askAgentChild(actor, computerId, request)
          if (
            reply.kind !== "ready" ||
            !allowedPlaces(task).some(
              (place) =>
                place.computerId === computerId &&
                place.placeId === reply.placeId,
            )
          )
            return null
          return { ...reply, computerId }
        }).pipe(Effect.orElseSucceed(() => null)),
      { concurrency: 4 },
    )
    const ranked = [
      { ...owned, computerId: here },
      ...others.filter((value) => value !== null),
    ]
    ranked.sort(
      (a, b) =>
        a.tier - b.tier ||
        a.pressure - b.pressure ||
        b.warm - a.warm ||
        a.computerId.localeCompare(b.computerId) ||
        a.placeId.localeCompare(b.placeId),
    )
    return ranked[0]?.computerId === here ? owned.placeId : null
  })

export const installAgentChildPlacement = Effect.gen(function* () {
  const host = yield* AgentChildHost
  const holders = yield* TaskHolders
  const queries = yield* TaskQueryService
  const kernel = yield* TaskCommandService
  const chosen = new Map<string, string>()
  const awaitingAttachment = new Map<string, number>()
  const gate = Semaphore.makeUnsafe(1)
  const confirm = (taskId: string, seat: Seat, selected?: string) =>
    Effect.gen(function* () {
      const read = yield* queries.getTask(taskId)
      const here = yield* holders.computer
      if (
        Option.isNone(read) ||
        !eligibleChild(read.value) ||
        !holders.holdsHere(taskId) ||
        seat.holderComputer.computerId !== here
      )
        return null
      const task = read.value
      const claim = { owner: personRef(task.identity.personId), taskId }
      const existing = yield* holders.claimAt(claim)
      if (existing.computer !== here || existing.revision + 1 !== seat.epoch)
        return null
      const approved = yield* verifyScope(task)
      if (!approved || approved.kind === "refused") return approved
      const previous = task.attempts.findLast(
        (attempt) => attempt.place !== undefined,
      )
      const hostId =
        previous?.placeHost?.computerId ?? previous?.place?.host?.computerId
      if (hostId && hostId !== here) return null
      const preferred = previous?.place?.placeId ?? chosen.get(taskId)
      if (selected !== undefined && preferred !== selected) return null
      const candidate = yield* localOffer(task, preferred)
      if (!candidate) return null
      yield* checkTaskSeat(approved.actor, {
        protocol: 1,
        kind: "task",
        taskId,
        spaceId: yield* Schema.decodeUnknownEffect(SpaceIdSchema)(
          approved.spaceId,
        ),
        rulesRevision: approved.rulesRevision,
        executor: here,
        seat,
      })
      const current = yield* holders.claimAt(claim)
      if (
        current.computer !== here ||
        current.revision !== existing.revision ||
        !holders.holdsHere(taskId)
      )
        return null
      const handles = yield* childGatewayHandles(task)
      if (handles !== "ready") return handles
      chosen.set(taskId, candidate.placeId)
      return candidate.placeId
    })
  const context =
    yield* Effect.context<
      Effect.Services<
        | ReturnType<typeof confirm>
        | ReturnType<typeof offerTo>
        | ReturnType<typeof choose>
      >
    >()
  yield* host.install(
    (personId, request) =>
      offerTo(personId, request).pipe(
        Effect.map((offer) => (offer.kind === "refused" ? unavailable : offer)),
        Effect.provide(context),
        Effect.orElseSucceed(() => unavailable),
      ),
    (taskId, seat, selected) =>
      confirm(taskId, seat, selected).pipe(
        Effect.provide(context),
        Effect.orElseSucceed(() => null),
      ),
  )
  return {
    forget: (taskId: string) => {
      awaitingAttachment.delete(taskId)
      chosen.delete(taskId)
    },
    claim: <E>(task: TaskView, take: Effect.Effect<string, E>) =>
      gate.withPermits(1)(
        Effect.gen(function* () {
          const { taskId } = task
          const selection = yield* choose(task).pipe(
            Effect.provide(context),
            Effect.orElseSucceed(() => null),
          )
          if (selection === null) return false
          if (selection === unconfirmedGatewayAttachment) {
            const now = yield* Clock.currentTimeMillis
            const deadline =
              awaitingAttachment.get(taskId) ?? now + ATTACHMENT_WAIT_MS
            if (now < deadline) {
              awaitingAttachment.set(taskId, deadline)
              return false
            }
          }
          awaitingAttachment.delete(taskId)
          if (typeof selection !== "string") {
            const version = yield* take
            return yield* kernel.withTaskTransaction(
              taskId,
              Effect.gen(function* () {
                const current = yield* queries.getTask(taskId)
                if (
                  Option.isNone(current) ||
                  !eligibleChild(current.value) ||
                  current.value.attempts.length !== 0 ||
                  holders.claimVersionHere(taskId) !== version
                )
                  return false
                if (selection === unconfirmedGatewayAttachment) {
                  const latest = yield* childGatewayHandles(current.value).pipe(
                    Effect.provide(context),
                    Effect.orElseSucceed(() => null),
                  )
                  if (latest !== unconfirmedGatewayAttachment) return true
                }
                yield* kernel.settleTask({
                  taskId,
                  outcome: "failed",
                  summary: selection.refusal,
                  refusalCode: "child_authority_changed",
                })
                return false
              }),
            )
          }
          const handles = yield* childGatewayHandles(task).pipe(
            Effect.provide(context),
            Effect.orElseSucceed(() => null),
          )
          if (handles !== "ready") return false
          chosen.set(taskId, selection)
          yield* take.pipe(
            Effect.onExit(() =>
              Effect.sync(() => {
                if (!holders.holdsHere(taskId)) chosen.delete(taskId)
              }),
            ),
          )
          return true
        }),
      ),
  }
})
