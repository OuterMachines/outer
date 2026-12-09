import { styles as s0 } from "#components/message/message.stylex"
import * as stylex from "@stylexjs/stylex"
import { useCallback, useState } from "react"

const TICK_MS = 30_000

const listeners = new Set<(now: number) => void>()
let timer: ReturnType<typeof setInterval> | undefined

const subscribe = (listener: (now: number) => void) => {
  listeners.add(listener)
  if (timer === undefined) {
    timer = setInterval(() => {
      const now = Date.now()
      for (const notify of listeners) notify(now)
    }, TICK_MS)
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && timer !== undefined) {
      clearInterval(timer)
      timer = undefined
    }
  }
}

const relativeFormat = new Intl.RelativeTimeFormat(undefined, {
  style: "narrow",
  numeric: "auto",
})

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
})

const fullFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
})

const relativeLabel = (sentAt: number, current: number) => {
  const seconds = Math.max(0, Math.round((current - sentAt) / 1000))
  if (seconds < 60) return relativeFormat.format(0, "second")
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return relativeFormat.format(-minutes, "minute")
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return relativeFormat.format(-hours, "hour")
  const days = Math.floor(hours / 24)
  if (days < 7) return relativeFormat.format(-days, "day")
  return dateFormat.format(sentAt)
}

export function MessageTime({
  sentAt,
  visible,
  placement,
  receipt,
}: {
  readonly sentAt: string
  readonly visible: boolean
  readonly placement: "inline" | "inline-end" | "start" | "end"
  readonly receipt?: string
}) {
  const [current, setCurrent] = useState(Date.now)
  const [labels, setLabels] = useState<{
    readonly current: string | undefined
    readonly previous: string | undefined
  }>({ current: receipt, previous: undefined })
  if (labels.current !== receipt)
    setLabels({ current: receipt, previous: labels.current })
  const follow = useCallback((element: HTMLTimeElement | null) => {
    if (element === null) return undefined
    setCurrent(Date.now())
    return subscribe(setCurrent)
  }, [])
  const time = Date.parse(sentAt)
  if (Number.isNaN(time)) return null
  return (
    <span
      title={fullFormat.format(time)}
      data-outer-message-receipt={receipt}
      {...stylex.props(
        s0.timeStack,
        (placement === "start" || placement === "end") && s0.floatingTime,
        placement === "start" && s0.floatingTimeStart,
        placement === "end" && s0.floatingTimeEnd,
        (placement === "end" || placement === "inline-end") && s0.timeStackEnd,
      )}
    >
      <time
        ref={follow}
        dateTime={sentAt}
        aria-hidden={receipt !== undefined || undefined}
        {...stylex.props(
          s0.time,
          s0.stackedTime,
          visible && s0.timeVisible,
          receipt !== undefined && s0.timeHidden,
        )}
      >
        {relativeLabel(time, current)}
      </time>
      {labels.previous === undefined ? null : (
        <span
          key={`previous:${labels.previous}`}
          aria-hidden
          onAnimationEnd={() =>
            setLabels((shown) =>
              shown.previous === labels.previous
                ? { current: shown.current, previous: undefined }
                : shown,
            )
          }
          {...stylex.props(s0.time, s0.stackedTime, s0.receiptLeaving)}
        >
          {labels.previous}
        </span>
      )}
      {receipt === undefined ? null : (
        <span
          key={`current:${receipt}`}
          {...stylex.props(s0.time, s0.stackedTime, s0.receiptArriving)}
        >
          {receipt}
        </span>
      )}
    </span>
  )
}
