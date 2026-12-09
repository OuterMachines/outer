import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function DownloadIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 20 20">
      <path
        d="M10 2v10m-4-4 4 4 4-4M4 13v4h12v-4"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
