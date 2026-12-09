import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function ChevronUpIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 20 20">
      <path
        d="M5 12.5 10 7.5l5 5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
