import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function QuoteIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 16 16">
      <circle cx="4.6" cy="10.2" r="2.1" fill="currentColor" />
      <circle cx="11.4" cy="10.2" r="2.1" fill="currentColor" />
      <path
        d="M2.5 10.2c0-2.9 1.3-4.8 3.7-5.7M9.3 10.2c0-2.9 1.3-4.8 3.7-5.7"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.3"
        strokeLinecap="round"
      />
    </IconFrame>
  )
}
