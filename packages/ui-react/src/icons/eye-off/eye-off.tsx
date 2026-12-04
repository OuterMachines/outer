import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function EyeOffIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <path
        d="M9.9 5.75A9.6 9.6 0 0 1 12 5.5c5.75 0 9.25 6.5 9.25 6.5a17 17 0 0 1-2.4 3.25M14.1 14.2a3 3 0 0 1-4.3-4.3M17.2 17.2A9.4 9.4 0 0 1 12 18.5C6.25 18.5 2.75 12 2.75 12a17.4 17.4 0 0 1 4.05-5.2M3.5 3.5l17 17"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
