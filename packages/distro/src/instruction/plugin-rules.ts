import type { PromptContribution } from "@outer/gate/contracts"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { loadedPluginCopiesForTask } from "#outer/plugins/loaded-plugins-service"

const PLUGIN_RULES_DIRECTORY = "rules" as const

export function pluginRuleSections(input: {
  readonly spaceId: string
  readonly personId: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem
    const path = yield* Path
    const plugins = (yield* loadedPluginCopiesForTask(input))
      .filter((plugin) =>
        plugin.places.some(
          (place) => !place.account && place.spaceId === input.spaceId,
        ),
      )
      .toSorted((left, right) =>
        compareCanonicalText(left.pluginId, right.pluginId),
      )
    const sections: Array<PromptContribution> = []
    const read = new Set<string>()
    for (const plugin of plugins) {
      if (read.has(plugin.fingerprint)) continue
      read.add(plugin.fingerprint)
      const folder = path.join(plugin.root, PLUGIN_RULES_DIRECTORY)
      if (!(yield* fileSystem.exists(folder))) continue
      const names = (yield* fileSystem.readDirectory(folder))
        .filter((name) => name.endsWith(".md"))
        .toSorted(compareCanonicalText)
      for (const name of names) {
        const file = path.join(folder, name)
        if ((yield* fileSystem.stat(file)).type !== "File") continue
        const content = (yield* fileSystem.readFileString(file)).trim()
        if (content.length === 0) continue
        sections.push({
          contributionId: `plugin.rules.${plugin.pluginId}.${name}`,
          version: plugin.fingerprint,
          content: `${plugin.pluginId} plugin, ${PLUGIN_RULES_DIRECTORY}/${name}:\n${content}`,
        })
      }
    }
    return sections
  })
}
