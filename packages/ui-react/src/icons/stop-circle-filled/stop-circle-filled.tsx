import { useId } from "react"
import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function StopCircleFilledIcon(props: IconProps) {
  const mask = useId()
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <mask id={mask}>
        <rect width="24" height="24" fill="white" />
        <rect
          x="9.25"
          y="9.25"
          width="5.5"
          height="5.5"
          rx="1.1"
          fill="black"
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
