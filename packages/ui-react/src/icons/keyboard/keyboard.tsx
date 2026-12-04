import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function KeyboardIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <rect
        x="3"
        y="6"
        width="18"
        height="12"
        rx="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M7 10h.01M11 10h.01M15 10h.01M18 10h.01M7 14h7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
