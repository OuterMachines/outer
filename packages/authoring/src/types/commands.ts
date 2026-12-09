export type PluginCliCommandDefinition = {
  command: string
  description?: string
}

export type PluginRuntimeCommandResult =
  | boolean
  | string
  | void
  | {
      handled?: boolean
      message?: string
    }

export type PluginRuntimeCommandContext = {
  personId: string
  spaceSlug: string
  channelId: string
  chatJid: string
  commandName: string
  query: string
  sendMessage(text: string): Promise<void>
}

export type PluginRuntimeCommandDefinition = {
  name: string
  aliases?: string[]
  usage?: string
  description?: string
  channelIds?: string[]
  execute(
    context: PluginRuntimeCommandContext,
    query: string,
  ): PluginRuntimeCommandResult | Promise<PluginRuntimeCommandResult>
}
