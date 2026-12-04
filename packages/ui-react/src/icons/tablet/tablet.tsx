import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function TabletIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <rect
        x="5"
        y="3"
        width="14"
        height="18"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M9 7h6M9 11h6M9 15h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
