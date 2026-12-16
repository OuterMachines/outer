import { styles as s0 } from "#components/task-bubble/task-bubble.stylex"
import { styles as p0 } from "#internal/presentation/primitives.stylex"
import * as stylex from "@stylexjs/stylex"
import { Icon } from "#components/icon/icon"
import { Avatar } from "#components/avatar/avatar"
import { IconButton } from "#components/icon-button/icon-button"
import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps, UiIconName } from "#icons/types"
import { styles as m0 } from "#components/popup-menu/popup-menu.stylex"
import { styles as menu } from "#internal/presentation/menu.stylex"
import { styles as bubble } from "#internal/presentation/outgoing-bubble.stylex"
import { useInOutgoingBubble } from "#internal/presentation/outgoing-bubble"
import { useHoverCard } from "@astryxdesign/core/HoverCard"
import { usePopover } from "@astryxdesign/core/Popover"
import { followIndicatorMotion } from "#internal/indicator-motion"
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useId,
  useRef,
  useState,
} from "react"

export type TaskBubbleStatus =
  | "running"
  | "finished"
  | "waiting"
  | "up_to_date"
  | "stopped"
  | "finishing"
  | "done"
  | "watching"
  | "failed"
  | "canceled"
  | "expired"

function CutoutStatusMark({
  size,
  tone,
  arrived = false,
  children,
}: {
  readonly size: IconProps["size"]
  readonly tone: IconProps["tone"]
  readonly arrived?: boolean
  readonly children: ReactNode
}) {
  const maskId = useId()
  return (
    <span {...stylex.props(s0.statusMark, arrived && s0.statusMarkArrived)}>
      <IconFrame size={size} tone={tone} viewBox="0 0 16 16">
        <mask id={maskId}>
          <rect width="16" height="16" fill="white" />
          {children}
        </mask>
        <circle
          cx="8"
          cy="8"
          r="7"
          fill="currentColor"
          mask={`url(#${maskId})`}
        />
      </IconFrame>
    </span>
  )
}

function OutlineStatusMark({
  size,
  tone,
  arrived,
  children,
}: {
  readonly size: IconProps["size"]
  readonly tone: IconProps["tone"]
  readonly arrived: boolean
  readonly children: ReactNode
}) {
  return (
    <span {...stylex.props(s0.statusMark, arrived && s0.statusMarkArrived)}>
      <IconFrame size={size} tone={tone} viewBox="0 0 16 16">
        <circle
          cx="8"
          cy="8"
          r="6.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
        />
        {children}
      </IconFrame>
    </span>
  )
}

function OutlinedTaskStatusMark({
  status,
  size,
  arrived,
}: {
  readonly status: TaskBubbleStatus
  readonly size: IconProps["size"]
  readonly arrived: boolean
}) {
  if (taskStatusDone(status))
    return (
      <OutlineStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          {...stylex.props(arrived && s0.checkDrawn)}
          d="m5.4 8.2 1.8 1.8 3.4-3.6"
          pathLength={1}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </OutlineStatusMark>
    )
  if (status === "canceled")
    return (
      <OutlineStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          d="m6 6 4 4m0-4-4 4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </OutlineStatusMark>
    )
  if (status === "expired" || status === "waiting")
    return (
      <OutlineStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          d="M8 5v3.2l2.1 1.3"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </OutlineStatusMark>
    )
  if (status === "failed")
    return (
      <OutlineStatusMark size={size} tone="critical" arrived={arrived}>
        <path
          d="M8 5v3.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
        <circle cx="8" cy="10.9" r="0.8" fill="currentColor" />
      </OutlineStatusMark>
    )
  return (
    <IconFrame size={size} tone="subtle" viewBox="0 0 16 16">
      <circle
        cx="8"
        cy="8"
        r="6.4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeDasharray="2.2 2.2"
      />
    </IconFrame>
  )
}

