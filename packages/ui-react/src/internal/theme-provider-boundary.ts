import { createContext, use } from "react"

export const OuterThemeProviderBoundaryContext = createContext(false)

export function useOuterThemeProviderBoundary() {
  return use(OuterThemeProviderBoundaryContext)
}
