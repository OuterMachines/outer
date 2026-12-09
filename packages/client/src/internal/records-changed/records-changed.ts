import {
  RECORDS_CHANGED_COMPUTERS_SUBJECT,
  RUNTIME_EVENT_RECORDS_CHANGED,
} from "@outer/gate/contracts/runtime-rpc"
import {
  Clock,
  Duration,
  Effect,
  Option,
  Queue,
  Schema,
  type Scope,
} from "effect"

export type LiveEvent = {
  readonly type: string
  readonly properties?: unknown
}

export type SocketPosition = {
  readonly connectionId: string
  readonly seq: number
}

export type SocketRead = {
  readonly covers: SocketPosition | null
}

export interface SocketReadsSource {
  readonly position?: () => SocketPosition | null
  readonly subscribeReads?: (listener: (read: SocketRead) => void) => () => void
}

export interface LiveChangeSource extends SocketReadsSource {
  readonly subscribe: (listener: (event: LiveEvent) => void) => () => void
  readonly subscribeResumed?: (listener: () => void) => () => void
}

export interface SocketReads extends Required<SocketReadsSource> {
  readonly report: (read: SocketRead) => void
}

export const makeSocketReads = (socket: {
  readonly position: () => SocketPosition | null
}): SocketReads => {
  const listeners = new Set<(read: SocketRead) => void>()
  return {
    position: () => socket.position(),
    report: (read) => {
      for (const listener of listeners) listener(read)
    },
    subscribeReads: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

const lowerCover = (
  held: SocketPosition | null | undefined,
  covers: SocketPosition | null,
): SocketPosition | null =>
  held === undefined
    ? covers
    : held === null ||
        covers === null ||
        held.connectionId !== covers.connectionId
      ? null
      : covers.seq < held.seq
        ? covers
        : held

const RecordsChangedSchema = Schema.Struct({
  scope: Schema.Literals(["person", "space"]),
  spaceId: Schema.optional(Schema.String),
  subjects: Schema.Array(Schema.String),
  more: Schema.Boolean,
})

const recordsChangedOf = (event: LiveEvent) =>
  event.type === RUNTIME_EVENT_RECORDS_CHANGED
    ? Schema.decodeUnknownOption(RecordsChangedSchema)(event.properties)
    : Option.none()

export const personRecordsChangedWhere = (
  event: LiveEvent,
  matches: (subject: string) => boolean,
) =>
  Option.exists(
    recordsChangedOf(event),
    (changed) =>
      changed.scope === "person" &&
      (changed.more || changed.subjects.some(matches)),
  )

export const personRecordsChanged = (event: LiveEvent, subject: string) =>
  personRecordsChangedWhere(event, (changed) => changed === subject)

export const spaceRecordsChanged = (
  event: LiveEvent,
  subject: string,
  spaceId?: string,
) =>
  Option.exists(
    recordsChangedOf(event),
    (changed) =>
      changed.scope === "space" &&
      (spaceId === undefined || changed.spaceId === spaceId) &&
      (changed.more || changed.subjects.includes(subject)),
  )

export const personComputersChanged = (event: LiveEvent) =>
  personRecordsChanged(event, RECORDS_CHANGED_COMPUTERS_SUBJECT)

const LIVE_CHANGES_SETTLE = Duration.millis(100)

type LiveChangesPacing = {
  readonly window?: Duration.Input
  readonly readsAtOnce?: boolean
}

export const watchLiveChanges = (
  live: LiveChangeSource,
  matches: (event: LiveEvent) => boolean,
  pacing: LiveChangesPacing = {},
): Effect.Effect<Effect.Effect<void>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const wakes = yield* Queue.dropping<void>(1)
    const position = () => live.position?.() ?? null
    let since = position()
    let connectionId = since?.connectionId ?? null
    let wanted: SocketPosition | "unplaced" | null = null
    let resumed = false
    let readsCover: SocketPosition | null | undefined = undefined
    let returnedAt = Number.NEGATIVE_INFINITY
    const window = Duration.toMillis(
      Duration.fromInputUnsafe(pacing.window ?? LIVE_CHANGES_SETTLE),
    )
    const wake = () => {
      Queue.offerUnsafe(wakes, undefined)
    }
    const uncovered = () => {
      if (resumed) return true
      if (wanted === null) return false
      if (wanted === "unplaced") return true
      const covers = readsCover === undefined ? since : readsCover
      return (
        covers === null ||
        covers.connectionId !== wanted.connectionId ||
        wanted.seq > covers.seq
      )
    }
    yield* Effect.acquireRelease(
      Effect.sync(() => [
        live.subscribe((event) => {
          const at = position()
          if (at !== null && at.connectionId !== connectionId) {
            if (connectionId !== null && live.subscribeResumed === undefined) {
              resumed = true
              wake()
            }
            connectionId = at.connectionId
          }
          if (!matches(event)) return
          wanted = wanted === "unplaced" ? wanted : (at ?? "unplaced")
          wake()
        }),
        live.subscribeResumed?.(() => {
          resumed = true
          wake()
        }) ?? (() => undefined),
        live.subscribeReads?.((read) => {
          readsCover = lowerCover(readsCover, read.covers)
        }) ?? (() => undefined),
      ]),
      (releases) =>
        Effect.sync(() => {
          for (const release of releases) release()
        }),
    )
    return Effect.gen(function* () {
      while (!uncovered()) yield* Queue.take(wakes)
      const wait =
        pacing.readsAtOnce === true
          ? Math.min(
              window,
              window - ((yield* Clock.currentTimeMillis) - returnedAt),
            )
          : window
      if (wait > 0) yield* Effect.sleep(wait)
      yield* Queue.clear(wakes)
      since = position()
      wanted = null
      resumed = false
      readsCover = undefined
      returnedAt = yield* Clock.currentTimeMillis
    })
  })
