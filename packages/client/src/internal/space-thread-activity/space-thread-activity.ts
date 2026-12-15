import { joinedPlaceStateWords } from "#internal/joined-places"
import type { Types } from "effect"
import type {
  PlaceProvisioning,
  SpacePlaceView,
  SpaceExecutionSetup,
} from "@outer/gate/contracts/space-messages"
import type { SpaceVmPlaceSetup } from "@outer/gate/contracts/vm-setup"
import {
  computerReadinessSummary,
  type ComputerReadinessSummary,
} from "#internal/computer-readiness"
import type {
  SpaceThreadFolder,
  SpaceThreadRoot,
  SpaceThreadTaskStatus,
  SpaceThreadWait,
} from "#internal/space-thread-contract"

export function spaceThreadTaskSheet(
  record: Omit<SpaceThreadRoot, "elapsed"> & { readonly elapsed?: string },
  locale?: string,
) {
  const status = record.status ?? "running"
  return {
    title: record.title ?? `Task ${record.shortId}`,
    status,
    statusLabel:
      status === "finished" ? "Complete" : spaceThreadTaskStatusLabel(status),
    detail: record.detail,
    summary: record.summary === record.detail ? undefined : record.summary,
    time: spaceThreadActivityTime(record, locale),
    steps: [
      ...(record.activity ?? []).map((entry) => ({
        id: entry.id,
        taskId: undefined,
        title: entry.title,
        detail: entry.detail,
        status: entry.status ?? "finished",
        timestamp: entry.recordedAt,
        time: spaceThreadActivityTime(
          { id: entry.id, updatedAt: entry.recordedAt },
          locale,
        ),
      })),
      ...(record.tasks ?? []).map((task) => ({
        id: task.id,
        taskId: task.id,
        title: task.title ?? `Task ${task.shortId}`,
        detail: task.detail,
        status: task.status ?? "running",
        timestamp: task.updatedAt ?? task.startedAt ?? "",
        time: spaceThreadActivityTime(task, locale),
      })),
    ].sort((left, right) => left.timestamp.localeCompare(right.timestamp)),
  }
}

export const spaceThreadTaskStatusLabel = (
  status: SpaceThreadTaskStatus = "running",
  watching?: string,
) =>
  status === "watching" && watching !== undefined
    ? `Watching: ${watching}`
    : {
        running: "Running",
        finished: "Finished",
        waiting: "Waiting",
        up_to_date: "Up to date",
        stopped: "Stopped",
        finishing: "Finishing",
        done: "Done",
        watching: "Watching",
        failed: "Failed",
        canceled: "Canceled",
        expired: "Expired",
      }[status]

export const spaceThreadAttemptWaitingLabel = (
  reason: NonNullable<SpaceThreadRoot["attemptWaiting"]>,
) =>
  ({
    setup: "setting up VM",
    host: "waiting for place",
    room: "waiting for place",
    owner: "waiting for place",
    model: "waiting for model",
    space: "waiting for Space",
    summary: "summarizing the conversation",
  })[reason]

const placementWaits = {
  setup: { label: "Waiting on its VM", title: "Its VM", state: "Setting up" },
  host: {
    label: "Waiting on its place",
    title: "A computer it needs",
    state: "Away",
  },
  room: {
    label: "Waiting on its place",
    title: "Its place",
    state: "No room yet",
  },
  owner: {
    label: "Waiting on its place",
    title: "Its place",
    state: "Runs only its owner's work",
  },
  model: {
    label: "Waiting on a model",
    title: "A model",
    state: "None connected",
  },
  space: {
    label: "Waiting on this Space",
    title: "This Space",
    state: "Archived",
  },
  summary: {
    label: "Summarizing the conversation",
    title: "This conversation",
    state: "Being summarized",
  },
} as const satisfies Record<
  NonNullable<SpaceThreadRoot["attemptWaiting"]>,
  { readonly label: string; readonly title: string; readonly state: string }
>

const placeWaitReasons: ReadonlySet<
  NonNullable<SpaceThreadRoot["attemptWaiting"]>
> = new Set(["host", "room", "owner", "setup", "summary"])

