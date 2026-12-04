import { createContext } from "react"

export const OuterBotIdentityContext = createContext<
  { readonly label: string; readonly avatar?: string } | undefined
>(undefined)
