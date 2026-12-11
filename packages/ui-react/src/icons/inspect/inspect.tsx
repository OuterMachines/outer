import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function InspectIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 20 20">
      <path
        d="M16.2 9.5a6.5 6.5 0 1 0-6.7 6.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="M13 9.5a3.3 3.3 0 1 0-3.5 3.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <path
        d="m10.8 10.8 5.6 2.1-2.4.9-.9 2.4-2.3-5.4Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.35"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