const placementIcons = {
  setup: "cloud",
  host: "laptop",
  room: "cloud",
  owner: "cloud",
  model: "bot",
  space: "spaces",
  summary: "bot",
} as const

const waitTime = (at: string, locale?: string) => {
  const date = new Date(at)
  const today = new Date()
  return date.toDateString() === today.toDateString()
    ? date.toLocaleTimeString(locale, { hour: "numeric", minute: "2-digit" })
    : date.toLocaleString(locale, {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
      })
}

export const spaceThreadWaitLabel = (
  waits: ReadonlyArray<SpaceThreadWait> | undefined,
  locale?: string,
) => {
  if (waits === undefined || waits.length === 0) return undefined
  const [only] = waits
  if (only !== undefined && waits.length === 1) {
    if (only.kind === "placement") return placementWaits[only.reason].label
    if (only.kind === "time")
      return `Waiting until ${waitTime(only.at, locale)}`
    if (only.kind === "event") return `Waiting for ${only.label}`
    if (only.kind === "person") return "Waiting on you"
    return `Waiting on ${only.kind === "task" ? only.title : only.name}`
  }
  const others = waits.filter((wait) => wait.kind !== "person").length
  if (others === 0) return "Waiting on you"
  if (others < waits.length) return `Waiting on you and ${others} more`
  return waits.every((wait) => wait.kind === "task")
    ? `Waiting on ${waits.length} Tasks`
    : `Waiting on ${waits.length} things`
}

export type SpaceThreadWaitRow = {
  readonly id: string
  readonly title: string
  readonly state?: string
  readonly status?: SpaceThreadTaskStatus
  readonly icon?:
    | "person"
    | "laptop"
    | "cloud"
    | "bot"
    | "spaces"
    | "clock"
    | "bolt"
  readonly trigger?: { readonly key: string; readonly stopLabel: string }
  readonly opens?:
    | { readonly kind: "task"; readonly taskId: string }
    | { readonly kind: "computers" }
}

export const spaceThreadWaitRows = (
  waits: ReadonlyArray<SpaceThreadWait> | undefined,
  locale?: string,
): ReadonlyArray<SpaceThreadWaitRow> =>
  (waits ?? []).map((wait, index): SpaceThreadWaitRow => {
    if (wait.kind === "task")
      return {
        id: `task:${wait.taskId}`,
        title: wait.title,
        state: wait.state ?? spaceThreadTaskStatusLabel(wait.status),
        status: wait.status,
        opens: { kind: "task", taskId: wait.taskId },
      }
    if (wait.kind === "person")
      return {
        id: `person:${wait.taskId}`,
        title: wait.title,
        state: "Needs your answer",
        icon: "person",
        opens: { kind: "task", taskId: wait.taskId },
      }
    if (wait.kind === "computer")
      return {
        id: `computer:${wait.name}`,
        title: wait.name,
        state: computerReadinessSummary(wait.readiness)?.label ?? "No access",
        icon: "laptop",
        opens: { kind: "computers" },
      }
    if (wait.kind === "placement") {
      const placement = placementWaits[wait.reason]
      const row: Types.Mutable<SpaceThreadWaitRow> = {
        id: `placement:${wait.reason}`,
        title: placement.title,
        state:
          wait.statement !== undefined && placeWaitReasons.has(wait.reason)
            ? wait.statement
            : placement.state,
        icon: placementIcons[wait.reason],
      }
      if (
        wait.reason !== "model" &&
        wait.reason !== "space" &&
        wait.reason !== "summary"
      )
        row.opens = { kind: "computers" }
      return row
    }
    if (wait.kind === "event")
      return {
        id: `event:${wait.triggerKey}`,
        title: wait.label,
        state:
          wait.expiresAt === undefined
            ? "Listening"
            : `Until ${waitTime(wait.expiresAt, locale)}`,
        icon: "bolt",
        trigger: {
          key: wait.triggerKey,
          stopLabel: `Stop waiting for ${wait.label}`,
        },
      }
    const at = waitTime(wait.at, locale)
    const time = {
      id: `time:${wait.triggerKey ?? index}`,
      title: `At ${at}`,
      icon: "clock",
    } as const
    return wait.triggerKey === undefined
      ? time
      : {
          ...time,
          trigger: {
            key: wait.triggerKey,
            stopLabel: `Stop waiting until ${at}`,
          },
        }
  })

