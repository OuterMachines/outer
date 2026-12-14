import { withParkedCommandsReadFor } from "#outer/fleet/away-holder"
import { personRef } from "@outer/gate/contracts/context-identity"
import {
  type SpaceThreadGroupConversation,
  type SpaceThreadRow,
  type SpaceThreadScope,
  type SpaceThreadSnapshot,
  SpaceThreadSnapshotSchema,
  type SpaceThreadWindow,
} from "@outer/gate/contracts/space-thread"
import {
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
  type RuntimeRpcSpaceFollowParams,
  spaceViewHeldDigests,
  type SpaceViewChange,
  type SpaceViewHeld,
  type SpaceViewTask,
  type SpaceViewThreadsChange,
} from "@outer/gate/contracts/runtime-rpc"
import {
  spaceViewCatalogDigest,
  spaceViewContentDigest,
  spaceViewGroupDigest,
  spaceViewHeldOrder,
  spaceViewIndexDigest,
  spaceViewRecordDigest,
  spaceViewRowDigest,
  spaceViewRowMoves,
  spaceViewRowOf,
  spaceViewStartedDigest,
  spaceViewTaskOf,
  spaceViewThreadSummaryDigest,
  spaceViewWindowDigest,
} from "@outer/gate/contracts/space-view"
import { TaskViewSchema, type TaskView } from "@outer/gate/contracts/task"
import {
  type TaskThread,
  type TaskTranscript,
  TaskTranscriptSchema,
} from "@outer/gate/contracts/task-transcript"
import { SpaceProjectionService, type RuntimeEventEnvelope } from "@outer/gate"
import {
  Cause,
  Data,
  Duration,
  Effect,
  Fiber,
  Option,
  Queue,
  Schedule,
  Schema,
  Semaphore,
  Stream,
} from "effect"
import { taskTranscript } from "#outer/conversation/task-transcript"
import { ComputerAvailability } from "#outer/fleet/computer-availability"
import { conversationEntryKindHint } from "#outer/conversation/conversation-journal"
import {
  CONVERSATION_MODEL_CALL,
  CONVERSATION_TOOL_CALL,
  CONVERSATION_TOOL_CALL_HOOK,
  CONVERSATION_TOOL_INTENT,
} from "#outer/conversation/conversation-kinds"
import { PlacesChannels } from "#outer/execution-host/places-channel"
import { outgoingTaskView } from "#outer/gateway/http/responses"
import { jsonRpcNotification } from "#outer/gateway/http/runtime-rpc-dispatcher"
import { runtimeSocketEventStringProperty } from "#outer/gateway/http/runtime-socket-state"
import type { GatewaySocketConnection } from "#outer/gateway/http/types"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { spaceOperationContextForPerson } from "#outer/spaces/operation-context"
import { projectAuthenticatedPersonalTree } from "#outer/spaces/services/space-projection-runtime"
import { SpaceThreadProjectionService } from "#outer/spaces/thread/space-thread-projector"
import { TaskQueryService } from "#outer/task/queries/service"
import { viewerVisibleTask } from "#outer/task/queries/viewer-visible-task"
import { PERSON_TASK_WINDOW } from "#outer/task/projections/content"
import {
  callRemoteRoom,
  findJoinedRemoteSpaceRow,
} from "#outer/spaces/shared-rooms/guest-room-proxy"
import { asReadOnlySqliteWork } from "#outer/database/sqlite-transaction"
import { watchRemoteRoomSocket } from "#outer/spaces/shared-rooms/guest-room-socket"

export class SpaceViewRefused extends Data.TaggedError("SpaceViewRefused")<{
  readonly message: string
}> {}

const SPACE_VIEW_DRAIN_ABOVE_BYTES = 1024 * 1024

const SPACE_VIEW_PENDING_MOST = 1000

const SPACE_VIEW_READ_PAGE = 16

const SPACE_VIEW_LISTING_PAGE = 64

const SPACE_VIEW_FRAME_PAGE = 128

const pagesOf = <A>(items: ReadonlyArray<A>, size: number) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, page) =>
    items.slice(page * size, (page + 1) * size),
  )

const SPACE_VIEW_REREAD_KEY = "\u0000\u0000true\u0000reach"

const SPACE_VIEW_COALESCE = Duration.millis(60)
const SPACE_VIEW_ATTENDS_EVERY = Duration.seconds(20)

const taskEventTypes: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
])

const internalConversationKinds: ReadonlySet<string> = new Set([
  CONVERSATION_MODEL_CALL,
  CONVERSATION_TOOL_CALL,
  CONVERSATION_TOOL_INTENT,
  CONVERSATION_TOOL_CALL_HOOK,
])

type SpaceViewSignalKind =
  | "changed"
  | "conversation"
  | "conversation_internal"
  | "phase"

const signalKindWeight = (kind: SpaceViewSignalKind | undefined): number => {
  switch (kind) {
    case "phase":
      return 1
    case "conversation_internal":
      return 2
    case "conversation":
      return 3
    default:
      return 4
  }
}

type SpaceViewChangeSignal = {
  readonly taskId?: string | undefined
  readonly spaceId?: string | undefined
  readonly catalog: boolean
  readonly reach?: true
  readonly kind?: SpaceViewSignalKind | undefined
}

