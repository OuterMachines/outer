import { PAGED_VOLUME_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import {
  SpaceResourceFailureSchema,
  type SpaceResourceFailure,
} from "@outer/gate/contracts/space-resources"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  personRef,
  type ContextIdentityRef,
} from "@outer/gate/contracts/context-identity"
import {
  VolumeOwnerReplySchema,
  VolumeOwnerRequestSchema,
  VolumeControlReplySchema,
  VolumeControlRequestSchema,
  VOLUME_PROVIDER,
  VOLUME_CONTROL_PROTOCOL,
  type VolumeControlRequest,
  type VolumeCatalog,
  type VolumeInput,
  type VolumeOwnerRequest,
  type VolumeMoveRequest,
  VolumeMoveRequestSchema,
} from "@outer/gate/contracts/volume"
import { Duration, Effect, Equal, Schema } from "effect"
import {
  authorizeVolumePeer,
  askVolumeControl,
} from "#outer/folders/volume-control-peer"
import {
  announceMove,
  askVolumeMove,
  checkMoveAdmission,
} from "#outer/folders/volume-move"
import { admitVolumeMove } from "#outer/folders/volume-admission"
import { reconcileVolumeChange } from "#outer/folders/volume-management"
import { volumeIndex } from "#outer/folders/volume-index"
import { volumeOperation } from "#outer/folders/volume"
import {
  inaccessible,
  mismatch,
  staleVolume,
  volumeSnapshot,
  volumeManagementSnapshot,
  waitForVolume,
} from "#outer/folders/volume-storage"
import { LeadMembers } from "#outer/lead/lead-members"

const strict = { onExcessProperty: "error" } as const
const lookupFailure = (error: unknown) =>
  Schema.is(SpaceResourceFailureSchema)(error) ? error : waitForVolume

export function answerVolumeOwner(
  personId: string,
  peer: string,
  value: VolumeOwnerRequest,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const { folderId, destination, mutation } =
      yield* Schema.decodeUnknownEffect(
        VolumeOwnerRequestSchema,
        strict,
      )(value).pipe(Effect.mapError(() => mismatch))
    if (peer === destination) return yield* Effect.fail(inaccessible)
    const recheck = yield* authorizeVolumePeer(actor, peer)
    const { here, catalog } = yield* volumeSnapshot(actor, folderId).pipe(
      Effect.mapError(lookupFailure),
    )
    if (!catalog) return yield* Effect.fail(inaccessible)
    if (
      here !== destination ||
      here !== catalog.writer ||
      mutation.generation !== catalog.generation
    )
      return yield* Effect.fail(staleVolume)
    const result = yield* volumeOperation(actor, folderId, mutation, recheck)
    yield* recheck
    return yield* Schema.decodeUnknownEffect(
      VolumeOwnerReplySchema,
      strict,
    )(result).pipe(Effect.mapError(() => mismatch))
  }).pipe(Effect.catch((failure) => Effect.succeed(failure)))
}

const upgradeHost: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unsupported",
  next: "stop",
  message:
    "Update the Volume host before synchronizing edits from another computer.",
}
export function submitOwnerWrite(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  body: Extract<VolumeInput, { action: "writeAtHost" }>,
) {
  return Effect.gen(function* () {
    const { destination, mutation } = body
    const { here, catalog } = yield* volumeSnapshot(actor, folderId).pipe(
      Effect.mapError(lookupFailure),
    )
    if (!catalog) return yield* Effect.fail(inaccessible)
    if (
      here === destination ||
      catalog.writer !== destination ||
      catalog.generation !== mutation.generation
    )
      return yield* Effect.fail(staleVolume)
    const recheck = yield* authorizeVolumePeer(actor, destination)
    const value: VolumeOwnerRequest = {
      protocol: "outer.volume-owner.v1",
      folderId,
      destination,
      mutation,
    }
    const reply = yield* askComputerService({
      personId: actor.contextIdentityId,
      computerId: destination,
      computerName: destination,
      service: PAGED_VOLUME_SERVICE,
      name: "volume-owner.request",
      value,
      lane: mutation.action === "put" ? "bulk" : "calls",
      changes: mutation.action !== "progress",
      within: Duration.seconds(30),
      what: "Synchronizing an authorized desktop edit",
      cannot: "reach the current Volume host",
    }).pipe(
      Effect.mapError((error) => (error.older ? upgradeHost : waitForVolume)),
    )
    yield* recheck
    return yield* Schema.decodeUnknownEffect(
      VolumeOwnerReplySchema,
      strict,
    )(reply).pipe(Effect.mapError(() => mismatch))
  }).pipe(Effect.catch((error) => Effect.succeed(error)))
}

