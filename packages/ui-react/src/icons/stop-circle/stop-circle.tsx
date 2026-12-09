import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function StopCircleIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <circle
        cx="12"
        cy="12"
        r="8.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
      />
      <rect
        x="9.25"
        y="9.25"
        width="5.5"
        height="5.5"
        rx="1.1"
        fill="currentColor"
      />
    </IconFrame>
  )
}
