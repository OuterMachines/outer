import {
  COMPUTER_PLACES_PROVISIONING_SUBJECT_PREFIX,
  RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT,
  RECORDS_CHANGED_VM_SETUP_SUBJECT,
  RUNTIME_EVENT_SPACE_CHANGED,
  RUNTIME_EVENT_SPACE_STARTUP,
  SpaceStartupChangedSchema,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
  RUNTIME_EVENT_TASK_REPLY_TYPING,
  type RuntimeRpcSpaceFollowParams,
  SpaceViewChangeSchema,
  type SpaceViewChange,
  TaskReplyTypingSchema,
} from "@outer/gate/contracts/runtime-rpc"
import { Option, Predicate, Schema } from "effect"
import {
  personComputersChanged,
  personRecordsChanged,
  personRecordsChangedWhere,
  spaceRecordsChanged,
} from "#internal/records-changed"

export const SpaceThreadLiveSignalSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("startup"),
    startup: SpaceStartupChangedSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("typing"),
    ...TaskReplyTypingSchema.fields,
    spaceId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("changed"),
    spaceId: Schema.optional(Schema.String),
    entryTaskId: Schema.optional(Schema.String),
    taskId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("view"),
    change: SpaceViewChangeSchema,
  }),
  Schema.Struct({ kind: Schema.Literal("catalog") }),
  Schema.Struct({ kind: Schema.Literal("settings") }),
  Schema.Struct({ kind: Schema.Literal("documents") }),
  Schema.Struct({ kind: Schema.Literal("plugin-views") }),
  Schema.Struct({ kind: Schema.Literal("places") }),
  Schema.Struct({ kind: Schema.Literal("folders") }),
  Schema.Struct({
    kind: Schema.Literal("vm-setup"),
    spaceId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("connection"),
    connected: Schema.Boolean,
  }),
])
export type SpaceThreadLiveSignal = typeof SpaceThreadLiveSignalSchema.Type

export type SpaceThreadFollow = Omit<
  RuntimeRpcSpaceFollowParams,
  "spaceSlug" | "reset"
>

export interface SpaceThreadLiveWatch {
  readonly watch: (spaces: ReadonlyArray<string>) => void
  readonly follow: (
    space: string,
    follow: SpaceThreadFollow,
    reset: boolean,
  ) => void
  readonly live: () => boolean
  readonly close: () => void
}

export interface SpaceThreadLiveSource {
  readonly open: (
    onSignal: (signal: SpaceThreadLiveSignal) => void,
  ) => SpaceThreadLiveWatch
  readonly threadOpened?: (taskId: string) => void
}

export interface SpaceThreadRuntimeSocket {
  readonly subscribe: (
    listener: (event: {
      readonly type: string
      readonly spaceId?: string
      readonly properties?: unknown
    }) => void,
  ) => () => void
  readonly watchSpace: (space: string) => () => void
  readonly subscribeSpaceView: (
    listener: (change: SpaceViewChange) => void,
  ) => () => void
  readonly followSpace: (space: string) => {
    readonly set: (follow: SpaceThreadFollow, reset: boolean) => void
    readonly release: () => void
  }
  readonly supportsSpaceViews: () => boolean
  readonly openedThread: (taskId: string) => void
  readonly isConnected: () => boolean
  readonly subscribeState: (listener: () => void) => () => void
}

const spaceThreadLiveEventTypes: ReadonlySet<string> = new Set([
  RUNTIME_EVENT_TASK_CONVERSATION_ENTRY,
  RUNTIME_EVENT_TASK_CHANGED,
  RUNTIME_EVENT_TASK_ATTEMPT_PHASE,
  RUNTIME_EVENT_SPACE_CHANGED,
])

const catalogChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === RUNTIME_EVENT_SPACE_CHANGED &&
  !(
    Predicate.isObject(event.properties) &&
    ((Predicate.hasProperty(event.properties, "documents") &&
      event.properties.documents === true) ||
      (Predicate.hasProperty(event.properties, "pluginViews") &&
        event.properties.pluginViews === true) ||
      (Predicate.hasProperty(event.properties, "places") &&
        event.properties.places === true))
  )

const ConfigurationUpdatedSchema = Schema.Struct({
  areas: Schema.Array(Schema.String),
})

const settingsChanged = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === "runtime.configuration.updated" &&
  Option.exists(
    Schema.decodeUnknownOption(ConfigurationUpdatedSchema)(event.properties),
    (properties) => properties.areas.includes("capabilities"),
  )

const entryOf = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  event.type === RUNTIME_EVENT_TASK_CONVERSATION_ENTRY &&
  Predicate.isObject(event.properties) &&
  Predicate.hasProperty(event.properties, "taskId") &&
  Predicate.isString(event.properties.taskId)
    ? { entryTaskId: event.properties.taskId }
    : {}

