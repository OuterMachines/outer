import { createContext } from "react"

export const SettingsVariantContext = createContext<"panel" | "page">("panel")
