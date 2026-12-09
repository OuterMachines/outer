import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function FilterIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 20 20">
      <path
        d="M3 5h14M5.5 10h9M8 15h4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </IconFrame>
  )
}
