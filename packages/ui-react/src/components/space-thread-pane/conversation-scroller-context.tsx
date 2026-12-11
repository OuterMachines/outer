import { createContext } from "react"

export const ConversationScrollerContext = createContext<HTMLElement | null>(
  null,
)

export const ConversationAnchorContext = createContext<
  ((element: HTMLElement) => void) | undefined
>(undefined)
