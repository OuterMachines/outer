import { personRef } from "@outer/gate/contracts/context-identity"
import { compareCanonicalText } from "@outer/utils/canonical-json"
import { Context, Effect, Layer } from "effect"
import type { GatewayMcpServerRecord } from "#outer/gateway/http/types"
import { mcpServerRecord } from "#outer/mcp/server-records"
import { SpaceRulesStore } from "#outer/spaces/space-rules"
import { accountMcpServersFile } from "#outer/users/account-files"
import {
  AccountSettingsError,
  accountSpaceNotHereYet,
  accountSpaceOf,
  readAccountFile,
} from "#outer/users/account-settings"

type OuterMcpRepositoryApi = {
  readonly listMcpServers: (input: {
    readonly personId: string
  }) => Effect.Effect<ReadonlyArray<GatewayMcpServerRecord>>
  readonly getMcpServer: (input: {
    readonly personId: string
    readonly serverId: string
  }) => Effect.Effect<GatewayMcpServerRecord | null>
}

export class OuterMcpRepository extends Context.Service<
  OuterMcpRepository,
  OuterMcpRepositoryApi
>()("@outer/distro/OuterMcpRepository") {}

function personMcpServers(personId: string) {
  return Effect.gen(function* () {
    const owner = personRef(personId)
    const space = yield* accountSpaceOf(owner)
    const file = yield* readAccountFile({ owner, file: accountMcpServersFile })
    const at = (yield* (yield* SpaceRulesStore).current(space.id)).revision
      .committedAt
    return Object.entries(file.value.mcpServers)
      .map(([serverId, definition]) =>
        mcpServerRecord({
          id: `mcp:${serverId}`,
          personId,
          serverId,
          definition,
          custodySpaceId: space.id,
          at,
        }),
      )
      .toSorted((left, right) =>
        compareCanonicalText(left.serverId, right.serverId),
      )
  }).pipe(
    Effect.catchIf(
      (cause) =>
        (cause instanceof AccountSettingsError &&
          accountSpaceNotHereYet(cause)) ||
        ("code" in cause &&
          (cause.code === "not_found" || cause.code === "not_authorized")),
      () => Effect.succeed([]),
    ),
  )
}

export const outerMcpRepositoryLayer = Layer.effect(
  OuterMcpRepository,
  Effect.gen(function* () {
    const context =
      yield* Effect.context<
        Effect.Services<ReturnType<typeof personMcpServers>>
      >()
    const list = (personId: string) =>
      personMcpServers(personId).pipe(Effect.provide(context), Effect.orDie)
    return OuterMcpRepository.of({
      listMcpServers: (input) => list(input.personId),
      getMcpServer: (input) =>
        list(input.personId).pipe(
          Effect.map(
            (servers) =>
              servers.find((server) => server.serverId === input.serverId) ??
              null,
          ),
        ),
    })
  }),
)
