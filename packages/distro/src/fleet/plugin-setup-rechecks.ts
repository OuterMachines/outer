import { Effect } from "effect"

export const recheckWanted = new Set<string>()
export const recheckListeners = new Set<() => void>()

export const recheckPluginSetup = (pluginId: string | null) =>
  Effect.sync(() => {
    recheckWanted.add(pluginId ?? "*")
    for (const listener of recheckListeners) listener()
  })