type ControlRequest = Extract<VolumeControlRequest, { kind: "control" }>
type Control = ControlRequest["mutation"]

function findMove(
  actor: ContextIdentityRef,
  catalog: VolumeCatalog,
  id: string,
) {
  return Effect.gen(function* () {
    const current = catalog.moves.find((move) => move.operationId === id)
    if (current || !catalog.index) return current
    return yield* (yield* volumeIndex(actor, catalog)).replica(id)
  })
}

function controlRoute(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  mutation: Control,
) {
  return Effect.gen(function* () {
    if (mutation.action === "register") {
      const here = yield* (yield* LeadMembers).self.pipe(
        Effect.mapError(() => waitForVolume),
      )
      return { here, destination: mutation.destination ?? here }
    }
    const managing =
      mutation.action === "rename" || mutation.action === "revoke"
    const snapshot = managing ? volumeManagementSnapshot : volumeSnapshot
    const { here, catalog } = yield* snapshot(
      actor,
      folderId,
      "currentIfConnected",
    ).pipe(Effect.mapError(lookupFailure))
    if (!catalog) return yield* Effect.fail(inaccessible)
    if (managing) return { here, destination: catalog.writer }
    if (mutation.action === "replicate" || mutation.action === "abort") {
      if (catalog.generation !== mutation.generation)
        return yield* Effect.fail(staleVolume)
      return { here, destination: catalog.writer }
    }
    const move = yield* findMove(actor, catalog, mutation.operationId)
    if (!move) return yield* Effect.fail(inaccessible)
    if (
      move.generation !== mutation.generation ||
      (catalog.generation !== mutation.generation &&
        !(mutation.action === "move" && move.state === "confirmed"))
    )
      return yield* Effect.fail(staleVolume)
    return { here, destination: move.destination }
  })
}

export function answerVolumeControl(
  personId: string,
  peer: string,
  value: VolumeControlRequest,
) {
  return Effect.gen(function* () {
    const actor = personRef(personId)
    const request = yield* Schema.decodeUnknownEffect(
      VolumeControlRequestSchema,
      strict,
    )(value).pipe(Effect.mapError(() => mismatch))
    if (peer === request.destination) return yield* Effect.fail(inaccessible)
    const recheck = yield* authorizeVolumePeer(actor, peer)
    if (request.kind === "support") {
      const here = yield* (yield* LeadMembers).self.pipe(
        Effect.mapError(() => waitForVolume),
      )
      if (here !== request.destination) return yield* Effect.fail(mismatch)
      yield* recheck
      return { kind: "supported", protocol: VOLUME_CONTROL_PROTOCOL } as const
    }
    const { folderId, destination, mutation } = request
    const route = yield* controlRoute(actor, folderId, mutation)
    if (route.here !== destination || route.destination !== destination)
      return yield* Effect.fail(staleVolume)
    const result = yield* volumeOperation(actor, folderId, mutation, recheck)
    yield* recheck
    return yield* Schema.decodeUnknownEffect(
      VolumeControlReplySchema,
      strict,
    )(result).pipe(Effect.mapError(() => mismatch))
  }).pipe(Effect.catch((failure) => Effect.succeed(failure)))
}

export function answerVolumeMove(
  personId: string,
  peer: string,
  value: VolumeMoveRequest,
) {
  return Effect.gen(function* () {
    const { folderId, computer, command } = yield* Schema.decodeUnknownEffect(
      VolumeMoveRequestSchema,
      strict,
    )(value).pipe(Effect.mapError(() => mismatch))
    if (command.action !== "admit") {
      const reply = yield* answerVolumeControl(personId, peer, {
        protocol: VOLUME_CONTROL_PROTOCOL,
        kind: "control",
        folderId,
        destination: computer,
        mutation: command,
      })
      if ("_tag" in reply || ("kind" in reply && reply.kind === "replication"))
        return reply
      return yield* Effect.fail(mismatch)
    }
    const actor = personRef(personId)
    const recheck = yield* authorizeVolumePeer(actor, peer)
    const { here, catalog } = yield* volumeSnapshot(actor, folderId).pipe(
      Effect.mapError(lookupFailure),
    )
    if (!catalog || peer === computer || here !== computer)
      return yield* Effect.fail(inaccessible)
    yield* admitVolumeMove
    yield* recheck
    return { kind: "admitted" } as const
  }).pipe(Effect.catch((failure) => Effect.succeed(failure)))
}

