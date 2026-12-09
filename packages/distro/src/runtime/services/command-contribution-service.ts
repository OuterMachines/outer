import type { GatewayServiceEffect } from "@outer/gate/contracts/common"
import type { TaskSnapshot } from "@outer/gate/contracts/task-commands"
import {
  type CommandExecuteInput,
  type CommandExecuteResult,
  type CommandListInput,
  type GatewayCommandActionType,
  type GatewayCommandDefinition,
  GatewayCommandDefinitionSchema,
  type GatewayCommandHandlerRegistration,
  GatewayCommandHandlerRegistrationSchema,
} from "@outer/gate"
import {
  Effect,
  Context as EffectContext,
  Layer,
  Schema,
  type Scope,
} from "effect"

export type CommandContributionContext = {
  readonly personId: string
  readonly spaceSlug: string
}

type CommandExecutionHandlerContext = {
  readonly command: GatewayCommandDefinition
  readonly input: CommandExecuteInput
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId: string | null
  readonly requestedThread: TaskSnapshot | null
  readonly serviceScope: Scope.Scope
}

type CommandExecutionHandler = {
  readonly registration: GatewayCommandHandlerRegistration
  readonly execute: (
    context: CommandExecutionHandlerContext,
  ) => GatewayServiceEffect<CommandExecuteResult>
}

type CommandContributionProvider = {
  readonly id: string
  readonly commands: (
    context: CommandContributionContext,
  ) => GatewayServiceEffect<ReadonlyArray<GatewayCommandDefinition>>
  readonly handlers: ReadonlyArray<CommandExecutionHandler>
}

type CommandContributionRegistryApi = {
  readonly listCommands: (
    context: CommandContributionContext,
  ) => GatewayServiceEffect<ReadonlyArray<GatewayCommandDefinition>>
  readonly handlers: () => Effect.Effect<ReadonlyArray<CommandExecutionHandler>>
}

export type CommandProviderRegistryApi = {
  readonly list: (
    context: CommandContributionContext,
  ) => GatewayServiceEffect<ReadonlyArray<GatewayCommandDefinition>>
}

type CommandExecutionRegistryApi = {
  readonly has: (
    actionType: GatewayCommandActionType,
  ) => Effect.Effect<boolean, Error>
  readonly get: (
    actionType: GatewayCommandActionType,
  ) => Effect.Effect<CommandExecutionHandler, Error>
}

type CommandSurfaceProjectionInput = {
  readonly commands: ReadonlyArray<GatewayCommandDefinition>
  readonly surface?: CommandListInput["surface"]
  readonly hasThread: boolean
  readonly hasTranscriptHistory: boolean
}

type CommandSurfaceProjectionServiceApi = {
  readonly project: (
    input: CommandSurfaceProjectionInput,
  ) => GatewayServiceEffect<ReadonlyArray<GatewayCommandDefinition>>
}

export class CommandContributionRegistry extends EffectContext.Service<
  CommandContributionRegistry,
  CommandContributionRegistryApi
>()("@outer/distro/CommandContributionRegistry") {}

export class CommandProviderRegistry extends EffectContext.Service<
  CommandProviderRegistry,
  CommandProviderRegistryApi
>()("@outer/distro/CommandProviderRegistry") {}

export class CommandExecutionRegistry extends EffectContext.Service<
  CommandExecutionRegistry,
  CommandExecutionRegistryApi
>()("@outer/distro/CommandExecutionRegistry") {}

export class CommandSurfaceProjectionService extends EffectContext.Service<
  CommandSurfaceProjectionService,
  CommandSurfaceProjectionServiceApi
>()("@outer/distro/CommandSurfaceProjectionService") {}

export function defineCommand(input: GatewayCommandDefinition) {
  return Schema.decodeUnknownSync(GatewayCommandDefinitionSchema)(input)
}

export function defineCommandHandler(input: {
  readonly actionType: GatewayCommandActionType
  readonly execute: CommandExecutionHandler["execute"]
}): CommandExecutionHandler {
  return {
    registration: Schema.decodeUnknownSync(
      GatewayCommandHandlerRegistrationSchema,
    )({
      actionType: input.actionType,
    }),
    execute: input.execute,
  }
}