const changedTaskOf = (event: {
  readonly type: string
  readonly properties?: unknown
}) =>
  (event.type === RUNTIME_EVENT_TASK_CHANGED ||
    event.type === RUNTIME_EVENT_TASK_ATTEMPT_PHASE) &&
  Predicate.isObject(event.properties) &&
  Predicate.hasProperty(event.properties, "taskId") &&
  Predicate.isString(event.properties.taskId)
    ? { taskId: event.properties.taskId }
    : {}

export const makeRuntimeSocketSpaceThreadLive = (
  socket: SpaceThreadRuntimeSocket,
): SpaceThreadLiveSource => ({
  threadOpened: (taskId) => socket.openedThread(taskId),
  open: (onSignal) => {
    const watched = new Map<string, () => void>()
    const followed = new Map<string, ReturnType<typeof socket.followSpace>>()
    const releaseViews = socket.subscribeSpaceView((change) => {
      onSignal({ kind: "view", change })
    })
    const releaseEvents = socket.subscribe((event) => {
      const space =
        event.spaceId === undefined ? {} : { spaceId: event.spaceId }
      if (event.type === RUNTIME_EVENT_SPACE_STARTUP) {
        const startup = Schema.decodeUnknownOption(SpaceStartupChangedSchema)(
          event.properties,
        )
        if (Option.isSome(startup))
          onSignal({ kind: "startup", startup: startup.value })
        return
      }
      if (event.type === RUNTIME_EVENT_TASK_REPLY_TYPING) {
        const signal = Schema.decodeUnknownOption(TaskReplyTypingSchema)(
          event.properties,
        )
        if (Option.isSome(signal))
          onSignal({ kind: "typing", ...signal.value, ...space })
        return
      }
      if (
        event.type === RUNTIME_EVENT_SPACE_CHANGED &&
        Predicate.isObject(event.properties) &&
        Predicate.hasProperty(event.properties, "documents") &&
        event.properties.documents === true
      )
        onSignal({ kind: "documents" })
      if (
        event.type === RUNTIME_EVENT_SPACE_CHANGED &&
        Predicate.isObject(event.properties) &&
        Predicate.hasProperty(event.properties, "pluginViews") &&
        event.properties.pluginViews === true
      )
        onSignal({ kind: "plugin-views" })
      if (
        event.type === RUNTIME_EVENT_SPACE_CHANGED &&
        Predicate.isObject(event.properties) &&
        Predicate.hasProperty(event.properties, "places") &&
        event.properties.places === true
      )
        onSignal({ kind: "places" })
      if (
        personComputersChanged(event) ||
        personRecordsChangedWhere(event, (subject) =>
          subject.startsWith(COMPUTER_PLACES_PROVISIONING_SUBJECT_PREFIX),
        )
      )
        onSignal({ kind: "places" })
      if (personRecordsChanged(event, RECORDS_CHANGED_ACCOUNT_FOLDERS_SUBJECT))
        onSignal({ kind: "folders" })
      if (spaceRecordsChanged(event, RECORDS_CHANGED_VM_SETUP_SUBJECT))
        onSignal({ kind: "vm-setup", ...space })
      if (catalogChanged(event)) onSignal({ kind: "catalog" })
      if (settingsChanged(event)) onSignal({ kind: "settings" })
      if (spaceThreadLiveEventTypes.has(event.type))
        onSignal({
          kind: "changed",
          ...space,
          ...entryOf(event),
          ...changedTaskOf(event),
        })
    })
    let connected = socket.isConnected()
    const releaseState = socket.subscribeState(() => {
      const next = socket.isConnected()
      if (next === connected) return
      connected = next
      onSignal({ kind: "connection", connected })
    })
    onSignal({ kind: "connection", connected })
    return {
      watch: (spaces) => {
        const wanted = new Set(spaces)
        for (const [space, release] of watched) {
          if (wanted.has(space)) continue
          watched.delete(space)
          release()
        }
        for (const space of wanted) {
          if (watched.has(space)) continue
          watched.set(space, socket.watchSpace(space))
        }
      },
      follow: (space, follow, reset) => {
        const handle = followed.get(space) ?? socket.followSpace(space)
        followed.set(space, handle)
        handle.set(follow, reset)
      },
      live: () => socket.supportsSpaceViews(),
      close: () => {
        releaseViews()
        releaseEvents()
        releaseState()
        for (const release of watched.values()) release()
        watched.clear()
        for (const handle of followed.values()) handle.release()
        followed.clear()
      },
    }
  },
})