function matchesMove(
  mutation: Exclude<Control, { action: "register" | "rename" | "revoke" }>,
  destination: string,
  move: VolumeCatalog["moves"][number],
) {
  if (
    move.operationId !== mutation.operationId ||
    move.generation !== mutation.generation
  )
    return false
  switch (mutation.action) {
    case "replicate":
      return (
        move.source === destination && move.destination === mutation.destination
      )
    case "abort":
      return move.source === destination && move.state === "canceled"
    case "move":
      return move.destination === destination && move.state === "confirmed"
  }
  return (
    move.destination === destination &&
    (move.state === "ready" || move.state === "copying")
  )
}

function reconcileControl(actor: ContextIdentityRef, request: ControlRequest) {
  return Effect.gen(function* () {
    const { folderId, mutation, destination } = request
    if (mutation.action === "rename" || mutation.action === "revoke")
      return yield* reconcileVolumeChange(
        actor,
        folderId,
        destination,
        mutation,
      ).pipe(Effect.mapError(lookupFailure))
    if (mutation.action === "register") {
      const description = yield* volumeOperation(actor, folderId, {
        action: "describe",
        protocol: 1,
      })
      if (!("family" in description)) return waitForVolume
      return description.registrationSource === destination &&
        description.displayName === mutation.displayName
        ? description
        : mismatch
    }
    const { catalog } = yield* volumeSnapshot(
      actor,
      folderId,
      "currentIfConnected",
    ).pipe(Effect.mapError(lookupFailure))
    if (!catalog) return waitForVolume
    const move = yield* findMove(actor, catalog, mutation.operationId)
    if (
      !move ||
      !matchesMove(mutation, destination, move) ||
      (mutation.action === "advance" && move.state !== "ready")
    )
      return waitForVolume
    return { kind: "replication", move, transferred: 0 } as const
  })
}

function submitControl(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  mutation: Control,
  expected?: string,
) {
  return Effect.gen(function* () {
    const { here, destination } = yield* controlRoute(actor, folderId, mutation)
    if (expected !== undefined) {
      if (destination !== expected) return yield* Effect.fail(staleVolume)
      if (mutation.action === "replicate")
        yield* checkMoveAdmission(actor, folderId, here, mutation.destination)
    }
    if (here === destination)
      return yield* volumeOperation(actor, folderId, mutation)
    const recheck = yield* authorizeVolumePeer(actor, destination)
    const value: ControlRequest = {
      protocol: VOLUME_CONTROL_PROTOCOL,
      kind: "control",
      folderId,
      destination,
      mutation,
    }
    const reply = yield* Effect.gen(function* () {
      if (
        expected !== undefined &&
        mutation.action !== "register" &&
        mutation.action !== "rename" &&
        mutation.action !== "revoke"
      )
        return yield* askVolumeMove(actor, folderId, destination, mutation)
      return yield* askVolumeControl(actor, value)
    }).pipe(Effect.catch((failure) => Effect.succeed(failure)))
    yield* recheck
    if ("_tag" in reply) {
      if (reply.code !== "unavailable" || reply.missingRequirement) return reply
      const observed = yield* reconcileControl(actor, value)
      yield* recheck
      if ("move" in observed)
        yield* announceMove(actor, mutation.action, observed.move)
      return observed
    }
    if (mutation.action === "register" || mutation.action === "rename") {
      if (
        !("family" in reply) ||
        reply.here !== destination ||
        (mutation.action === "register"
          ? reply.registrationSource !== destination
          : reply.writer !== destination ||
            reply.generation !== mutation.generation) ||
        reply.displayName !== mutation.displayName ||
        reply.resource.id !== folderId ||
        reply.resource.providerId !== VOLUME_PROVIDER ||
        !Equal.equals(reply.resource.owner, actor)
      )
        return mismatch
      return { ...reply, here }
    }
    if (!("kind" in reply)) return mismatch
    if (mutation.action === "revoke")
      return reply.kind === "revoked" &&
        reply.operationId === mutation.operationId &&
        reply.generation === mutation.generation
        ? reply
        : mismatch
    if (
      reply.kind !== "replication" ||
      !matchesMove(mutation, destination, reply.move)
    )
      return mismatch
    yield* announceMove(actor, mutation.action, reply.move)
    return reply
  }).pipe(Effect.catch((failure) => Effect.succeed(failure)))
}

export function submitOwnerOperation(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  body: VolumeInput,
) {
  switch (body.action) {
    case "register":
    case "rename":
    case "revoke":
    case "replicate":
    case "advance":
    case "move":
    case "abort":
      return submitControl(actor, folderId, body)
    case "moveAt":
      return submitControl(actor, folderId, body.command, body.computer)
    case "writeAtHost":
      return submitOwnerWrite(actor, folderId, body)
    default:
      return volumeOperation(actor, folderId, body)
  }
}
