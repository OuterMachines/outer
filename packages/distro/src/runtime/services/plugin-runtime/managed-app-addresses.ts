import { Context, Option } from "effect"

export const ManagedAppAddresses = Context.Reference<{
  readonly refusedApp: (input: {
    readonly pluginId: string
    readonly env: Readonly<Record<string, string>>
  }) => Option.Option<string>
  readonly refusedServer: (input: {
    readonly pluginId: string
    readonly serverId: string
  }) => Option.Option<string>
}>("@outer/distro/ManagedAppAddresses", {
  defaultValue: () => ({
    refusedApp: () => Option.none(),
    refusedServer: () => Option.none(),
  }),
})
