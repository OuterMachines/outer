import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function SettingsIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <path
        d="m9.5 3-.6 2.2-1.8 1-2.2-.6-2.4 4.2 1.6 1.6v2.2l-1.6 1.6 2.4 4.2 2.2-.6 1.8 1 .6 2.2h5l.6-2.2 1.8-1 2.2.6 2.4-4.2-1.6-1.6v-2.2l1.6-1.6-2.4-4.2-2.2.6-1.8-1L14.5 3z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />{" "}
      <circle
        cx="12"
        cy="12.5"
        r="3.2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
