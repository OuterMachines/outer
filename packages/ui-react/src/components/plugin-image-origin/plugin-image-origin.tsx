import { pluginImageSource } from "@outer/design-contract"
import { createContext, type ReactNode, useContext } from "react"

const PluginImageOrigin = createContext<string | undefined>(undefined)

export function PluginImageOriginProvider({
  origin,
  children,
}: {
  readonly origin: string | undefined
  readonly children: ReactNode
}) {
  return <PluginImageOrigin value={origin}>{children}</PluginImageOrigin>
}

export function usePluginImageSource(image: string | undefined) {
  return pluginImageSource(image, useContext(PluginImageOrigin))
}
