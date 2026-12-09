import { useCallback, useState } from "react"
import * as stylex from "@stylexjs/stylex"
import { styles } from "#components/composer/composer.stylex"

export function DictationWaveform({
  readLevels,
  bars = 128,
}: {
  readonly readLevels: () => ReadonlyArray<number>
  readonly bars?: number
}) {
  const [levels, setLevels] = useState(readLevels)
  const bind = useCallback(
    (element: SVGSVGElement | null) => {
      if (!element) return undefined
      const draw = () => {
        setLevels(readLevels())
        frame = requestAnimationFrame(draw)
      }
      let frame = requestAnimationFrame(draw)
      return () => cancelAnimationFrame(frame)
    },
    [readLevels],
  )
  return (
    <svg
      ref={bind}
      {...stylex.props(styles.waveform)}
      viewBox={`0 0 ${bars * 6} 32`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, index) => {
        const height = 2 + (levels[index - (bars - levels.length)] ?? 0) * 22
        return (
          <line
            key={index}
            x1={index * 6 + 3}
            x2={index * 6 + 3}
            y1={16 - height / 2}
            y2={16 + height / 2}
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
          />
        )
      })}
    </svg>
  )
}