function WorkingSpinner({ size }: { readonly size: IconProps["size"] }) {
  return (
    <span
      ref={followIndicatorMotion}
      {...stylex.props(s0.spinner)}
      style={{ width: size, height: size }}
      aria-hidden="true"
      data-outer-task-working=""
    >
      <span {...stylex.props(s0.spinnerTurn)}>
        <svg
          {...stylex.props(s0.spinnerArt)}
          width={size}
          height={size}
          viewBox="0 0 16 16"
          fill="none"
          focusable="false"
        >
          <circle
            cx="8"
            cy="8"
            r="5.25"
            stroke="currentColor"
            strokeWidth="1.5"
            opacity="0.2"
          />
          <path
            d="M 8 2.75 A 5.25 5.25 0 0 1 13.25 8"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
        </svg>
      </span>
    </span>
  )
}

const taskStatusWorking = (status: TaskBubbleStatus) =>
  status === "running" || status === "finishing"

const taskStatusDone = (status: TaskBubbleStatus) =>
  status === "finished" || status === "up_to_date" || status === "done"

const taskStatusSettled = (status: TaskBubbleStatus) =>
  taskStatusDone(status) || status === "canceled" || status === "expired"

const taskGroupStatus = (statuses: ReadonlyArray<TaskBubbleStatus>) =>
  statuses.find((status) => status === "failed") ??
  statuses.find(taskStatusWorking) ??
  statuses.find((status) => status === "waiting") ??
  statuses.find((status) => !taskStatusSettled(status)) ??
  statuses.find(taskStatusDone) ??
  statuses[0] ??
  "done"

export const taskGroupDetail = (statuses: ReadonlyArray<TaskBubbleStatus>) => {
  const failed = statuses.filter((status) => status === "failed").length
  const working = statuses.filter(taskStatusWorking).length
  const parts = [
    failed === 0 ? undefined : `${failed} failed`,
    working === 0 ? undefined : `${working} running`,
  ].filter((part) => part !== undefined)
  return parts.length === 0 ? undefined : parts.join(" · ")
}

export function TaskGroupStatusMark({
  statuses,
}: {
  readonly statuses: ReadonlyArray<TaskBubbleStatus>
}) {
  return (
    <TaskStatusMark status={taskGroupStatus(statuses)} size={14} outlined />
  )
}

function useArrivedFromWork(status: TaskBubbleStatus) {
  const [seen, setSeen] = useState(status)
  const [arrived, setArrived] = useState(false)
  if (seen !== status) {
    setSeen(status)
    setArrived(taskStatusWorking(seen) && !taskStatusWorking(status))
  }
  return arrived
}

export function TaskStatusMark({
  status,
  size = 16,
  outlined = false,
}: {
  readonly status: TaskBubbleStatus
  readonly size?: IconProps["size"]
  readonly outlined?: boolean
}) {
  const arrived = useArrivedFromWork(status)
  if (taskStatusWorking(status)) return <WorkingSpinner size={size} />
  if (outlined || status === "waiting")
    return (
      <OutlinedTaskStatusMark status={status} size={size} arrived={arrived} />
    )
  if (taskStatusDone(status))
    return (
      <CutoutStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          {...stylex.props(arrived && s0.checkDrawn)}
          d="m5 8.2 2 2 4-4.2"
          pathLength={1}
          fill="none"
          stroke="black"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </CutoutStatusMark>
    )
  if (status === "canceled")
    return (
      <CutoutStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          d="m5.5 5.5 5 5m0-5-5 5"
          fill="none"
          stroke="black"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </CutoutStatusMark>
    )
  if (status === "expired")
    return (
      <CutoutStatusMark size={size} tone="muted" arrived={arrived}>
        <path
          d="M8 4.8v3.4l2.3 1.4"
          fill="none"
          stroke="black"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </CutoutStatusMark>
    )
  if (status === "failed")
    return (
      <CutoutStatusMark size={size} tone="critical" arrived={arrived}>
        <path
          d="M8 4.6v4"
          fill="none"
          stroke="black"
          strokeWidth="1.6"
          strokeLinecap="round"
        />
        <circle cx="8" cy="11.2" r="0.9" fill="black" />
      </CutoutStatusMark>
    )
  return (
    <IconFrame size={size} tone="subtle" viewBox="0 0 16 16">
      <circle
        cx="8"
        cy="8"
        r="6.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeDasharray="2.2 2.2"
      />
    </IconFrame>
  )
}

