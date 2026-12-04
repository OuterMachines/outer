import type { Projection, ProjectionSnapshot } from "@outer/constellation"
import { Duration, Effect, Schema, Scope, Stream } from "effect"

import type { OuterHostConnectivityService } from "#host"

const connectionNoticeGrace = Duration.seconds(2)

export const OuterClientConnectionNoticeStateSchema = Schema.Struct({
  reconnecting: Schema.Boolean,
})

type ConnectionNoticeSnapshot = ProjectionSnapshot<
  typeof OuterClientConnectionNoticeStateSchema
>

export interface OuterClientConnectionNotice {
  readonly projection: Projection<typeof OuterClientConnectionNoticeStateSchema>
  readonly retry: () => void
}

const noticeSnapshot = (
  version: number,
  reconnecting: boolean,
): ConnectionNoticeSnapshot =>
  Object.freeze({ version, value: Object.freeze({ reconnecting }) })

export const makeOuterClientConnectionNotice = (
  connectivity: OuterHostConnectivityService,
): Effect.Effect<OuterClientConnectionNotice, never, Scope.Scope> =>
  Effect.gen(function* () {
    let snapshot = noticeSnapshot(0, false)
    const listeners = new Set<() => void>()
    const publish = (reconnecting: boolean) =>
      Effect.sync(() => {
        if (snapshot.value.reconnecting === reconnecting) return
        snapshot = noticeSnapshot(snapshot.version + 1, reconnecting)
        for (const listener of Array.from(listeners)) listener()
      })
    yield* connectivity.changes.pipe(
      Stream.map((hint) => hint.connected),
      Stream.changes,
      Stream.switchMap((connected) =>
        connected
          ? Stream.succeed(false)
          : Stream.fromEffect(
              Effect.sleep(connectionNoticeGrace).pipe(Effect.as(true)),
            ),
      ),
      Stream.runForEach(publish),
      Effect.forkScoped,
    )
    const projection: Projection<
      typeof OuterClientConnectionNoticeStateSchema
    > = Object.freeze({
      id: "outer.client.connection-notice",
      schema: OuterClientConnectionNoticeStateSchema,
      getSnapshot: () => snapshot,
      subscribe: (listener: () => void) => {
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
        }
      },
    })
    return Object.freeze({
      projection,
      retry: () => {
        Effect.runFork(connectivity.retry)
      },
    })
  })