export const spaceThreadTaskFinished = (
  status: SpaceThreadTaskStatus = "running",
) =>
  status === "finished" ||
  status === "failed" ||
  status === "canceled" ||
  status === "expired"

export const spaceThreadRunningTaskCount = (
  tasks: ReadonlyArray<{
    readonly id: string
    readonly status?: SpaceThreadTaskStatus
    readonly thread?: {
      readonly status?: SpaceThreadTaskStatus
    }
  }>,
) =>
  new Set(
    tasks
      .filter(
        (task) =>
          (task.thread?.status ?? task.status ?? "running") === "running",
      )
      .map((task) => task.id),
  ).size

export const spaceThreadRunningStatusLines = (
  tasks: ReadonlyArray<{
    readonly id: string
    readonly status?: SpaceThreadTaskStatus
    readonly statusLine?: string
    readonly startedAt?: string
    readonly thread?: {
      readonly status?: SpaceThreadTaskStatus
      readonly statusLine?: string
    }
  }>,
) => [
  ...new Set(
    tasks
      .filter(
        (task) =>
          (task.thread?.status ?? task.status ?? "running") === "running",
      )
      .sort(
        (left, right) =>
          (left.startedAt ?? "").localeCompare(right.startedAt ?? "") ||
          left.id.localeCompare(right.id),
      )
      .flatMap((task) => {
        const line = task.thread?.statusLine ?? task.statusLine
        return line === undefined ? [] : [line]
      }),
  ),
]

type ActivityTask = {
  readonly id: string
  readonly startedAt?: string
  readonly updatedAt?: string
}

export const spaceThreadActivityTime = (
  task: ActivityTask,
  locale?: string,
) => {
  const timestamp = task.updatedAt ?? task.startedAt
  return timestamp
    ? new Date(timestamp).toLocaleTimeString(locale, {
        hour: "numeric",
        minute: "2-digit",
      })
    : undefined
}

export const orderSpaceThreadTasks = <T extends ActivityTask>(
  tasks: ReadonlyArray<T>,
) =>
  [...new Map(tasks.map((task) => [task.id, task])).values()].sort(
    (left, right) =>
      (right.updatedAt ?? right.startedAt ?? "").localeCompare(
        left.updatedAt ?? left.startedAt ?? "",
      ) || left.id.localeCompare(right.id),
  )