type ThreadFollow = {
  cursor: string
  summaryKey: string | undefined
  held: ReadonlyArray<string> | undefined
  own: string | undefined
  threads: Map<string, string> | undefined
  order: ReadonlyArray<string> | undefined
  covers: ReadonlySet<string> | undefined
}

const threadFollowOf = (
  cursor: string,
  summaryKey: string | undefined,
  held: ReadonlyArray<string> | undefined,
): ThreadFollow => ({
  cursor,
  summaryKey,
  held,
  own: undefined,
  threads: undefined,
  order: undefined,
  covers: undefined,
})

const coveredBy = (
  taskId: string,
  transcript: TaskTranscript,
  held: ReadonlyArray<string> | undefined,
): ReadonlySet<string> =>
  new Set([
    taskId,
    ...transcript.tasks,
    ...transcript.threads.flatMap((child) => [child.taskId, ...child.tasks]),
    ...(held ?? []),
  ])

const threadReached = (
  threadId: string,
  thread: ThreadFollow,
  changed: ReadonlySet<string> | undefined,
  internalOnly: ReadonlySet<string> | undefined,
  views: ReadonlyMap<string, Option.Option<TaskView>>,
) => {
  const covers = thread.covers
  if (changed === undefined || covers === undefined) return true
  if (internalOnly?.has(threadId) === true) return true
  for (const taskId of changed) {
    if (covers.has(taskId)) return true
    const view = views.get(taskId)
    if (view === undefined || Option.isNone(view)) return true
    if (view.value.rootRef.taskId === threadId) return true
    const continued = view.value.forkTurns?.fromTaskId
    if (continued !== undefined && covers.has(continued)) return true
    if (
      (view.value.lineage ?? []).some(
        (edge) => edge.relation === "parent" && covers.has(edge.taskRef.taskId),
      )
    )
      return true
  }
  return false
}

const ownSummaryOf = (transcript: TaskTranscript) =>
  JSON.stringify([transcript.anchor, transcript.tasks, transcript.resolved])

const threadsChangeOf = (
  thread: ThreadFollow,
  transcript: TaskTranscript,
): SpaceViewThreadsChange | undefined => {
  const children = transcript.threads
  const order = children.map((child) => child.taskId)
  const texts = new Map(
    children.map((child) => [child.taskId, JSON.stringify(child)] as const),
  )
  const known = thread.threads
  const knownOrder = thread.order
  thread.threads = texts
  thread.order = order
  if (known === undefined || knownOrder === undefined) {
    if (
      thread.summaryKey !== undefined &&
      thread.summaryKey === spaceViewThreadSummaryDigest(transcript)
    )
      return undefined
    return { changed: children, removed: [], order }
  }
  const changed: Array<TaskThread> = children.filter(
    (child) => known.get(child.taskId) !== texts.get(child.taskId),
  )
  const removed = [...known.keys()].filter((taskId) => !texts.has(taskId))
  const kept = knownOrder.filter((taskId) => texts.has(taskId))
  const derived = [
    ...kept,
    ...changed
      .map((child) => child.taskId)
      .filter((taskId) => !known.has(taskId)),
  ]
  const reordered =
    derived.length !== order.length ||
    derived.some((taskId, index) => taskId !== order[index])
  return changed.length === 0 && removed.length === 0 && !reordered
    ? undefined
    : { changed, removed, ...(reordered ? { order } : {}) }
}

type HeldRow =
  | { readonly kind: "sent"; readonly text: string }
  | { readonly kind: "held"; readonly digest: string }

const heldRowMatches = (
  held: HeldRow | undefined,
  text: string,
  row: SpaceThreadRow,
) =>
  held !== undefined &&
  (held.kind === "sent"
    ? held.text === text
    : held.digest === spaceViewRowDigest(row))

type SpaceFollow = {
  readonly slug: string
  readonly spaceId: string
  readonly remote: boolean
  spaceIds: ReadonlySet<string>
  scope: SpaceThreadScope | undefined
  window: SpaceThreadWindow | undefined
  started: Map<string, string> | undefined
  index: string | undefined
  windowed: string | undefined
  readonly threads: Map<string, ThreadFollow>
  tasks: ReadonlySet<string>
  contents: ReadonlySet<string>
  readonly records: Map<string, string>
  readonly contentDigests: Map<string, string>
  rows: Map<string, HeldRow> | undefined
  order: ReadonlyArray<string> | undefined
  group: string | undefined
  readonly pending: Set<string>
  owed: boolean
  catalogOwed: boolean
  listingOwed: boolean
}

const RemoteTranscriptEnvelopeSchema = Schema.Struct({
  data: TaskTranscriptSchema,
})

const RemoteSnapshotEnvelopeSchema = Schema.Struct({
  data: SpaceThreadSnapshotSchema,
})

const RemoteTaskViewsEnvelopeSchema = Schema.Struct({
  data: Schema.Struct({
    tasks: Schema.Array(
      Schema.Struct({
        taskId: Schema.String,
        task: TaskViewSchema,
      }),
    ),
  }),
})

type ResolvedSpaceIdentity = {
  readonly spaceId: string
  readonly remote: boolean
}

const firstEvidenceId = (event: RuntimeEventEnvelope) => {
  const refs = event.properties?.["evidenceRefs"]
  if (!Array.isArray(refs) || refs.length === 0) return undefined
  const first = refs[0]
  return typeof first === "object" &&
    first !== null &&
    "evidenceId" in first &&
    typeof first.evidenceId === "string"
    ? first.evidenceId
    : undefined
}

