import { IconFrame } from "#icons/icon-frame/icon-frame"
import type { IconProps } from "#icons/types"

export function BranchIcon(props: IconProps) {
  return (
    <IconFrame {...props} viewBox="0 0 24 24">
      <circle
        cx="6"
        cy="5"
        r="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />{" "}
      <circle
        cx="6"
        cy="19"
        r="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />{" "}
      <circle
        cx="18"
        cy="19"
        r="2.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />{" "}
      <path
        d="M6 7.5v9M18 16.5v-7a4.5 4.5 0 0 0-4.5-4.5H12m2-2-2 2 2 2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </IconFrame>
  )
}
