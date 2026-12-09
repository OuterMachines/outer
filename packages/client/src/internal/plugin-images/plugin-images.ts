import { useResource } from "@outer/constellation/react-dom"
import { OuterPluginsResource } from "#internal/plugins"

export const usePluginImages = (): ReadonlyMap<string, string> => {
  const plugins = useResource(OuterPluginsResource, { version: 1 })
  return new Map(
    plugins.status === "ready" || plugins.status === "refreshing"
      ? plugins.value.sections.flatMap((section) =>
          section.plugins.flatMap((plugin) =>
            plugin.image === undefined
              ? []
              : [[plugin.pluginId ?? plugin.id, plugin.image] as const],
          ),
        )
      : [],
  )
}