export const spaceThreadActivityAge = (task: ActivityTask, now: number) => {
  const timestamp = task.updatedAt ?? task.startedAt
  if (timestamp === undefined) return undefined
  const minutes = Math.max(
    0,
    Math.floor((now - Date.parse(timestamp)) / 60_000),
  )
  if (minutes < 1) return "now"
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

type SpaceThreadSchedule = NonNullable<SpaceThreadRoot["schedule"]>

export const spaceThreadScheduleFailing = (task: {
  readonly status?: SpaceThreadTaskStatus
  readonly schedule?: SpaceThreadSchedule
}) =>
  task.schedule?.lastRunFailed === true &&
  (task.status ?? "running") !== "running" &&
  task.status !== "finishing"

export const spaceThreadScheduleDetail = (
  task: {
    readonly status?: SpaceThreadTaskStatus
    readonly schedule: SpaceThreadSchedule
  },
  now: number,
  locale?: string,
) => {
  const { label, nextAt } = task.schedule
  const status = task.status ?? "running"
  if (status === "running" || status === "finishing")
    return `${label} · Running now`
  if (spaceThreadScheduleFailing(task)) return `${label} · Last run failed`
  if (nextAt === undefined || Date.parse(nextAt) <= now) return label
  const next = new Date(nextAt)
  const sameDay = new Date(now).toDateString() === next.toDateString()
  return `${label} · Next ${next.toLocaleString(locale, {
    ...(sameDay ? {} : { weekday: "short" as const }),
    hour: "numeric",
    minute: "2-digit",
  })}`
}

export const spaceThreadTaskGroupLabels = {
  "waiting-on-you": "Waiting on you",
  working: "Active",
  scheduled: "Scheduled",
  idle: "Idle",
  completed: "Completed",
} as const

export function groupSpaceThreadTasksByState<
  T extends ActivityTask & {
    readonly status?: SpaceThreadTaskStatus
    readonly waitingOnYou?: true
    readonly schedule?: SpaceThreadSchedule
    readonly chatThread?: true
    readonly thread?: {
      readonly resolved: boolean
      readonly tasks: ReadonlyArray<string>
      readonly status?: SpaceThreadTaskStatus
    }
  },
>(tasks: ReadonlyArray<T>, waitingOnYou: ReadonlySet<string>) {
  const ordered = orderSpaceThreadTasks(tasks)
  const effectiveStatus = (task: T) => task.thread?.status ?? task.status
  const resolved = (task: T) =>
    task.thread?.resolved ?? spaceThreadTaskFinished(effectiveStatus(task))
  const reopened = (task: T) => (task.thread?.tasks.length ?? 1) > 1
  const working = (task: T) => {
    const status = effectiveStatus(task)
    return (
      (status ?? "running") === "running" ||
      status === "finishing" ||
      status === "watching"
    )
  }
  const answered = (task: T) =>
    task.chatThread === true &&
    !reopened(task) &&
    !working(task) &&
    task.waitingOnYou !== true &&
    !waitingOnYou.has(task.id)
  const open = ordered.filter((task) => !resolved(task) && !answered(task))
  const waiting = (task: T) =>
    task.waitingOnYou === true ||
    waitingOnYou.has(task.id) ||
    effectiveStatus(task) === "done"
  const scheduled = (task: T) => !waiting(task) && task.schedule !== undefined
  return [
    {
      key: "waiting-on-you",
      label: spaceThreadTaskGroupLabels["waiting-on-you"],
      tasks: open.filter(waiting),
    },
    {
      key: "working",
      label: spaceThreadTaskGroupLabels["working"],
      tasks: open.filter(
        (task) => !waiting(task) && !scheduled(task) && working(task),
      ),
    },
    {
      key: "scheduled",
      label: spaceThreadTaskGroupLabels["scheduled"],
      tasks: open.filter(scheduled),
    },
    {
      key: "idle",
      label: spaceThreadTaskGroupLabels["idle"],
      tasks: open.filter(
        (task) => !waiting(task) && !scheduled(task) && !working(task),
      ),
    },
    {
      key: "completed",
      label: spaceThreadTaskGroupLabels["completed"],
      tasks: ordered.filter((task) => resolved(task) || answered(task)),
    },
  ].filter((group) => group.key === "waiting-on-you" || group.tasks.length > 0)
}

type SpaceThreadRoutineGroupKey =
  | "active"
  | "running"
  | "finished"
  | "cancelled"

const spaceThreadRoutineGroupByStatus = {
  waiting: "active",
  up_to_date: "active",
  finished: "finished",
  done: "active",
  running: "running",
  finishing: "running",
  watching: "running",
  stopped: "cancelled",
  failed: "cancelled",
  canceled: "cancelled",
  expired: "finished",
} as const satisfies Record<SpaceThreadTaskStatus, SpaceThreadRoutineGroupKey>

export function groupSpaceThreadRoutinesByState<
  T extends { readonly status?: SpaceThreadTaskStatus },
>(routines: ReadonlyArray<T>) {
  const inGroup = (key: SpaceThreadRoutineGroupKey) =>
    routines.filter(
      (routine) =>
        (routine.status === undefined
          ? "active"
          : spaceThreadRoutineGroupByStatus[routine.status]) === key,
    )
  return [
    { key: "running", label: "Running", routines: inGroup("running") },
    { key: "active", label: "Active", routines: inGroup("active") },
    { key: "finished", label: "Finished", routines: inGroup("finished") },
    { key: "cancelled", label: "Cancelled", routines: inGroup("cancelled") },
  ].filter((group) => group.routines.length > 0)
}

export const spaceThreadWaitingOnYou = (
  messages: ReadonlyArray<{
    readonly taskId?: string
    readonly ask?: { readonly answer?: unknown }
  }>,
) =>
  new Set(
    messages.flatMap((message) =>
      message.ask !== undefined &&
      message.ask.answer === undefined &&
      message.taskId !== undefined
        ? [message.taskId]
        : [],
    ),
  )

export function groupSpaceThreadActivity<T extends ActivityTask>(
  tasks: ReadonlyArray<T>,
  now: Date,
  locale?: string,
) {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const yesterday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
  )
  const week = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6)
  const groups = new Map<string, { key: string; label: string; tasks: T[] }>()
  for (const task of orderSpaceThreadTasks(tasks)) {
    const timestamp = task.updatedAt ?? task.startedAt
    const date = timestamp ? new Date(timestamp) : undefined
    const day = date
      ? new Date(date.getFullYear(), date.getMonth(), date.getDate())
      : undefined
    const key = day?.toISOString() ?? "undated"
    const label = !day
      ? "Activity"
      : day.getTime() === today.getTime()
        ? "Today"
        : day.getTime() === yesterday.getTime()
          ? "Yesterday"
          : day >= week && day < today
            ? day.toLocaleDateString(locale, { weekday: "long" })
            : day.toLocaleDateString(locale, {
                month: "long",
                day: "numeric",
                ...(day.getFullYear() !== today.getFullYear()
                  ? { year: "numeric" as const }
                  : {}),
              })
    let group = groups.get(key)
    if (!group) {
      group = { key, label, tasks: [] }
      groups.set(key, group)
    }
    group.tasks.push(task)
  }
  return [...groups.values()]
}

