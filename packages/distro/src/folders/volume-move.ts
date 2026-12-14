import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { VOLUME_CONTROL_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import { RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT } from "@outer/gate/contracts/runtime-rpc"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import {
  VolumeMoveReplySchema,
  type VolumeMoveRequest,
  type VolumeCatalog,
} from "@outer/gate/contracts/volume"
import { Duration, Effect, Schema } from "effect"
import { askComputerService } from "#outer/fleet/computer-services"
import { admitVolumeMove } from "#outer/folders/volume-admission"
import { authorizeVolumePeer } from "#outer/folders/volume-control-peer"
import { mismatch, waitForVolume } from "#outer/folders/volume-errors"
import { announceShownChange } from "#outer/journal/records-admitted"

const decodeReply = Schema.decodeUnknownEffect(VolumeMoveReplySchema, {
  onExcessProperty: "error",
})

const upgradeComputer: SpaceResourceFailure = {
  _tag: "SpaceResourceFailure",
  code: "unsupported",
  next: "stop",
  message: "Update Outer on both computers before moving this Volume.",
}

export const announceMove = (
  actor: ContextIdentityRef,
  action: string,
  move: VolumeCatalog["moves"][number],
) =>
  action === "advance" && move.state === "copying"
    ? Effect.void
    : announceShownChange({
        scope: "person",
        id: actor.contextIdentityId,
        subject: RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
      })

export function askVolumeMove(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  computer: string,
  command: VolumeMoveRequest["command"],
) {
  return askComputerService({
    personId: actor.contextIdentityId,
    computerId: computer,
    computerName: computer,
    service: VOLUME_CONTROL_SERVICE,
    name: "volume-move.request",
    value: { protocol: "outer.volume-move.v1", folderId, computer, command },
    lane: "calls",
    changes: command.action !== "admit",
    within:
      command.action === "advance" || command.action === "move"
        ? Duration.minutes(4)
        : Duration.seconds(30),
    what: "Moving a Volume between computers",
    cannot: "reach the computer that takes this step",
  }).pipe(
    Effect.mapError((error) => (error.older ? upgradeComputer : waitForVolume)),
    Effect.flatMap((answer) =>
      decodeReply(answer).pipe(Effect.mapError(() => mismatch)),
    ),
  )
}

export function checkMoveAdmission(
  actor: ContextIdentityRef,
  folderId: SpaceFolderId,
  here: string,
  computer: string,
) {
  return Effect.gen(function* () {
    if (computer === here) return yield* admitVolumeMove
    const recheck = yield* authorizeVolumePeer(actor, computer)
    const reply = yield* askVolumeMove(actor, folderId, computer, {
      protocol: 1,
      action: "admit",
    })
    yield* recheck
    if ("_tag" in reply) return yield* Effect.fail(reply)
    if (reply.kind !== "admitted") return yield* Effect.fail(mismatch)
    return yield* Effect.void
  })
}
