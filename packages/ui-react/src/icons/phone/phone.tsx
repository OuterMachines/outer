import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function PhoneIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <path
        d="m8.4 3.2 2.1 4.1a1.5 1.5 0 0 1-.3 1.7l-1.6 1.6a13.5 13.5 0 0 0 4.8 4.8l1.6-1.6a1.5 1.5 0 0 1 1.7-.3l4.1 2.1a1.5 1.5 0 0 1 .8 1.6l-.4 2a2 2 0 0 1-2 1.6A17.2 17.2 0 0 1 3.2 4.8a2 2 0 0 1 1.6-2l2-.4a1.5 1.5 0 0 1 1.6.8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
