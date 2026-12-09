import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function AlertIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 16 16">
      <circle
        cx="8"
        cy="8"
        r="6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />{" "}
      <path
        d="M8 4.5V8.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />{" "}
      <circle cx="8" cy="11" r="0.8" fill="currentColor" />
    </IconFrame>
  )
}