const changeOf = (
  event: RuntimeEventEnvelope,
): SpaceViewChangeSignal | undefined => {
  const spaceId =
    runtimeSocketEventStringProperty(event, "spaceId") ?? undefined
  if (event.type === RUNTIME_EVENT_SPACE_CHANGED) {
    const properties = event.properties ?? {}
    return properties["documents"] === true || properties["places"] === true
      ? undefined
      : { spaceId, catalog: true }
  }
  if (!taskEventTypes.has(event.type)) return undefined
  const taskId = runtimeSocketEventStringProperty(event, "taskId")
  if (taskId === null) return undefined
  if (event.type === RUNTIME_EVENT_TASK_ATTEMPT_PHASE)
    return { taskId, spaceId, catalog: false, kind: "phase" }
  if (event.type === RUNTIME_EVENT_TASK_CONVERSATION_ENTRY) {
    const evidenceId = firstEvidenceId(event)
    const entryKind =
      evidenceId === undefined
        ? undefined
        : conversationEntryKindHint(evidenceId)
    return {
      taskId,
      spaceId,
      catalog: false,
      kind:
        entryKind !== undefined && internalConversationKinds.has(entryKind)
          ? "conversation_internal"
          : "conversation",
    }
  }
  return { taskId, spaceId, catalog: false, kind: "changed" }
}

const wantedBy = (follow: SpaceFollow, change: SpaceViewChangeSignal) =>
  change.catalog ||
  (change.spaceId !== undefined && follow.spaceIds.has(change.spaceId)) ||
  (change.taskId !== undefined &&
    (follow.tasks.has(change.taskId) ||
      follow.contents.has(change.taskId) ||
      follow.threads.has(change.taskId)))

