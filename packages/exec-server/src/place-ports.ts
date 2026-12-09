import {
  placeErrorFromVisor,
  type PlacePortConnection,
  type PlacePortDial,
  type PlacePortDialed,
} from "@outer/services/place"
import type { VisorError } from "@outermachines/visor/shared/errors"
import type { ExecPortDialed } from "@outermachines/visor/agent/ports"
import { Effect, type Scope } from "effect"

export const placePortDial =
  (
    connect: (
      port: number,
    ) => Effect.Effect<ExecPortDialed, VisorError, Scope.Scope>,
  ): PlacePortDial =>
  (port) =>
    connect(port).pipe(
      Effect.map((dialed): PlacePortDialed => {
        if (dialed.kind === "refused") return dialed
        const opened = dialed.connection
        const connection: PlacePortConnection = {
          write: (bytes) =>
            opened.write(bytes).pipe(Effect.mapError(placeErrorFromVisor)),
          end: opened.end.pipe(Effect.mapError(placeErrorFromVisor)),
          read: opened.read.pipe(Effect.mapError(placeErrorFromVisor)),
          close: opened.close,
        }
        return { kind: "open", connection }
      }),
      Effect.mapError(placeErrorFromVisor),
    )