export type TaskWaitRemove = {
  readonly label: string
  readonly pending?: boolean
  readonly onPress: () => void
}

export type TaskWait = {
  readonly id: string
  readonly title: string
  readonly state?: string
  readonly status?: TaskBubbleStatus
  readonly icon?: UiIconName
  readonly onOpen?: () => void
  readonly remove?: TaskWaitRemove
}

function TaskWaitRowBody({
  wait,
  onOpened,
}: {
  readonly wait: TaskWait
  readonly onOpened?: () => void
}) {
  const content = (
    <>
      <span {...stylex.props(s0.previewMark)}>
        {wait.status === undefined ? (
          <Icon name={wait.icon ?? "clock"} size={14} tone="inherit" />
        ) : (
          <TaskStatusMark status={wait.status} size={14} outlined />
        )}
      </span>
      <span {...stylex.props(s0.waitCopy)}>
        <span {...stylex.props(s0.waitTitle)}>{wait.title}</span>
        {wait.state === undefined ? null : (
          <span {...stylex.props(s0.waitState)}>{wait.state}</span>
        )}
      </span>
    </>
  )
  const { onOpen } = wait
  if (onOpen === undefined)
    return <span {...stylex.props(s0.waitRow, s0.waitRowGrow)}>{content}</span>
  return (
    <button
      type="button"
      {...stylex.props(s0.waitRow, s0.waitRowGrow, s0.waitRowButton)}
      aria-label={
        wait.state === undefined
          ? `Open ${wait.title}`
          : `Open ${wait.title}, ${wait.state}`
      }
      onClick={() => {
        onOpened?.()
        onOpen()
      }}
    >
      {content}
    </button>
  )
}

function TaskWaitRow({
  wait,
  onOpened,
}: {
  readonly wait: TaskWait
  readonly onOpened?: () => void
}) {
  const { remove } = wait
  if (remove === undefined)
    return <TaskWaitRowBody wait={wait} onOpened={onOpened} />
  return (
    <span {...stylex.props(s0.waitItem)}>
      <TaskWaitRowBody wait={wait} onOpened={onOpened} />
      <span {...stylex.props(s0.waitRemove)}>
        <IconButton
          icon="close"
          label={remove.label}
          size="compact"
          disabled={remove.pending === true}
          onPress={remove.onPress}
        />
      </span>
    </span>
  )
}

export function TaskWaitList({
  heading,
  waits,
  onOpened,
}: {
  readonly heading?: string
  readonly waits: ReadonlyArray<TaskWait>
  readonly onOpened?: () => void
}) {
  return (
    <span {...stylex.props(s0.waitList)} data-outer-wait-card="">
      {heading === undefined ? null : (
        <span {...stylex.props(s0.waitHeading)}>{heading}</span>
      )}
      {waits.map((wait) => (
        <TaskWaitRow key={wait.id} wait={wait} onOpened={onOpened} />
      ))}
    </span>
  )
}

const WAIT_CARD_HOVER_MS = 350
const WAIT_CARD_LEAVE_MS = 150