export function makeSpaceViewWatch(input: {
  readonly personId: string
  readonly connection: Effect.Effect<GatewaySocketConnection | null>
}) {
  return Effect.gen(function* () {
    const queries = yield* TaskQueryService
    const projection = yield* SpaceThreadProjectionService
    const viewer = personRef(input.personId)
    const reader = { kind: "person" as const, personId: input.personId }
    const follows = new Map<string, SpaceFollow>()
    const remoteSockets = new Map<string, Fiber.Fiber<void, unknown>>()
    const sequences = new Map<string, number>()
    const permit = yield* Semaphore.make(1)
    const pending = new Map<string, SpaceViewChangeSignal>()
    const changed = yield* Queue.sliding<true>(1)
    let registering = 0
    const signal = (change: SpaceViewChangeSignal) =>
      Effect.sync(() => {
        if (
          change.reach !== true &&
          registering === 0 &&
          ![...follows.values()].some((follow) => wantedBy(follow, change))
        )
          return
        if (pending.size >= SPACE_VIEW_PENDING_MOST) {
          pending.clear()
          for (const follow of follows.values()) {
            follow.owed = true
            follow.catalogOwed = true
            follow.listingOwed = true
          }
          pending.set(SPACE_VIEW_REREAD_KEY, { catalog: true, reach: true })
        }
        const key = `${change.taskId ?? ""}\u0000${change.spaceId ?? ""}\u0000${String(change.catalog)}\u0000${change.reach === true ? "reach" : ""}`
        const existing = pending.get(key)
        if (
          existing === undefined ||
          signalKindWeight(change.kind) >= signalKindWeight(existing.kind)
        )
          pending.set(key, change)
        Queue.offerUnsafe(changed, true)
      })
    const wake = Effect.sync(() => {
      Queue.offerUnsafe(changed, true)
    })
    const takePending = () => {
      const batch = [...pending.values()]
      pending.clear()
      return batch
    }

    const spaceIdOf = (slug: string) =>
      Effect.gen(function* () {
        const local = yield* standingSpaceIdOf(input.personId, slug).pipe(
          Effect.orElseSucceed(() => Option.none<string>()),
        )
        if (Option.isSome(local)) {
          const found: ResolvedSpaceIdentity = {
            spaceId: local.value,
            remote: false,
          }
          return found
        }
        const remote = yield* findJoinedRemoteSpaceRow(
          input.personId,
          slug,
        ).pipe(Effect.orElseSucceed(() => null))
        if (remote === null) return undefined
        const found: ResolvedSpaceIdentity = {
          spaceId: remote.spaceId,
          remote: true,
        }
        return found
      })

    const viewOf = (taskId: string) =>
      viewerVisibleTask({
        queries,
        taskId,
        ownerPrincipal: viewer,
        reader,
        window: PERSON_TASK_WINDOW,
      }).pipe(
        Effect.flatMap((found) =>
          Option.isNone(found)
            ? Effect.succeed(Option.none<TaskView>())
            : outgoingTaskView(found.value).pipe(Effect.map(Option.some)),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `The Space view could not read Task ${taskId}.`,
                cause,
              ).pipe(Effect.as(Option.none<TaskView>())),
        ),
      )

    const nextSeq = (slug: string) => {
      const seq = (sequences.get(slug) ?? 0) + 1
      sequences.set(slug, seq)
      return seq
    }

    const send = (frame: SpaceViewChange) =>
      input.connection.pipe(
        Effect.map((connection) => {
          if (connection !== null && !connection.closed)
            connection.sendLive(jsonRpcNotification("space.view", frame))
        }),
      )

    const transcriptsOf = (
      follow: SpaceFollow,
      changed: ReadonlySet<string> | undefined,
      internalOnly: ReadonlySet<string> | undefined,
      views: ReadonlyMap<string, Option.Option<TaskView>>,
    ) =>
      Effect.gen(function* () {
        const transcripts: Array<SpaceViewChange["transcripts"][number]> = []
        for (const [taskId, thread] of follow.threads) {
          if (!threadReached(taskId, thread, changed, internalOnly, views))
            continue
          const after = thread.cursor
          const read = follow.remote
            ? yield* callRemoteRoom({
                personId: input.personId,
                spaceRef: follow.spaceId,
                method: "GET",
                path: `/tasks/${encodeURIComponent(taskId)}/transcript?after=${encodeURIComponent(after)}${
                  thread.held && thread.held.length > 0
                    ? `&threads=${encodeURIComponent(thread.held.join(","))}`
                    : ""
                }`,
              }).pipe(
                Effect.map((called) => {
                  if (called.status !== 200)
                    return Option.none<TaskTranscript>()
                  return Option.map(
                    Schema.decodeUnknownOption(RemoteTranscriptEnvelopeSchema)(
                      called.body,
                    ),
                    (decoded) => decoded.data,
                  )
                }),
                Effect.orElseSucceed(() => Option.none<TaskTranscript>()),
              )
            : yield* taskTranscript({
                taskId,
                reader,
                includeJobs: true,
                after,
                ...(thread.held === undefined ? {} : { threads: thread.held }),
              }).pipe(
                Effect.map(Option.some),
                Effect.catchCause((cause) =>
                  Cause.hasInterruptsOnly(cause)
                    ? Effect.failCause(cause)
                    : Effect.logWarning(
                        `The Space view stopped following thread ${taskId}: it could not be read.`,
                        cause,
                      ).pipe(
                        Effect.andThen(
                          Effect.sync(() => {
                            follow.threads.delete(taskId)
                          }),
                        ),
                        Effect.as(Option.none<TaskTranscript>()),
                      ),
                ),
              )
          if (Option.isNone(read)) continue
          const transcript = read.value
          const first = thread.threads === undefined
          const threads = threadsChangeOf(thread, transcript)
          const own = ownSummaryOf(transcript)
          const ownChanged = first ? threads !== undefined : own !== thread.own
          thread.own = own
          if (
            transcript.items.length > 0 ||
            transcript.cursor !== after ||
            threads !== undefined ||
            ownChanged
          ) {
            const { threads: _whole, ...since } = transcript
            transcripts.push({
              taskId,
              after,
              transcript: since,
              ...(threads === undefined ? {} : { threads }),
            })
          }
          thread.cursor = transcript.cursor
          if (thread.held !== undefined)
            thread.held = [
              ...new Set([
                ...thread.held,
                ...transcript.threads.map((child) => child.taskId),
              ]),
            ]
          thread.covers = coveredBy(taskId, transcript, thread.held)
        }
        return transcripts
      })

    const rowsChangeOf = (
      follow: SpaceFollow,
      snapshotRows: ReadonlyArray<SpaceThreadRow>,
    ): SpaceViewChange["rows"] => {
      const known = follow.rows
      const rows = snapshotRows.map(spaceViewRowOf)
      const next = new Map<string, HeldRow>()
      const changed: Array<SpaceThreadRow> = []
      for (const row of rows) {
        const text = JSON.stringify(row)
        next.set(row.rowId, { kind: "sent", text })
        if (!heldRowMatches(known?.get(row.rowId), text, row)) changed.push(row)
      }
      const removed =
        known === undefined
          ? []
          : [...known.keys()].filter((rowId) => !next.has(rowId))
      const order = rows.map((row) => row.rowId)
      const held =
        follow.order === undefined
          ? undefined
          : spaceViewHeldOrder(
              follow.order,
              removed,
              changed.map((row) => row.rowId),
            )
      const moves =
        held === undefined ? undefined : spaceViewRowMoves(held, order)
      follow.rows = next
      follow.order = order
      if (changed.length === 0 && removed.length === 0 && moves?.length === 0)
        return undefined
      if (moves === undefined || moves.length * 2 >= order.length)
        return { changed, removed, order }
      return moves.length === 0
        ? { changed, removed }
        : { changed, removed, moves }
    }

    const groupChangeOf = (
      follow: SpaceFollow,
      group: SpaceThreadGroupConversation | undefined,
    ): SpaceViewChange["groupConversation"] => {
      const digest = spaceViewGroupDigest(group)
      if (follow.group === digest) return undefined
      const first = follow.group === undefined
      follow.group = digest
      return first && group === undefined ? undefined : (group ?? null)
    }

    const startedChangeOf = (
      follow: SpaceFollow,
      snapshot: SpaceThreadSnapshot,
    ): SpaceViewChange["started"] => {
      if (follow.window === undefined) return undefined
      const known = follow.started
      const next = new Map<string, string>()
      const changed = (snapshot.tasks ?? []).filter((facts) => {
        const digest = spaceViewStartedDigest(facts)
        next.set(facts.taskId, digest)
        return known?.get(facts.taskId) !== digest
      })
      const removed =
        known === undefined
          ? []
          : [...known.keys()].filter((taskId) => !next.has(taskId))
      follow.started = next
      return changed.length === 0 && removed.length === 0
        ? undefined
        : { changed, removed }
    }

    const indexChangeOf = (
      follow: SpaceFollow,
      snapshot: SpaceThreadSnapshot,
    ): SpaceViewChange["index"] => {
      if (follow.window === undefined) return undefined
      const digest = spaceViewIndexDigest(snapshot.index)
      if (follow.index === digest) return undefined
      follow.index = digest
      return snapshot.index ?? null
    }

    const windowChangeOf = (
      follow: SpaceFollow,
      snapshot: SpaceThreadSnapshot,
    ): SpaceViewChange["window"] => {
      if (follow.window === undefined || snapshot.window === undefined)
        return undefined
      const digest = spaceViewWindowDigest(snapshot.window)
      if (follow.windowed === digest) return undefined
      follow.windowed = digest
      return snapshot.window
    }

    const scopeViewOf = (follow: SpaceFollow, scope: SpaceThreadScope) =>
      (follow.remote
        ? callRemoteRoom({
            personId: input.personId,
            spaceRef: follow.spaceId,
            method: "POST",
            path: "/snapshots",
            body: {
              scope,
              ...(follow.window !== undefined ? { window: follow.window } : {}),
            },
          }).pipe(
            Effect.flatMap((called) => {
              if (called.status !== 200) {
                return Effect.fail(
                  new Error(`Remote snapshot HTTP ${called.status}`),
                )
              }
              const decoded = Schema.decodeUnknownOption(
                RemoteSnapshotEnvelopeSchema,
              )(called.body)
              if (Option.isNone(decoded)) {
                return Effect.fail(new Error("Missing remote snapshot data"))
              }
              return Effect.succeed(decoded.value.data)
            }),
          )
        : projection.project({ viewer, scope, window: follow.window })
      ).pipe(
        Effect.map((snapshot) => ({
          rows: rowsChangeOf(follow, snapshot.rows),
          groupConversation: groupChangeOf(follow, snapshot.groupConversation),
          started: startedChangeOf(follow, snapshot),
          index: indexChangeOf(follow, snapshot),
          window: windowChangeOf(follow, snapshot),
        })),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `The Space view could not project the thread rows of ${follow.slug}.`,
                cause,
              ).pipe(Effect.as(undefined)),
        ),
      )

    const viewsAhead = (
      taskIds: ReadonlyArray<string>,
      views: Map<string, Option.Option<TaskView>>,
    ) =>
      queries
        .getTasksForOwner({
          taskIds,
          ownerPrincipal: viewer,
          reader,
          window: PERSON_TASK_WINDOW,
        })
        .pipe(
          Effect.flatMap((owned) =>
            Effect.forEach(owned, ([taskId, view]) =>
              outgoingTaskView(view).pipe(
                Effect.map((sent) => {
                  views.set(taskId, Option.some(sent))
                }),
              ),
            ).pipe(
              withParkedCommandsReadFor([...owned].map(([taskId]) => taskId)),
            ),
          ),
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.failCause(cause)
              : Effect.logDebug(
                  "The Space view read its Tasks one at a time because reading them together failed.",
                  cause,
                ),
          ),
        )

    const remoteViewsAhead = (
      follow: SpaceFollow,
      taskIds: ReadonlyArray<string>,
      views: Map<string, Option.Option<TaskView>>,
    ) =>
      callRemoteRoom({
        personId: input.personId,
        spaceRef: follow.spaceId,
        method: "POST",
        path: "/tasks/views",
        body: { taskIds, view: "person" },
      }).pipe(
        Effect.tap((called) =>
          Effect.sync(() => {
            if (called.status === 200) {
              const decoded = Schema.decodeUnknownOption(
                RemoteTaskViewsEnvelopeSchema,
              )(called.body)
              if (Option.isSome(decoded)) {
                for (const item of decoded.value.data.tasks) {
                  views.set(item.taskId, Option.some(item.task))
                }
              }
            }
            for (const id of taskIds) {
              if (!views.has(id)) views.set(id, Option.none())
            }
          }),
        ),
        Effect.asVoid,
        Effect.catch(() =>
          Effect.sync(() => {
            for (const id of taskIds) {
              if (!views.has(id)) views.set(id, Option.none())
            }
          }),
        ),
      )

    const recordsOf = (
      follow: SpaceFollow,
      taskIds: ReadonlySet<string>,
      views: Map<string, Option.Option<TaskView>>,
    ) =>
      Effect.gen(function* () {
        const unread = [...taskIds].filter((taskId) => !views.has(taskId))
        if (follow.remote && unread.length > 0) {
          for (const page of pagesOf(unread, SPACE_VIEW_READ_PAGE)) {
            yield* remoteViewsAhead(follow, page, views)
            yield* Effect.yieldNow
          }
        } else if (unread.length > 1) {
          for (const page of pagesOf(unread, SPACE_VIEW_READ_PAGE)) {
            yield* viewsAhead(page, views)
            yield* Effect.yieldNow
          }
        }
        const records: Array<SpaceViewTask> = []
        const queue = [...taskIds]
        const visited = new Set<string>()
        const referencedIds = new Set<string>()
        for (
          let taskId = queue.shift();
          taskId !== undefined;
          taskId = queue.shift()
        ) {
          if (visited.has(taskId)) continue
          visited.add(taskId)
          if (visited.size % SPACE_VIEW_READ_PAGE === 0) yield* Effect.yieldNow
          const known = views.get(taskId)
          const view =
            known ??
            (follow.remote ? Option.none<TaskView>() : yield* viewOf(taskId))
          views.set(taskId, view)
          if (Option.isNone(view)) continue
          const inView =
            referencedIds.has(taskId) ||
            follow.spaceIds.has(view.value.spaceRef.spaceId) ||
            follow.tasks.has(taskId) ||
            follow.contents.has(taskId)
          if (!inView) continue
          const child =
            view.value.lineage?.some((edge) => edge.relation === "parent") ===
            true
          const wantsContent =
            follow.contents.has(taskId) ||
            (child && !follow.records.has(taskId))
          const content = wantsContent
            ? spaceViewContentDigest(view.value.content)
            : undefined
          const withContent =
            content !== undefined &&
            follow.contentDigests.get(taskId) !== content
          const record = spaceViewTaskOf(view.value)
          const digest = spaceViewRecordDigest(record)
          if (!withContent && follow.records.get(taskId) === digest) continue
          follow.records.set(taskId, digest)
          if (withContent && content !== undefined)
            follow.contentDigests.set(taskId, content)
          for (const referenced of [
            ...record.dependsOn.map((dependency) => dependency.taskId),
            ...(record.waitingOn ?? []),
          ])
            if (!follow.records.has(referenced)) {
              follow.pending.delete(referenced)
              referencedIds.add(referenced)
              queue.push(referenced)
            }
          records.push(
            withContent ? { ...record, content: view.value.content } : record,
          )
        }
        return records
      })

    const listingOf = (follow: SpaceFollow) =>
      Effect.forEach(
        [...follow.spaceIds],
        (spaceId) =>
          queries
            .listTaskRootRefsForOwner({ ownerPrincipal: viewer, spaceId })
            .pipe(
              Effect.flatMap((rootRefs) =>
                Effect.forEach(
                  pagesOf(rootRefs, SPACE_VIEW_LISTING_PAGE),
                  (page) =>
                    queries
                      .listTaskSummariesForRootOwners({
                        roots: page.map((rootRef) => ({
                          rootRef,
                          ownerPrincipal: viewer,
                        })),
                      })
                      .pipe(
                        Effect.map((summaries) =>
                          summaries.map((summary) => summary.taskId),
                        ),
                        Effect.tap(() => Effect.yieldNow),
                      ),
                  { concurrency: 1 },
                ),
              ),
            ),
        { concurrency: 1 },
      ).pipe(
        Effect.map((lists) => lists.flat(2)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `The Space view could not list the Tasks of ${follow.slug} after dropping its waiting changes.`,
                cause,
              ).pipe(Effect.as([])),
        ),
      )

    const drained = input.connection.pipe(
      Effect.flatMap((connection) =>
        connection === null ||
        connection.queued() <= SPACE_VIEW_DRAIN_ABOVE_BYTES
          ? Effect.void
          : connection.drained,
      ),
    )

    const closing = input.connection.pipe(
      Effect.map((connection) => connection !== null && connection.closed),
    )

    const flushFollow = (
      follow: SpaceFollow,
      batch: ReadonlyArray<SpaceViewChangeSignal>,
      views: Map<string, Option.Option<TaskView>>,
    ) =>
      Effect.gen(function* () {
        const relevant = batch.filter((change) => wantedBy(follow, change))
        const owed = follow.owed
        const reach = batch.some((change) => change.reach === true)
        if (
          relevant.length === 0 &&
          !owed &&
          !reach &&
          follow.pending.size === 0
        )
          return
        follow.owed = false
        const listingOwed = follow.listingOwed
        follow.listingOwed = false
        const listed = listingOwed ? yield* listingOf(follow) : []
        const taskIds = new Set([
          ...listed,
          ...(reach ? follow.records.keys() : []),
          ...follow.pending,
          ...relevant.flatMap((change) =>
            change.taskId === undefined ? [] : [change.taskId],
          ),
        ])
        follow.pending.clear()
        const pages = pagesOf([...taskIds], SPACE_VIEW_FRAME_PAGE)
        const lastPage = pages.pop() ?? []
        for (const page of pages) {
          const paged = yield* recordsOf(follow, new Set(page), views)
          if (paged.length > 0)
            yield* send({
              spaceSlug: follow.slug,
              spaceId: follow.spaceId,
              seq: nextSeq(follow.slug),
              tasks: paged,
              transcripts: [],
              catalog: false,
              resync: false,
            })
          yield* drained
          if (yield* closing) return
        }
        const tasks = yield* recordsOf(follow, new Set(lastPage), views)
        const fullRefresh = owed || reach || listingOwed
        const fullTaskIds = new Set<string>(listed)
        const internalTaskIds = new Set<string>()
        let scopeTouched = fullRefresh
        let transcriptsTouched = fullRefresh
        for (const change of relevant) {
          if (change.catalog) continue
          if (change.kind === "phase") continue
          if (change.kind === "conversation_internal") {
            if (change.taskId !== undefined) {
              internalTaskIds.add(change.taskId)
              if (follow.threads.has(change.taskId)) transcriptsTouched = true
            }
            continue
          }
          scopeTouched = true
          transcriptsTouched = true
          if (change.taskId !== undefined) fullTaskIds.add(change.taskId)
        }
        const transcripts = transcriptsTouched
          ? yield* transcriptsOf(
              follow,
              fullRefresh ? undefined : fullTaskIds,
              fullRefresh ? undefined : internalTaskIds,
              views,
            )
          : []
        const scoped =
          follow.scope !== undefined &&
          (scopeTouched || follow.rows === undefined)
            ? yield* scopeViewOf(follow, follow.scope)
            : undefined
        const rows = scoped?.rows
        const groupConversation = scoped?.groupConversation
        const started = scoped?.started
        const index = scoped?.index
        const window = scoped?.window
        const catalog =
          follow.catalogOwed || relevant.some((change) => change.catalog)
        follow.catalogOwed = false
        if (
          tasks.length === 0 &&
          transcripts.length === 0 &&
          rows === undefined &&
          groupConversation === undefined &&
          started === undefined &&
          index === undefined &&
          window === undefined &&
          !catalog
        )
          return
        yield* send({
          spaceSlug: follow.slug,
          spaceId: follow.spaceId,
          seq: nextSeq(follow.slug),
          tasks,
          transcripts,
          rows,
          groupConversation,
          started,
          index,
          window,
          catalog,
          resync: false,
        })
      }).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : Effect.logWarning(
                `The Space view of ${follow.slug} could not be sent.`,
                cause,
              ),
        ),
      )

    const flush = (batch: ReadonlyArray<SpaceViewChangeSignal>) =>
      Effect.gen(function* () {
        const views = new Map<string, Option.Option<TaskView>>()
        for (const follow of follows.values()) {
          yield* drained
          if (yield* closing) return
          yield* permit.withPermit(
            Effect.suspend(() =>
              follows.get(follow.slug) === follow
                ? flushFollow(follow, batch, views)
                : Effect.void,
            ),
          )
        }
      })

    yield* Effect.forever(
      Effect.gen(function* () {
        yield* Queue.take(changed)
        yield* Effect.sleep(SPACE_VIEW_COALESCE)
        yield* drained
        yield* Queue.clear(changed)
        const batch = takePending()
        if (!(yield* closing)) yield* asReadOnlySqliteWork(flush(batch))
      }),
    ).pipe(Effect.forkScoped)

    const feed = yield* Effect.serviceOption(PlacesChannels)
    if (Option.isSome(feed))
      yield* feed.value.reachChanged.pipe(
        Stream.runForEach(() =>
          follows.size === 0
            ? Effect.void
            : signal({ catalog: false, reach: true }),
        ),
        Effect.forkScoped,
      )
    const availability = yield* Effect.serviceOption(ComputerAvailability)
    if (Option.isSome(availability)) {
      yield* availability.value.reachShown.pipe(
        Stream.runForEach(() =>
          follows.size === 0
            ? Effect.void
            : signal({ catalog: false, reach: true }),
        ),
        Effect.forkScoped,
      )
      yield* Effect.suspend(() =>
        availability.value.attendAgain(
          [...follows.values()].flatMap((follow) => [...follow.records.keys()]),
        ),
      ).pipe(
        Effect.repeat(Schedule.spaced(SPACE_VIEW_ATTENDS_EVERY)),
        Effect.forkScoped,
      )
    }

    const catalogDigest = Effect.gen(function* () {
      const spaces = yield* Effect.serviceOption(SpaceProjectionService)
      if (Option.isNone(spaces)) return undefined
      const context = spaceOperationContextForPerson(input.personId)
      const [list, tree] = yield* Effect.all(
        [spaces.value.list(context), projectAuthenticatedPersonalTree(context)],
        { concurrency: 2 },
      )
      return spaceViewCatalogDigest(list, tree)
    }).pipe(
      Effect.catchCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.failCause(cause)
          : Effect.logWarning(
              "The Space view could not read the Space list to compare it with the client's.",
              cause,
            ).pipe(Effect.as(undefined)),
      ),
    )

    const catalogChanged = (held: string) =>
      catalogDigest.pipe(Effect.map((current) => current !== held))

    const seeded = (
      current: SpaceFollow,
      params: RuntimeRpcSpaceFollowParams,
      held: SpaceViewHeld,
      fresh: boolean,
      freshView: boolean,
    ) => {
      for (const [taskId, record] of spaceViewHeldDigests(
        params.tasks,
        held.tasks,
      ))
        if (fresh || !current.records.has(taskId))
          current.records.set(taskId, record)
      if (fresh)
        for (const [taskId, content] of spaceViewHeldDigests(
          params.contents,
          held.contents,
        ))
          current.contentDigests.set(taskId, content)
      if (!freshView) return
      if (held.rows !== undefined && params.scope !== undefined) {
        current.rows = new Map(
          held.rows.map(([rowId, digest]) => [rowId, { kind: "held", digest }]),
        )
        current.order = held.rows.map(([rowId]) => rowId)
      }
      if (held.group !== undefined) current.group = held.group
      if (params.window !== undefined) {
        if (held.started !== undefined)
          current.started = new Map(
            held.started.map(([taskId, digest]) => [taskId, digest]),
          )
        if (held.index !== undefined) current.index = held.index
        if (held.window !== undefined) current.windowed = held.window
      }
    }

    const register = (params: RuntimeRpcSpaceFollowParams) =>
      Effect.gen(function* () {
        const resolved = yield* spaceIdOf(params.spaceSlug)
        if (resolved === undefined)
          return yield* Effect.fail(
            new SpaceViewRefused({
              message: `Space ${params.spaceSlug} is not one of this person's Spaces.`,
            }),
          )
        const { spaceId, remote } = resolved
        const subtree = yield* Effect.forEach(params.spaces, spaceIdOf)
        const spaceIds = new Set([
          spaceId,
          ...subtree.flatMap((item) =>
            item === undefined ? [] : [item.spaceId],
          ),
        ])
        const starts = params.reset || !follows.has(params.spaceSlug)
        const catalogOwed =
          params.held?.catalog !== undefined && starts
            ? yield* catalogChanged(params.held.catalog)
            : params.reset
        yield* permit.withPermit(
          Effect.gen(function* () {
            const known = params.reset
              ? undefined
              : follows.get(params.spaceSlug)
            const current: SpaceFollow = known ?? {
              slug: params.spaceSlug,
              spaceId,
              remote,
              spaceIds,
              scope: params.scope,
              window: params.window,
              started: undefined,
              index: undefined,
              windowed: undefined,
              threads: new Map(),
              tasks: new Set(),
              contents: new Set(),
              records: new Map(),
              contentDigests: new Map(),
              rows: undefined,
              order: undefined,
              group: undefined,
              pending: new Set(),
              owed: true,
              catalogOwed,
              listingOwed: false,
            }
            const viewMoved =
              known !== undefined &&
              (JSON.stringify(known.scope) !== JSON.stringify(params.scope) ||
                JSON.stringify(known.window) !== JSON.stringify(params.window))
            if (viewMoved) {
              current.rows = undefined
              current.order = undefined
              current.group = undefined
              current.started = undefined
              current.index = undefined
              current.windowed = undefined
            }
            current.spaceIds = spaceIds
            current.scope = params.scope
            current.window = params.window
            if (params.held !== undefined)
              seeded(
                current,
                params,
                params.held,
                known === undefined,
                known === undefined ||
                  (viewMoved && params.window !== undefined),
              )
            for (const taskId of [...params.tasks, ...params.contents])
              if (!current.tasks.has(taskId) && !current.contents.has(taskId))
                current.pending.add(taskId)
            const heldContents =
              params.held === undefined
                ? new Map<string, string>()
                : spaceViewHeldDigests(params.contents, params.held.contents)
            for (const taskId of params.contents)
              if (!current.contents.has(taskId)) {
                const content = heldContents.get(taskId)
                if (content === undefined) current.contentDigests.delete(taskId)
                else current.contentDigests.set(taskId, content)
                current.pending.add(taskId)
              }
            current.tasks = new Set(params.tasks)
            current.contents = new Set(params.contents)
            const followed = new Set<string>(
              params.threads.map((thread) => thread.taskId),
            )
            for (const taskId of current.threads.keys())
              if (!followed.has(taskId)) current.threads.delete(taskId)
            for (const thread of params.threads) {
              const known = current.threads.get(thread.taskId)
              if (known !== undefined) {
                if (thread.threads !== undefined)
                  known.held = [
                    ...new Set([...(known.held ?? []), ...thread.threads]),
                  ]
                continue
              }
              current.threads.set(
                thread.taskId,
                threadFollowOf(thread.cursor, thread.summary, thread.threads),
              )
              current.owed = true
            }
            if (current.rows === undefined && current.scope !== undefined)
              current.owed = true
            follows.set(params.spaceSlug, current)
            if (remote && !remoteSockets.has(params.spaceSlug)) {
              const fiber = yield* watchRemoteRoomSocket({
                personId: input.personId,
                spaceId,
                onSignal: (remoteSignal) =>
                  signal({
                    spaceId: remoteSignal.spaceId,
                    ...(remoteSignal.taskId !== undefined
                      ? { taskId: remoteSignal.taskId }
                      : {}),
                    catalog: remoteSignal.catalog,
                    reach: true,
                  }),
              }).pipe(Effect.forkScoped)
              remoteSockets.set(params.spaceSlug, fiber)
            }
          }),
        )
        return spaceId
      })

    const follow = (params: RuntimeRpcSpaceFollowParams) =>
      Effect.gen(function* () {
        registering += 1
        yield* register(params).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              registering -= 1
            }),
          ),
        )
        return yield* wake
      })

    const unfollow = (spaceSlug: string) =>
      Effect.gen(function* () {
        const remoteFiber = yield* permit.withPermit(
          Effect.sync(() => {
            follows.delete(spaceSlug)
            const fiber = remoteSockets.get(spaceSlug)
            if (fiber !== undefined) remoteSockets.delete(spaceSlug)
            return fiber
          }),
        )
        if (remoteFiber !== undefined) {
          yield* Fiber.interrupt(remoteFiber).pipe(Effect.ignore)
        }
      })

    const observe = (event: RuntimeEventEnvelope) =>
      Effect.suspend(() => {
        if (follows.size === 0 && registering === 0) return Effect.void
        const change = changeOf(event)
        return change === undefined ? Effect.void : signal(change)
      })

    return { follow, unfollow, observe }
  })
}
