import { useId } from "react"
import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function CheckCircleFilledIcon(props: IconProps) {
  const mask = useId()
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <mask id={mask}>
        <rect width="24" height="24" fill="white" />
        <path
          d="m8.5 12.2 2.4 2.4 4.6-5"
          fill="none"
          stroke="black"
          strokeWidth="1.9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </mask>
      <circle
        cx="12"
        cy="12"
        r="9.35"
        fill="currentColor"
        mask={`url(#${mask})`}
      />
    </IconFrame>
  )
}