export type PlaceProvisioningSummary = {
  readonly state: "provisioning" | "needs_setup" | "failed"
  readonly label: string
  readonly percent?: number
}

const placeProvisioningPercent = (provisioning: PlaceProvisioning) => {
  const download = provisioning.download
  if (provisioning.stage !== undefined && provisioning.stage !== "download")
    return 100
  if (download === undefined || download.expectedBytes === null)
    return undefined
  return Math.min(
    100,
    (download.receivedBytes / Math.max(download.expectedBytes, 1)) * 100,
  )
}

const placeProvisioningSummary = (
  provisioning: PlaceProvisioning | undefined,
): PlaceProvisioningSummary | undefined => {
  if (provisioning === undefined) return undefined
  switch (provisioning.state) {
    case "ready":
      return undefined
    case "needs_setup":
      return { state: "needs_setup", label: "Needs setup" }
    case "failed":
      return { state: "failed", label: "Failed" }
    case "provisioning": {
      const percent = placeProvisioningPercent(provisioning)
      return provisioning.stage === "download" && percent !== undefined
        ? {
            state: "provisioning",
            label: `Provisioning ${Math.floor(percent)}%`,
            percent,
          }
        : { state: "provisioning", label: "Provisioning" }
    }
  }
  return provisioning.state satisfies never
}

const placeSetupSummary = (
  setup: SpaceVmPlaceSetup | undefined,
): PlaceProvisioningSummary | undefined => {
  if (setup === undefined || setup.state === "ready") return undefined
  if (setup.state === "failed")
    return { state: "failed", label: "Setup failed" }
  return {
    state: "provisioning",
    label: setup.rebuild ? "Rebuilding" : "Setting up",
  }
}

const placeStandingSummary = (
  standing: SpacePlaceView["standing"],
): PlaceProvisioningSummary | undefined =>
  standing !== undefined &&
  standing.vms.some((vm) => vm.state === "failed") &&
  standing.vms.every((vm) => vm.state === "failed" || vm.state === "stopped")
    ? { state: "failed", label: "Can't start" }
    : undefined

export const placeStatusSummary = (
  place: Pick<SpacePlaceView, "provisioning" | "setup" | "standing">,
) =>
  placeProvisioningSummary(place.provisioning) ??
  placeSetupSummary(place.setup) ??
  placeStandingSummary(place.standing)

