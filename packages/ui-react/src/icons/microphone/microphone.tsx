import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function MicrophoneIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <path
        d="M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3ZM5 10v2a7 7 0 0 0 14 0v-2M12 19v3M8 22h8"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
