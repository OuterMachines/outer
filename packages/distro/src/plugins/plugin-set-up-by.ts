import type { SqliteGatewayDatabase } from "@outer/gate-adapters/sqlite"
import { Effect, Option, Schema } from "effect"
import { PluginSetupContributionSchema } from "#outer/plugins/artifact-schemas"
import { pluginLinkAction } from "#outer/plugins/linked-accounts"
import {
  type LoadedPlugin,
  loadedPluginCopies,
} from "#outer/plugins/loaded-plugins-service"
import type { OfferedAppSetUp } from "#outer/plugins/offered-apps"
import { pluginAccountRows } from "#outer/plugins/plugin-accounts"

export const pluginSetupOf = (plugin: LoadedPlugin) =>
  Schema.decodeUnknownOption(PluginSetupContributionSchema)(
    plugin.artifact.contributions.contributes.setup,
  )

export function pluginSetUpBy(
  copies: ReadonlyArray<LoadedPlugin>,
): OfferedAppSetUp | undefined {
  if (copies.length === 0) return undefined
  const setups = copies.map((copy) =>
    Option.getOrUndefined(pluginSetupOf(copy)),
  )
  return {
    connects: setups.some((setup) => (setup?.spaceFields ?? []).length > 0),
    links: copies.some((copy) => pluginLinkAction(copy) !== null),
    account: setups.find((setup) => setup?.account !== undefined)?.account,
  }
}

export function pluginAwaitingItsAccount(input: {
  readonly personId: string
  readonly pluginId: string
}): Effect.Effect<Option.Option<string>, never, SqliteGatewayDatabase> {
  return Effect.gen(function* () {
    const copies = (yield* loadedPluginCopies).filter(
      (copy) => copy.pluginId === input.pluginId,
    )
    const [copy] = copies
    if (copy === undefined || pluginSetUpBy(copies)?.account === undefined)
      return Option.none()
    const accounts = yield* pluginAccountRows(input.personId, input.pluginId)
    return accounts.length > 0
      ? Option.none()
      : Option.some(copy.artifact.manifest.displayName)
  })
}
