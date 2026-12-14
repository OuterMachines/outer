import type { SpaceResourceFailure } from "@outer/gate/contracts/space-resources"
import { Config, Effect } from "effect"

function admission(
  setting: "OUTER_VOLUME_REGISTRATION" | "OUTER_VOLUME_MOVES",
  message: string,
) {
  const blocked = (reason: string): SpaceResourceFailure => ({
    _tag: "SpaceResourceFailure",
    code: "unsupported",
    next: "stop",
    message: reason,
  })
  return Config.Boolean(setting).pipe(
    Config.withDefault(true),
    Effect.mapError(() =>
      blocked(
        "Set " + setting + " to true or false before starting this operation.",
      ),
    ),
    Effect.flatMap((enabled) =>
      enabled ? Effect.void : Effect.fail(blocked(message)),
    ),
  )
}

export const admitVolumeRegistration = admission(
  "OUTER_VOLUME_REGISTRATION",
  "This computer is not accepting new Volume registrations.",
)

export const admitVolumeMove = admission(
  "OUTER_VOLUME_MOVES",
  "This computer is not accepting new Volume replicas or host moves.",
)

export const acceptsVolumeMoves = admitVolumeMove.pipe(Effect.isSuccess)
