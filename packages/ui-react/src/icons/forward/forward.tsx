import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function ForwardIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 16 16">
      <path
        d="m10 3 4 4-4 4M14 7H7a4 4 0 0 0-4 4v2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
