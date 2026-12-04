import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function BotIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <rect
        x="4"
        y="7"
        width="16"
        height="13"
        rx="4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
      <path
        d="M12 7V3M2 12v4m20-4v4M9 16h6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="8.5" cy="12" r="1" fill="currentColor" />
      <circle cx="15.5" cy="12" r="1" fill="currentColor" />
      <circle cx="12" cy="3" r="1" fill="currentColor" />
    </IconFrame>
  )
}
