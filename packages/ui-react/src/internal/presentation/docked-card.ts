import { createContext, useContext } from "react"

export const DockedCardContext = createContext(false)

export const useInDockedCard = () => useContext(DockedCardContext)
