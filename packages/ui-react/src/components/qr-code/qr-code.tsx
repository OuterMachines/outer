import { styles } from "#components/qr-code/qr-code.stylex"
import * as stylex from "@stylexjs/stylex"
import { useMemo } from "react"
import { encodeQrMatrix } from "#internal/qr-code-matrix"

const QUIET_ZONE = 4

export function QrCode({
  value,
  label,
  size = 176,
}: {
  readonly value: string
  readonly label: string
  readonly size?: number
}) {
  const path = useMemo(() => {
    const matrix = encodeQrMatrix(value)
    if (matrix === undefined) return undefined
    const segments: Array<string> = []
    matrix.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) segments.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`)
      }),
    )
    return { d: segments.join(""), extent: matrix.length + QUIET_ZONE * 2 }
  }, [value])
  if (path === undefined) return null
  return (
    <svg
      {...stylex.props(styles.code)}
      role="img"
      aria-label={label}
      width={size}
      height={size}
      viewBox={`0 0 ${path.extent} ${path.extent}`}
      shapeRendering="crispEdges"
    >
      <path d={path.d} fill="#000000" />
    </svg>
  )
}
