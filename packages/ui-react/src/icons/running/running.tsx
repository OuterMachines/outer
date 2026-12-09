import * as stylex from "@stylexjs/stylex"
import { styles } from "#icons/running/running.stylex"
import type { IconProps } from "#icons/types"
import { followIndicatorMotion } from "#internal/indicator-motion"
import { styles as tones } from "#internal/presentation/primitives.stylex"

const breathPeriodMs = 1200
const breathStaggerMs = 200
const breathPeriod = `${breathPeriodMs}ms`
const breathLowScale = 0.45
const breathHighScale = 1.12
const capStretch = 1 / Math.sqrt(breathLowScale * breathHighScale)

const circleDiameter = 13
const barWidth = 2
const barGap = 2.25
const barCount = 3
const centerBar = (barCount - 1) / 2

const bars = Array.from({ length: barCount }, (_, index) => {
  const offset = (index - centerBar) * (barWidth + barGap)
  const radius = circleDiameter / 2
  return {
    index,
    height: 2 * Math.sqrt(radius * radius - offset * offset),
    delay: `${index * breathStaggerMs - breathPeriodMs}ms`,
  }
})

const fromSixteen = (size: number, value: number) => (size * value) / 16

const roundCaps = (width: number) =>
  `${width / 2}px / ${(width / 2) * capStretch}px`

export function RunningIcon({ size = 18, tone = "muted", label }: IconProps) {
  return (
    <span
      ref={followIndicatorMotion}
      {...stylex.props(
        styles.frame,
        styles.frameSize(size, fromSixteen(size, barGap)),
        tone !== "inherit" && tones[tone],
      )}
      role={label === undefined ? undefined : "status"}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
    >
      {bars.map((bar) => (
        <span
          key={bar.index}
          {...stylex.props(
            styles.bar,
            styles.barSize(
              fromSixteen(size, barWidth),
              fromSixteen(size, bar.height),
              roundCaps(fromSixteen(size, barWidth)),
            ),
            styles.barTiming(breathPeriod, bar.delay),
          )}
        />
      ))}
    </span>
  )
}