export function useTaskWaitCard({
  label,
  enabled,
}: {
  readonly label: string
  readonly enabled: boolean
}) {
  const pinned = useRef(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const popover = usePopover({
    dialogLabel: label,
    isModal: false,
    hasCloseButton: false,
    hasSurface: false,
    hasAutoFocus: false,
    xstyle: [m0.popover, menu.surface, s0.waitPopover],
    onHide: () => {
      pinned.current = false
    },
  })
  const cancel = () => {
    if (timer.current !== undefined) clearTimeout(timer.current)
    timer.current = undefined
  }
  const after = (ms: number, run: () => void) => {
    cancel()
    timer.current = setTimeout(run, ms)
  }
  const leave = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse" || pinned.current) return
    after(WAIT_CARD_LEAVE_MS, popover.hide)
  }
  return {
    enabled,
    triggerRef: (element: HTMLElement | null) => {
      popover.triggerRef(element)
      return () => {
        cancel()
        popover.triggerRef(null)
      }
    },
    triggerProps: {
      ...popover.triggerProps,
      onPointerEnter: (event: ReactPointerEvent) => {
        if (event.pointerType !== "mouse") return
        if (popover.isOpen) cancel()
        else
          after(WAIT_CARD_HOVER_MS, () => popover.show({ skipAutoFocus: true }))
      },
      onPointerLeave: leave,
      onClick: () => {
        cancel()
        if (popover.isOpen && pinned.current) {
          popover.hide()
          return
        }
        pinned.current = true
        if (!popover.isOpen) popover.show({ skipAutoFocus: true })
      },
    },
    hide: popover.hide,
    render: (content: ReactNode) =>
      enabled
        ? popover.render(
            <span
              {...stylex.props(s0.waitCard)}
              onPointerEnter={cancel}
              onPointerLeave={leave}
            >
              {content}
            </span>,
            { placement: "below", alignment: "center", offset: 8 },
          )
        : null,
  }
}

export type TaskPreview = {
  readonly id: string
  readonly title: string
  readonly status: TaskBubbleStatus
  readonly statusLabel: string
  readonly age?: string | undefined
  readonly latest?: string | undefined
  readonly waits?: ReadonlyArray<TaskWait> | undefined
}

function TaskPreviewCard({
  preview,
  grouped = false,
}: {
  readonly preview: TaskPreview
  readonly grouped?: boolean
}) {
  return (
    <span {...stylex.props(s0.previewCard, grouped && s0.previewCardGrouped)}>
      <span {...stylex.props(s0.previewHeading)}>
        <span {...stylex.props(s0.previewMark)}>
          <TaskStatusMark status={preview.status} size={14} />
        </span>
        <span {...stylex.props(s0.previewTitle)}>{preview.title}</span>
      </span>
      <span {...stylex.props(s0.previewMeta)}>
        {preview.age === undefined
          ? preview.statusLabel
          : `${preview.statusLabel} · ${preview.age}`}
      </span>
      {preview.waits === undefined || preview.waits.length === 0 ? null : (
        <span {...stylex.props(s0.previewWaits)}>
          <TaskWaitList waits={preview.waits} />
        </span>
      )}
      {preview.latest === undefined ? null : (
        <span
          {...stylex.props(
            s0.previewLatest,
            grouped && s0.previewLatestGrouped,
          )}
        >
          {preview.latest}
        </span>
      )}
    </span>
  )
}

const SHOWN_TASK_PREVIEWS = 6

export function TaskPreviews({
  previews,
  more = 0,
}: {
  readonly previews: ReadonlyArray<TaskPreview>
  readonly more?: number
}) {
  const [only] = previews
  if (only !== undefined && previews.length === 1 && more === 0)
    return <TaskPreviewCard preview={only} />
  const hidden = previews.length + more - SHOWN_TASK_PREVIEWS
  return (
    <span {...stylex.props(s0.previewList)}>
      {previews.slice(0, SHOWN_TASK_PREVIEWS).map((preview) => (
        <TaskPreviewCard key={preview.id} preview={preview} grouped />
      ))}
      {hidden > 0 ? (
        <span {...stylex.props(s0.previewMore)}>
          {hidden === 1 ? "1 more task" : `${hidden} more tasks`}
        </span>
      ) : null}
    </span>
  )
}

export type TaskRowLink = {
  readonly id: string
  readonly label: string
  readonly status?: TaskBubbleStatus
  readonly statusLabel?: string
  readonly command?: string
  readonly onOpen: () => void
  readonly preview?: ReactNode
}

export type TaskRowGroup = {
  readonly id: string
  readonly label: string
  readonly rows: ReadonlyArray<TaskRowLink>
}

export type TaskRowEntry = TaskRowLink | TaskRowGroup

const taskRowGroup = (entry: TaskRowEntry): entry is TaskRowGroup =>
  "rows" in entry

