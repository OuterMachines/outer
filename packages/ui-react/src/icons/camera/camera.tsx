import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function CameraIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 20 20">
      <path
        d="M3.2 6.8a1.8 1.8 0 0 1 1.8-1.8h1.5l1-1.6a1.2 1.2 0 0 1 1-.6h3a1.2 1.2 0 0 1 1 .6l1 1.6H15a1.8 1.8 0 0 1 1.8 1.8v7.6a1.8 1.8 0 0 1-1.8 1.8H5a1.8 1.8 0 0 1-1.8-1.8V6.8Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle
        cx="10"
        cy="10.6"
        r="2.8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
      />
    </IconFrame>
  )
}
