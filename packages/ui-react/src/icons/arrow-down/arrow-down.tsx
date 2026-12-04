import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function ArrowDownIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 16 16">
      <path
        d="M8 3v10m-4-4 4 4 4-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