type TaskRowVariant = "row" | "continued-row" | "loose-row"

function TaskRowChip({
  task,
  variant,
}: {
  readonly task: TaskRowLink
  readonly variant: TaskRowVariant
}) {
  return (
    <TaskChip
      variant={variant}
      rowId={task.id}
      title={task.label}
      status={task.status}
      statusLabel={task.statusLabel ?? task.label}
      command={task.command}
      onOpen={task.onOpen}
      preview={task.preview}
    />
  )
}

function TaskRowWithTrailing({
  children,
  trailing,
}: {
  readonly children: ReactNode
  readonly trailing?: ReactNode
}) {
  return trailing === undefined ? (
    children
  ) : (
    <span {...stylex.props(s0.lastRowLine)}>
      {children}
      {trailing}
    </span>
  )
}

function TaskGroupRow({
  group,
  variant,
  trailing,
}: {
  readonly group: TaskRowGroup
  readonly variant: TaskRowVariant
  readonly trailing?: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const rowsId = useId()
  const statuses = group.rows.map((row) => row.status ?? "running")
  const detail = taskGroupDetail(statuses)
  const failed = statuses.includes("failed")
  return (
    <>
      <TaskRowWithTrailing trailing={trailing}>
        <button
          type="button"
          {...stylex.props(s0.row, variant === "loose-row" && s0.rowLoose)}
          aria-expanded={open}
          aria-controls={rowsId}
          aria-label={`${group.label}, ${detail ?? "all finished"}`}
          data-outer-task-row-group={group.id}
          data-outer-task-chip-status={taskGroupStatus(statuses)}
          onClick={() => setOpen(!open)}
        >
          {variant === "loose-row" ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                s0.rowConnector,
                variant === "continued-row" && s0.rowConnectorContinued,
              )}
            />
          )}
          <span {...stylex.props(s0.rowTitle)}>{group.label}</span>
          <span {...stylex.props(s0.rowStatus)}>
            <TaskGroupStatusMark statuses={statuses} />
          </span>
          {detail === undefined ? null : (
            <span
              {...stylex.props(s0.groupDetail, failed && s0.groupDetailFailed)}
            >
              {detail}
            </span>
          )}
          <span
            aria-hidden="true"
            {...stylex.props(s0.groupChevron, open && p0.chevronOpen)}
          >
            <Icon name="chevron" size={12} tone="inherit" />
          </span>
        </button>
      </TaskRowWithTrailing>
      {open ? (
        <span
          id={rowsId}
          {...stylex.props(
            s0.groupRows,
            variant === "loose-row" && s0.groupRowsLoose,
          )}
        >
          {group.rows.map((row, index) => (
            <TaskRowChip
              key={row.id}
              task={row}
              variant={index === 0 ? "row" : "continued-row"}
            />
          ))}
        </span>
      ) : null}
    </>
  )
}

export function TaskRows({
  tasks,
  attached = true,
  trailing,
}: {
  readonly tasks: ReadonlyArray<TaskRowEntry>
  readonly attached?: boolean
  readonly trailing?: ReactNode
}) {
  return (
    <span {...stylex.props(s0.rows)} data-outer-message-task-rows="">
      {tasks.map((entry, index) => {
        const variant: TaskRowVariant = !attached
          ? "loose-row"
          : index === 0
            ? "row"
            : "continued-row"
        const rowTrailing = index === tasks.length - 1 ? trailing : undefined
        return taskRowGroup(entry) ? (
          <TaskGroupRow
            key={entry.id}
            group={entry}
            variant={variant}
            trailing={rowTrailing}
          />
        ) : (
          <TaskRowWithTrailing key={entry.id} trailing={rowTrailing}>
            <TaskRowChip task={entry} variant={variant} />
          </TaskRowWithTrailing>
        )
      })}
    </span>
  )
}

