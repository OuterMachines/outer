import { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { leadOwnerId } from "@outer/gate/contracts/lead"
import type { SpaceFolderId } from "@outer/gate/contracts/space-folders"
import { Cause, Clock, Deferred, Effect, PubSub, Queue } from "effect"
import { volumeOperation } from "#outer/folders/volume"
import {
  scanVolumeHeads,
  type VolumeHeadHint,
} from "#outer/folders/volume-heads"
import { leadFeedMoved } from "#outer/lead/lead-feed-moved"
import { LeadConnections } from "#outer/lead/lead-connections"
import {
  afterGatewayStarted,
  untilGatewayStops,
} from "#outer/runtime/gateway-started"

type Copy = {
  readonly actor: VolumeHeadHint["actor"]
  readonly folderId: SpaceFolderId
  readonly version: string
  readonly generation: number
  readonly writer: string
  readonly operationId: string
  readonly stopped: Deferred.Deferred<void>
  due: number
  earliest: number
  delay: number
}

function transfer(copy: Copy) {
  return volumeOperation(
    copy.actor,
    copy.folderId,
    {
      protocol: 1,
      action: "advance",
      operationId: copy.operationId,
      generation: copy.generation,
    },
    Effect.void,
    copy.version,
  ).pipe(
    Effect.raceFirst(Deferred.await(copy.stopped)),
    Effect.map((value) => {
      if (!value) return "stop"
      if (!("kind" in value) || value.kind !== "replication") return "retry"
      return value.move.state === "copying" ? "continue" : "stop"
    }),
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.interrupt
        : Effect.logWarning(
            "A Volume copy was interrupted unexpectedly. Retrying after a delay.",
            { cause },
          ).pipe(Effect.as("retry" as const)),
    ),
  )
}

export function startVolumeReplication<R = never>(
  onPage: (
    page: readonly VolumeHeadHint[],
  ) => Effect.Effect<void, never, R> = () => Effect.void,
) {
  return Effect.gen(function* () {
    const database = yield* SqliteGatewayDatabase
    const connections = yield* LeadConnections
    const moved = yield* PubSub.subscribe(yield* leadFeedMoved(database))
    const wake = yield* Queue.sliding<void>(1)
    const rescan = yield* Queue.sliding<void>(1)
    const pending = new Map<string, Copy>()
    const active = new Set<string>()
    const reconnect = (owner: string, writer?: string) =>
      Effect.gen(function* () {
        for (const copy of pending.values()) {
          if (
            copy.actor.contextIdentityId !== owner ||
            (writer && writer !== copy.writer)
          )
            continue
          copy.due = copy.earliest
        }
        yield* Queue.offer(wake, undefined)
        yield* Queue.offer(rescan, undefined)
      })
    yield* PubSub.take(yield* connections.levelled).pipe(
      Effect.flatMap((owner) => reconnect(owner)),
      Effect.forever,
      Effect.forkScoped,
    )
    yield* PubSub.take(yield* connections.presence).pipe(
      Effect.flatMap(({ owner, computer, change }) =>
        change === "began"
          ? reconnect(leadOwnerId(owner), computer)
          : Effect.void,
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    const discover = Effect.gen(function* () {
      const missing = new Set(pending.keys())
      yield* scanVolumeHeads((page) =>
        Effect.gen(function* () {
          for (const { actor, catalog, here, version } of page) {
            const folderId = catalog.resource.id
            const key = actor.contextIdentityId + "/" + folderId
            const previous = pending.get(key)
            missing.delete(key)
            if (previous?.version === version) continue
            if (previous) {
              pending.delete(key)
              yield* Deferred.succeed(previous.stopped, undefined)
            }
            if (
              catalog.management?.action === "revoke" ||
              catalog.moves.some((move) => move.state === "switching")
            )
              continue
            const copy = catalog.moves.find(
              (move) =>
                move.state === "copying" &&
                move.destination === here &&
                move.generation === catalog.generation &&
                move.source === catalog.writer &&
                move.source !== here,
            )
            if (!copy) continue
            const retry =
              previous?.operationId === copy.operationId &&
              previous.generation === copy.generation &&
              previous.writer === copy.source
                ? previous
                : undefined
            pending.set(key, {
              actor,
              folderId,
              version,
              writer: copy.source,
              generation: copy.generation,
              operationId: copy.operationId,
              stopped: yield* Deferred.make<void>(),
              delay: retry?.delay ?? 0,
              due: retry?.due ?? 0,
              earliest: retry?.earliest ?? 0,
            })
          }
          if (page.length) yield* Queue.offer(wake, undefined)
          yield* onPage(page)
        }),
      )
      for (const key of missing) {
        const copy = pending.get(key)
        if (copy) {
          pending.delete(key)
          yield* Deferred.succeed(copy.stopped, undefined)
        }
      }
      yield* Queue.offer(wake, undefined)
    })
    yield* discover.pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.interrupt
          : Effect.logWarning(
              "Volume copies could not be checked on this computer.",
              { cause },
            ),
      ),
      Effect.andThen(Effect.sleep(750)),
      Effect.andThen(
        PubSub.take(moved).pipe(
          Effect.raceFirst(Queue.take(rescan)),
          Effect.timeoutOption("30 seconds"),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    )
    while (true) {
      const now = yield* Clock.currentTimeMillis
      let wait = 30_000
      const next: [string, Copy][] = []
      for (const [key, copy] of pending) {
        if (active.size + next.length >= 3) break
        if (active.has(key)) continue
        if (copy.due > now) {
          wait = Math.min(wait, copy.due - now)
          continue
        }
        next.push([key, copy])
      }
      for (const [key, copy] of next) {
        active.add(key)
        yield* transfer(copy).pipe(
          Effect.tap((outcome) =>
            Effect.gen(function* () {
              const finished = yield* Clock.currentTimeMillis
              if (pending.get(key) !== copy) return
              pending.delete(key)
              if (outcome === "stop") return
              copy.delay =
                outcome === "continue"
                  ? 0
                  : Math.min(15_000, Math.max(1_000, copy.delay * 2))
              copy.due = finished + copy.delay
              copy.earliest = finished + Math.min(1_000, copy.delay)
              pending.set(key, copy)
            }),
          ),
          Effect.ensuring(
            Effect.suspend(() => {
              active.delete(key)
              return Queue.offer(wake, undefined)
            }),
          ),
          Effect.forkScoped,
        )
      }
      yield* Queue.take(wake).pipe(Effect.timeoutOption(wait))
    }
  }).pipe(
    Effect.scoped,
    Effect.raceFirst(untilGatewayStops),
    afterGatewayStarted,
    Effect.forkScoped,
    Effect.asVoid,
  )
}
