import { useCallback, useState } from "react"
import * as stylex from "@stylexjs/stylex"
import { styles } from "#components/composer/composer.stylex"

const clockOf = (milliseconds: number) => {
  const seconds = Math.floor(milliseconds / 1000)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`
}

export function RecordingDuration({
  running,
  color,
  readable,
}: {
  readonly running: boolean
  readonly color: string
  readonly readable: boolean
}) {
  const [elapsed, setElapsed] = useState(0)
  const follow = useCallback(
    (element: HTMLSpanElement | null) => {
      if (element === null || !running) return undefined
      const startedAt = performance.now()
      const timer = setInterval(
        () => setElapsed(performance.now() - startedAt),
        200,
      )
      return () => clearInterval(timer)
    },
    [running],
  )
  return (
    <span
      ref={follow}
      {...stylex.props(
        styles.duration,
        styles.recordingInk(color),
        readable && styles.readableInk,
      )}
      role="timer"
      aria-label="Recording time"
    >
      {clockOf(elapsed)}
    </span>
  )
}