export type SpaceThreadListRow = {
  readonly id: string
  readonly title: string
  readonly detail: string
  readonly caption: string
  readonly image?: string
  readonly remote?: boolean
  readonly computer?: string
  readonly provisioning?: PlaceProvisioningSummary
  readonly readiness?: ComputerReadinessSummary
  readonly unplaced?: string
  readonly joined?: boolean
}

export const processorConnectionLabel = (
  setup: SpaceExecutionSetup,
  processor: SpaceExecutionSetup["processors"][number],
) =>
  setup.choices.some(
    (choice) =>
      choice.processorId === processor.processorId && choice.available,
  )
    ? "Connected"
    : processor.unavailableRoutes?.some(
          (route) => route.reason === "sign_in_expired",
        ) === true
      ? "Sign-in expired"
      : "Not connected"

export const spaceThreadAgentRows = (
  setup: SpaceExecutionSetup,
): ReadonlyArray<SpaceThreadListRow> => {
  const selection = setup.defaults?.processorSelection ?? { mode: "all" }
  return setup.processors
    .filter((processor) =>
      selection.mode === "all"
        ? true
        : selection.mode === "selected" &&
          selection.processorIds.includes(processor.processorId),
    )
    .map((processor) => ({
      id: processor.processorId,
      title: processor.label,
      detail: processorConnectionLabel(setup, processor),
      caption:
        setup.defaults?.default?.processorId === processor.processorId
          ? "Default"
          : "Allowed",
      ...(processor.image === undefined ? {} : { image: processor.image }),
    }))
}

export const spaceAttachedComputers = (setup: SpaceExecutionSetup) => {
  const attached = (setup.places ?? []).filter((place) => place.attached)
  const order = setup.placeOrder?.agents.places
  if (order === undefined)
    return [
      ...attached.filter((place) => place.isDefault),
      ...attached.filter((place) => !place.isDefault),
    ]
  const placed = order.flatMap((entry) =>
    attached.filter(
      (place) =>
        place.placeId === entry.placeId &&
        (entry.computer === undefined ||
          place.computer?.computerId === entry.computer),
    ),
  )
  const first = [...new Set(placed)]
  return [...first, ...attached.filter((place) => !first.includes(place))]
}

type SpaceThreadListRowDraft = {
  -readonly [Key in keyof SpaceThreadListRow]: SpaceThreadListRow[Key]
}

const spaceThreadComputerRow = (place: SpacePlaceView): SpaceThreadListRow => {
  const joined = place.joined
  const named = joined === undefined && place.computer.name.trim() !== ""
  const row: SpaceThreadListRowDraft = {
    id: place.placeId,
    computer: place.computer.computerId,
    title: named ? place.computer.name : place.displayName,
    detail: named
      ? place.displayName
      : joined === undefined
        ? ""
        : "Joined with a token",
    caption: [
      place.isDefault ? "Default" : "",
      joined === undefined ? "" : joinedPlaceStateWords[joined.state],
    ]
      .filter((part) => part !== "")
      .join(" · "),
    remote: place.vm !== undefined || joined !== undefined,
    joined: joined !== undefined,
    provisioning: placeStatusSummary(place),
    readiness: computerReadinessSummary(place.computerReadiness?.state),
  }
  if (place.image !== undefined) row.image = place.image
  if (place.unplaced !== undefined) row.unplaced = place.unplaced
  return row
}

export const spaceThreadPlaces = (setup: SpaceExecutionSetup) => [
  ...spaceAttachedComputers(setup),
  ...(setup.places ?? []).filter((place) => place.joined !== undefined),
]

export const spaceThreadComputerRows = (
  setup: SpaceExecutionSetup,
): ReadonlyArray<SpaceThreadListRow> =>
  spaceThreadPlaces(setup).map(spaceThreadComputerRow)

export const spaceThreadFolderCaption = (folder: SpaceThreadFolder) =>
  folder.mode === "volume"
    ? folder.handle
    : folder.sharedFrom === undefined
      ? `@${folder.handle}`
      : folder.sharedFrom === null
        ? "Shared with this space"
        : `Shared from ${folder.sharedFrom}`