export function TaskChip({
  title,
  status = "running",
  statusLabel,
  onOpen,
  preview,
  variant = "chip",
  rowId,
  command,
}: {
  readonly rowId?: string
  readonly command?: string | undefined
  readonly title: string
  readonly status?: TaskBubbleStatus
  readonly statusLabel: string
  readonly onOpen?: () => void
  readonly preview?: ReactNode
  readonly variant?: "chip" | "row" | "continued-row" | "loose-row"
}) {
  const row = variant !== "chip"
  const inOutgoingBubble = useInOutgoingBubble()
  const [pressed, setPressed] = useState(false)
  const focusLeftWithWindow = useRef(false)
  const hoverCard = useHoverCard({
    placement: "below",
    alignment: "start",
    delay: 350,
    hideDelay: 0,
    focusTrigger: "never",
    label: title,
    isEnabled: preview !== undefined,
    isOpen: pressed ? false : undefined,
  })
  return (
    <>
      <button
        ref={preview === undefined ? undefined : hoverCard.ref}
        {...stylex.props(
          row ? s0.row : s0.chip,
          !row && p0.glassChip,
          !row && p0.glassPressable,
          !row && inOutgoingBubble && bubble.chip,
          variant === "loose-row" && s0.rowLoose,
        )}
        type="button"
        aria-label={`Open ${title}, ${statusLabel}`}
        aria-describedby={
          preview === undefined ? undefined : hoverCard.describedBy
        }
        title={preview === undefined ? title : undefined}
        data-outer-task-chip-status={status}
        data-outer-task-row={rowId}
        onFocus={(event) => {
          const returnedWithWindow = focusLeftWithWindow.current
          focusLeftWithWindow.current = false
          if (
            preview !== undefined &&
            !returnedWithWindow &&
            event.currentTarget.matches(":focus-visible")
          ) {
            hoverCard.show()
          }
        }}
        onBlur={(event) => {
          focusLeftWithWindow.current =
            document.activeElement === event.currentTarget
          setPressed(false)
          hoverCard.hide()
        }}
        onMouseLeave={() => {
          setPressed(false)
        }}
        onClick={() => {
          setPressed(true)
          onOpen?.()
        }}
      >
        {row ? (
          <>
            {variant === "loose-row" ? null : (
              <span
                aria-hidden="true"
                {...stylex.props(
                  s0.rowConnector,
                  variant === "continued-row" && s0.rowConnectorContinued,
                )}
              />
            )}
            {command === undefined ? null : (
              <span {...stylex.props(s0.rowCommandIcon)} aria-hidden="true">
                <Icon name="terminal" size={14} tone="inherit" />
              </span>
            )}
            <span {...stylex.props(s0.rowTitle)}>{title}</span>
            {command === undefined ? (
              <span {...stylex.props(s0.rowStatus)}>
                <TaskStatusMark status={status} size={14} outlined />
              </span>
            ) : (
              <span
                {...stylex.props(
                  s0.rowCommandState,
                  status === "failed" && s0.rowCommandFailed,
                )}
                data-outer-command-state=""
              >
                {command}
              </span>
            )}
          </>
        ) : (
          <>
            <span {...stylex.props(s0.chipMark)}>
              <TaskStatusMark status={status} size={14} />
            </span>
            <span {...stylex.props(s0.chipTitle)}>{title}</span>
          </>
        )}
      </button>
      {preview === undefined
        ? null
        : hoverCard.renderHoverCard(preview, {
            xstyle: [m0.popover, menu.surface, s0.previewPopover],
          })}
    </>
  )
}

export type ReferenceDetail = {
  readonly label: string
  readonly value: string
}

export function ReferencePreview({
  name,
  icon,
  meta,
  details = [],
}: {
  readonly name: string
  readonly icon: UiIconName
  readonly meta?: string
  readonly details?: ReadonlyArray<ReferenceDetail>
}) {
  return (
    <span {...stylex.props(s0.previewCard)}>
      <span {...stylex.props(s0.previewHeading)}>
        <span {...stylex.props(s0.previewMark)}>
          <Icon name={icon} size={14} tone="inherit" />
        </span>
        <span {...stylex.props(s0.previewTitle)}>{name}</span>
      </span>
      {meta === undefined ? null : (
        <span {...stylex.props(s0.previewMeta)}>{meta}</span>
      )}
      {details.length === 0 ? null : (
        <span {...stylex.props(s0.referenceDetails)}>
          {details.map((detail) => (
            <span key={detail.label} {...stylex.props(s0.referenceDetail)}>
              <span {...stylex.props(s0.referenceDetailLabel)}>
                {detail.label}
              </span>
              <span {...stylex.props(s0.referenceDetailValue)}>
                {detail.value}
              </span>
            </span>
          ))}
        </span>
      )}
    </span>
  )
}