export const CommandContribution = {
  layer(input: {
    readonly id: string
    readonly commands:
      | ReadonlyArray<GatewayCommandDefinition>
      | CommandContributionProvider["commands"]
    readonly handlers?: ReadonlyArray<CommandExecutionHandler>
  }): CommandContributionProvider {
    const commandEffect = (context: CommandContributionContext) =>
      typeof input.commands === "function"
        ? input.commands(context)
        : Effect.succeed(input.commands)
    return {
      id: input.id,
      commands: (context) =>
        commandEffect(context).pipe(
          Effect.map((definitions) =>
            definitions.map((definition) =>
              Schema.decodeUnknownSync(GatewayCommandDefinitionSchema)(
                definition,
              ),
            ),
          ),
        ),
      handlers: input.handlers ?? [],
    }
  },
}

function uniqueCommands(
  commands: ReadonlyArray<GatewayCommandDefinition>,
): ReadonlyArray<GatewayCommandDefinition> {
  const seen = new Set<string>()
  return commands.filter((command) => {
    const key = `${command.surfaces.join(",")}:${command.name}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function commandContributionRegistryLayer<R>(input: {
  readonly providers: ReadonlyArray<
    Effect.Effect<CommandContributionProvider, never, R>
  >
}) {
  return Layer.effect(
    CommandContributionRegistry,
    Effect.map(Effect.all(input.providers), (providers) =>
      CommandContributionRegistry.of({
        listCommands: (context) =>
          Effect.gen(function* () {
            const commandGroups = yield* Effect.forEach(
              providers,
              (provider) => provider.commands(context),
              { concurrency: "unbounded" },
            )
            return uniqueCommands(commandGroups.flat())
          }),
        handlers: () =>
          Effect.succeed(providers.flatMap((provider) => provider.handlers)),
      }),
    ),
  )
}

export const commandProviderRegistryLayer = Layer.effect(
  CommandProviderRegistry,
  Effect.map(CommandContributionRegistry, (contributions) =>
    CommandProviderRegistry.of({ list: contributions.listCommands }),
  ),
)

export const commandExecutionRegistryLayer = Layer.effect(
  CommandExecutionRegistry,
  Effect.gen(function* () {
    const contributions = yield* CommandContributionRegistry
    const handlerByActionType = Effect.gen(function* () {
      const handlers = yield* contributions.handlers()
      const map = new Map<GatewayCommandActionType, CommandExecutionHandler>()
      for (const handler of handlers) {
        const actionType = handler.registration.actionType
        if (map.has(actionType)) {
          return yield* Effect.fail(
            new Error(`Duplicate command handler for "${actionType}".`),
          )
        }
        map.set(actionType, handler)
      }
      return map
    })
    return CommandExecutionRegistry.of({
      has: (actionType) =>
        handlerByActionType.pipe(Effect.map((map) => map.has(actionType))),
      get: (actionType) =>
        Effect.gen(function* () {
          const handler = (yield* handlerByActionType).get(actionType)
          if (!handler) {
            return yield* Effect.fail(
              new Error(`Missing command handler for "${actionType}".`),
            )
          }
          return handler
        }),
    })
  }),
)

function commandSupportsSurface(
  command: GatewayCommandDefinition,
  surface: CommandListInput["surface"] | undefined,
): boolean {
  if (!surface) return true
  if (!command.surfaces.includes(surface)) return false
  return command.entrypoint.kind !== "view"
}

function commandRequiresSourceThread(
  command: GatewayCommandDefinition,
): boolean {
  return command.requirements?.includes("source_thread") ?? false
}

function commandRequiresSourceThreadHistory(
  command: GatewayCommandDefinition,
): boolean {
  return command.requirements?.includes("source_thread_history") ?? false
}

export const commandSurfaceProjectionServiceLayer = Layer.effect(
  CommandSurfaceProjectionService,
  Effect.gen(function* () {
    const executionRegistry = yield* CommandExecutionRegistry
    return CommandSurfaceProjectionService.of({
      project: (input) =>
        Effect.gen(function* () {
          return yield* Effect.filter(input.commands, (command) =>
            Effect.gen(function* () {
              if (!commandSupportsSurface(command, input.surface)) return false
              if (commandRequiresSourceThread(command) && !input.hasThread) {
                return false
              }
              if (
                commandRequiresSourceThreadHistory(command) &&
                !input.hasTranscriptHistory
              ) {
                return false
              }
              if (command.entrypoint.kind === "view") return false
              return yield* executionRegistry.has(command.entrypoint.actionType)
            }),
          )
        }),
    })
  }),
)
