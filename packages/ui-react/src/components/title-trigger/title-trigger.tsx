import { styles as s0 } from "#internal/presentation/primitives.stylex"
import { styles as s1 } from "#components/title-trigger/title-trigger.stylex"
import { styles as skeleton } from "#components/space-thread-pane/space-thread-skeleton.stylex"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useRef, useState } from "react"
import { Duration, Effect } from "effect"
import { Text } from "#components/text/text"
import { Avatar } from "#components/avatar/avatar"
import { RunningIcon } from "#icons/running/running"
import {
  type PointerMenuItem,
  PointerMenu,
} from "#components/popup-menu/popup-menu"
import {
  type TaskWait,
  TaskWaitList,
  useTaskWaitCard,
} from "#components/task-bubble/task-bubble"

const statusFadeMs = 180
const statusRotation = Duration.millis(3500)

export function TitleTrigger({
  label,
  avatar,
  color,
  status,
  statusLoading = false,
  statusBusy = false,
  agent,
  showAvatar = true,
  waits,
  menu,
  onPress,
}: {
  readonly label: string
  readonly avatar?: string
  readonly color?: string
  readonly showAvatar?: boolean
  readonly agent?: {
    readonly label: string
    readonly avatar?: string
  }
  readonly status?: string | ReadonlyArray<string>
  readonly statusLoading?: boolean
  readonly statusBusy?: boolean
  readonly waits?: {
    readonly heading: string
    readonly items: ReadonlyArray<TaskWait>
  }
  readonly menu?: {
    readonly label: string
    readonly items: ReadonlyArray<PointerMenuItem>
  }
  readonly onPress?: () => void
}) {
  const waitCard = useTaskWaitCard({
    label: waits?.heading ?? label,
    enabled: waits !== undefined && waits.items.length > 0,
  })
  const statuses = typeof status === "string" ? [status] : (status ?? [])
  const rotating = statuses.length > 1
  const [rotation, setRotation] = useState(0)
  const shown =
    statuses.length === 0 ? undefined : statuses[rotation % statuses.length]
  const bindRotation = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null || !rotating) return undefined
      const fiber = Effect.runFork(
        Effect.sleep(statusRotation).pipe(
          Effect.andThen(Effect.sync(() => setRotation((turn) => turn + 1))),
          Effect.forever,
        ),
      )
      return () => fiber.interruptUnsafe()
    },
    [rotating],
  )
  const [shownStatus, setShownStatus] = useState<{
    readonly current?: string
    readonly previous?: string
    readonly change: number
  }>({ current: shown, change: 0 })
  if (shownStatus.current !== shown) {
    setShownStatus({
      current: shown,
      previous: shownStatus.current,
      change: shownStatus.change + 1,
    })
  }
  const statusChange = shownStatus.change
  const fadeInStatus = useCallback(
    (element: HTMLSpanElement | null) => {
      if (
        element === null ||
        statusChange === 0 ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return
      element.animate([{ opacity: 0 }, { opacity: 1 }], {
        duration: statusFadeMs,
        easing: "ease-out",
      })
    },
    [statusChange],
  )
  const fadeOutStatus = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return
      const clear = () =>
        setShownStatus((shown) =>
          shown.change === statusChange
            ? { current: shown.current, change: shown.change }
            : shown,
        )
      if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        clear()
        return
      }
      element.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: statusFadeMs,
        easing: "ease-in",
        fill: "forwards",
      }).onfinish = clear
    },
    [statusChange],
  )
  const previousSize = useRef<{ width: number; height: number }>(undefined)
  const animateBadge = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null) return
      const previous = previousSize.current
      const active = element.getAnimations()
      const interrupted =
        active.length > 0 ? element.getBoundingClientRect() : undefined
      for (const animation of active) animation.cancel()
      const { width, height } = element.getBoundingClientRect()
      previousSize.current = { width, height }
      const start = interrupted ?? previous
      if (
        start === undefined ||
        window.matchMedia("(prefers-reduced-motion: reduce)").matches
      )
        return
      if (start.width === width && start.height === height) return
      element.animate(
        [
          { width: `${start.width}px`, height: `${start.height}px` },
          { width: `${width}px`, height: `${height}px` },
        ],
        { duration: 260, easing: "cubic-bezier(0.2, 0, 0, 1)" },
      )
    },
    [shown, shownStatus.previous, label, agent?.label],
  )
  return (
    <>
      <PointerMenu
        label={menu?.label ?? label}
        items={menu?.items}
        triggerXstyle={s1.menuTrigger}
      >
        <button
          ref={waitCard.enabled ? waitCard.triggerRef : undefined}
          {...(waitCard.enabled ? waitCard.triggerProps : {})}
          {...stylex.props(
            s0.button,
            s0.glassTrigger,
            s1.titleTrigger,
            onPress === undefined && !waitCard.enabled && s1.staticTrigger,
          )}
          type="button"
          data-outer-wait-trigger={waitCard.enabled ? "" : undefined}
          onClick={waitCard.enabled ? waitCard.triggerProps.onClick : onPress}
        >
          {!showAvatar ? null : (
            <span {...stylex.props(s0.glass, s0.glassWithinTrigger, s1.avatar)}>
              {agent === undefined ? (
                <Avatar
                  name={label}
                  src={avatar}
                  color={color}
                  size="identity"
                  decorative
                  clear
                />
              ) : (
                <span {...stylex.props(s1.groupAvatar)}>
                  <span {...stylex.props(s1.groupLarge)}>
                    <Avatar
                      name={agent.label}
                      src={agent.avatar}
                      size="groupLarge"
                      decorative
                      clear
                    />
                  </span>
                  <span {...stylex.props(s1.groupSmall)}>
                    <Avatar
                      name={label}
                      src={avatar}
                      color={color}
                      size="groupSmall"
                      decorative
                    />
                  </span>
                </span>
              )}
            </span>
          )}
          <span
            ref={animateBadge}
            {...stylex.props(s0.glass, s0.glassWithinTrigger, s1.nameBadge)}
          >
            <span {...stylex.props(s1.label)}>
              <Text size="label" truncate>
                {agent === undefined ? label : `${agent.label} · ${label}`}
              </Text>
            </span>
            {statusLoading && shown === undefined ? (
              <span {...stylex.props(s1.activityStatus)} aria-busy="true">
                <span {...stylex.props(skeleton.block, s1.statusSkeleton)} />
              </span>
            ) : shown === undefined &&
              shownStatus.previous === undefined ? null : (
              <span
                {...stylex.props(
                  s1.activityStatus,
                  statusBusy && s1.busyActivityStatus,
                )}
                ref={bindRotation}
                aria-live={rotating ? "off" : "polite"}
                data-outer-space-activity=""
              >
                {statusBusy && shown !== undefined ? (
                  <RunningIcon size={12} tone="muted" />
                ) : null}
                {shown === undefined ? null : (
                  <span
                    key={`current-${statusChange}`}
                    ref={fadeInStatus}
                    {...stylex.props(s1.busyStatusText)}
                  >
                    {shown}
                  </span>
                )}
                {shownStatus.previous === undefined ? null : (
                  <span
                    key={`previous-${statusChange}`}
                    ref={fadeOutStatus}
                    aria-hidden
                    {...stylex.props(
                      shown !== undefined && s1.outgoingActivityStatus,
                    )}
                  >
                    {shownStatus.previous}
                  </span>
                )}
              </span>
            )}
          </span>
        </button>
      </PointerMenu>
      {waits === undefined
        ? null
        : waitCard.render(
            <TaskWaitList
              heading={waits.heading}
              waits={waits.items}
              onOpened={waitCard.hide}
            />,
          )}
    </>
  )
}
