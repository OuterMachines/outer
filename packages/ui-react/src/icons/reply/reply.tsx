import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function ReplyIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 16 16">
      <path
        d="m6 3-4 4 4 4M2 7h7a4 4 0 0 1 4 4v2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
