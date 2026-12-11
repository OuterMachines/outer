import type { PromptContribution } from "@outer/gate/contracts"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"
import { loadedPluginCopiesForTask } from "#outer/plugins/loaded-plugins-service"

const PLUGIN_RULES_DIRECTORY = "rules" as const
const MAX_PLUGIN_RULE_FILE_BYTES = 131_072

function isContainedIn(root: string, candidate: string, sep: string) {
  const prefix = root.endsWith(sep) ? root : `${root}${sep}`
  return candidate.startsWith(prefix)
}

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
      const realRoot = yield* fileSystem
        .realPath(plugin.root)
        .pipe(Effect.orElseSucceed(() => null))
      if (realRoot === null) continue
      const folder = path.join(realRoot, PLUGIN_RULES_DIRECTORY)
      const folderIsSymlink = yield* fileSystem.readLink(folder).pipe(
        Effect.as(true),
        Effect.orElseSucceed(() => false),
      )
      if (folderIsSymlink) continue
      const folderInfo = yield* fileSystem
        .stat(folder)
        .pipe(Effect.orElseSucceed(() => null))
      if (folderInfo?.type !== "Directory") continue
      const realFolder = yield* fileSystem
        .realPath(folder)
        .pipe(Effect.orElseSucceed(() => null))
      if (realFolder === null || !isContainedIn(realRoot, realFolder, path.sep))
        continue
      const integrityFilePaths = Object.keys(plugin.artifact.integrity.files)
      const declaredRuleNames =
        integrityFilePaths.length > 0
          ? new Set(
              integrityFilePaths.flatMap((entryPath) => {
                const match = /^rules\/([^/]+\.md)$/u.exec(entryPath)
                return match?.[1] === undefined ? [] : [match[1]]
              }),
            )
          : null
      const names = (yield* fileSystem
        .readDirectory(realFolder)
        .pipe(Effect.orElseSucceed(() => [])))
        .filter(
          (name) =>
            name.endsWith(".md") &&
            !name.includes("/") &&
            !name.includes("\\") &&
            (declaredRuleNames === null || declaredRuleNames.has(name)),
        )
        .toSorted(compareCanonicalText)
      for (const name of names) {
        const file = path.join(realFolder, name)
        const fileIsSymlink = yield* fileSystem.readLink(file).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        )
        if (fileIsSymlink) continue
        const realFile = yield* fileSystem
          .realPath(file)
          .pipe(Effect.orElseSucceed(() => null))
        if (realFile === null || !isContainedIn(realFolder, realFile, path.sep))
          continue
        const info = yield* fileSystem
          .stat(realFile)
          .pipe(Effect.orElseSucceed(() => null))
        if (
          info?.type !== "File" ||
          Number(info.size) > MAX_PLUGIN_RULE_FILE_BYTES
        )
          continue
        const content = (yield* fileSystem
          .readFileString(realFile)
          .pipe(Effect.orElseSucceed(() => ""))).trim()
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
