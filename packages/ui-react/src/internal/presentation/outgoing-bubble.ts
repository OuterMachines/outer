import { createContext, useContext } from "react"

export const OutgoingBubbleContext = createContext(false)

export const useInOutgoingBubble = () => useContext(OutgoingBubbleContext)
