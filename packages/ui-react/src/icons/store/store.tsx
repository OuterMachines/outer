import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function StoreIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <path
        d="M3 9l3-6h12l3 6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M4 13v8h16v-8M9 21v-6h6v6"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M3 9v1a3 3 0 0 0 6 0a3 3 0 0 0 6 0a3 3 0 0 0 6 0V9Z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
