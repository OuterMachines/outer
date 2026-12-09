import type { McpServerCapabilities } from "@outer/gate"
import { Effect, Option } from "effect"
import { standingSpaceIdOf } from "#outer/spaces/designations"
import { OuterAppsRepository } from "../repository.js"
import { OuterAppToolProviderRegistry } from "../tool-provider-registry.js"

const APP_PROVIDER_PREFLIGHT_RETRY_TIMEOUT_MS = 3_000

function hasMcpCapabilities(capabilities: McpServerCapabilities) {
  return (
    capabilities.tools.length > 0 ||
    capabilities.resources.length > 0 ||
    capabilities.prompts.length > 0
  )
}

function hasExpectedAppToolProvider(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId?: string
}) {
  return Effect.gen(function* () {
    const apps = yield* OuterAppsRepository
    const connections = yield* apps.listConnections({
      personId: input.personId,
    })
    const named =
      input.spaceId === undefined
        ? yield* standingSpaceIdOf(input.personId, input.spaceSlug)
        : Option.some(input.spaceId)
    return connections.some(
      (connection) =>
        connection.status === "active" &&
        connection.scopes.includes("tools.provide") &&
        (connection.reach === null ||
          Option.match(named, {
            onNone: () => false,
            onSome: (spaceId) =>
              connection.reach?.spaceIds.some(
                (approved) => approved === spaceId,
              ) === true,
          })),
    )
  })
}

const addressedSpace = (input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId?: string
}) => ({
  personId: input.personId,
  spaceSlug: input.spaceSlug,
  ...(input.spaceId === undefined ? {} : { spaceId: input.spaceId }),
})

function listAppToolProviderServers(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId?: string
}) {
  return Effect.gen(function* () {
    const toolProviders = yield* OuterAppToolProviderRegistry
    return yield* toolProviders.listServers(addressedSpace(input))
  })
}

export function listAppToolProviderServersWithPreflightRetry(input: {
  readonly personId: string
  readonly spaceSlug: string
  readonly spaceId?: string
  readonly waitForProviders?: boolean
  readonly mcpCapabilities: ReadonlyArray<McpServerCapabilities>
}) {
  return Effect.gen(function* () {
    if (input.waitForProviders === false) {
      return yield* listAppToolProviderServers(input)
    }
    const retryWhenEmpty =
      !input.mcpCapabilities.some(hasMcpCapabilities) &&
      (yield* hasExpectedAppToolProvider(addressedSpace(input)))
    if (!retryWhenEmpty) {
      return yield* listAppToolProviderServers(input)
    }
    const toolProviders = yield* OuterAppToolProviderRegistry
    return yield* toolProviders.awaitServers({
      ...addressedSpace(input),
      timeoutMs: APP_PROVIDER_PREFLIGHT_RETRY_TIMEOUT_MS,
    })
  })
}