export function ReferenceChip({
  name,
  icon,
  tone = "accent",
  detail,
  preview,
  onOpen,
}: {
  readonly name: string
  readonly icon: UiIconName
  readonly tone?: "accent" | "subtle"
  readonly detail?: string
  readonly preview?: ReactNode
  readonly onOpen?: () => void
}) {
  const hoverCard = useHoverCard({
    placement: "below",
    alignment: "start",
    delay: 350,
    hideDelay: 0,
    focusTrigger: "never",
    label: name,
    isEnabled: preview !== undefined,
  })
  const inOutgoingBubble = useInOutgoingBubble()
  const content = (
    <>
      <span {...stylex.props(s0.chipMark)}>
        <Icon name={icon} size={12} tone="inherit" />
      </span>
      <span {...stylex.props(s0.chipTitle, tone === "subtle" && s0.chipSubtle)}>
        {name}
      </span>
      {detail === undefined ? null : (
        <span {...stylex.props(s0.chipDetail)}>{detail}</span>
      )}
    </>
  )
  const shared = {
    ref: preview === undefined ? undefined : hoverCard.ref,
    title: preview === undefined ? name : undefined,
    "aria-describedby":
      preview === undefined ? undefined : hoverCard.describedBy,
    "data-outer-reference-chip": "",
  }
  return (
    <>
      {onOpen === undefined ? (
        <span
          {...shared}
          {...stylex.props(
            s0.chip,
            s0.chipStatic,
            p0.glassChip,
            inOutgoingBubble && bubble.chip,
            inOutgoingBubble && bubble.staticChip,
            tone === "subtle" && s0.chipSubtle,
          )}
        >
          {content}
        </span>
      ) : (
        <button
          {...shared}
          type="button"
          onClick={onOpen}
          {...stylex.props(
            s0.chip,
            p0.glassChip,
            inOutgoingBubble && bubble.chip,
            tone === "subtle" && s0.chipSubtle,
          )}
        >
          {content}
        </button>
      )}
      {preview === undefined
        ? null
        : hoverCard.renderHoverCard(preview, {
            xstyle: [
              m0.popover,
              menu.surface,
              s0.previewPopover,
              s0.referencePopover,
            ],
          })}
    </>
  )
}

export function SpaceChip({
  name,
  avatar,
  color,
  onOpen,
}: {
  readonly name: string
  readonly avatar?: string
  readonly color?: string
  readonly onOpen?: () => void
}) {
  const inOutgoingBubble = useInOutgoingBubble()
  const content = (
    <>
      <span {...stylex.props(s0.chipMark)}>
        <Avatar name={name} src={avatar} color={color} size="chip" decorative />
      </span>
      <span
        {...stylex.props(s0.chipTitle, onOpen === undefined && s0.chipMissing)}
      >
        {name}
      </span>
    </>
  )
  return onOpen === undefined ? (
    <span
      {...stylex.props(
        s0.chip,
        s0.chipStatic,
        p0.glassChip,
        inOutgoingBubble && bubble.chip,
        inOutgoingBubble && bubble.staticChip,
      )}
      title={name}
    >
      {content}
    </span>
  ) : (
    <button
      {...stylex.props(
        s0.chip,
        p0.glassChip,
        p0.glassPressable,
        inOutgoingBubble && bubble.chip,
      )}
      type="button"
      aria-label={`Open ${name}`}
      title={name}
      data-outer-space-chip=""
      onClick={onOpen}
    >
      {content}
    </button>
  )
}
