import type { ContextIdentityRef } from "@outer/gate/contracts/context-identity"
import { VOLUME_CONTROL_SERVICE } from "@outer/gate/contracts/lead-computer-services"
import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import {
  VOLUME_CONTROL_PROTOCOL,
  VolumeControlReplySchema,
  type VolumeControlRequest,
} from "@outer/gate/contracts/volume"
import { Duration, Effect, Equal, Option, Schema } from "effect"
import { askComputerService } from "#outer/fleet/computer-services"
import {
  inaccessible,
  mismatch,
  waitForVolume,
} from "#outer/folders/volume-errors"
import { LeadMembers } from "#outer/lead/lead-members"

export function authorizeVolumePeer(
  actor: ContextIdentityRef,
  computer: string,
) {
  return Effect.gen(function* () {
    const member = (yield* LeadMembers).keyOf({ owner: actor, computer })
    const approved = yield* member
    if (Option.isNone(approved)) return yield* Effect.fail(inaccessible)
    return Effect.flatMap(member, (current) =>
      Equal.equals(approved, current) ? Effect.void : Effect.fail(inaccessible),
    )
  })
}

export function askVolumeControl(
  actor: ContextIdentityRef,
  value: VolumeControlRequest,
) {
  const support = value.kind === "support"
  return askComputerService({
    personId: actor.contextIdentityId,
    computerId: value.destination,
    computerName: value.destination,
    service: VOLUME_CONTROL_SERVICE,
    name: "volume-control.request",
    value,
    changes: !support,
    within: Duration.seconds(support ? 8 : 30),
    what: "Managing a Volume on another computer",
    cannot: "manage Volume locations",
  }).pipe(
    Effect.mapError(
      (error): SpaceResourceFailure =>
        error.older
          ? {
              _tag: "SpaceResourceFailure",
              code: "unsupported",
              next: "stop",
              message: error.message,
            }
          : waitForVolume,
    ),
    Effect.flatMap((reply) =>
      Schema.decodeUnknownEffect(VolumeControlReplySchema, {
        onExcessProperty: "error",
      })(reply).pipe(Effect.mapError(() => mismatch)),
    ),
  )
}

export function checkVolumeControlPeer(
  actor: ContextIdentityRef,
  computerId: string,
) {
  return Effect.gen(function* () {
    const recheck = yield* authorizeVolumePeer(actor, computerId)
    const reply = yield* askVolumeControl(actor, {
      protocol: VOLUME_CONTROL_PROTOCOL,
      kind: "support",
      destination: computerId,
    })
    yield* recheck
    if ("_tag" in reply) return yield* Effect.fail(reply)
    if (!("kind" in reply) || reply.kind !== "supported")
      return yield* Effect.fail(mismatch)
    return yield* Effect.void
  })
}
