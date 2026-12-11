import {
  type SetupPermissionsDeclaration,
  SetupPermissionsDeclarationSchema,
  type SetupPermissionsEntry,
} from "@outer/gate/contracts/processor-setup"
import { Data, Effect, Option, Schema } from "effect"
import { userMcpServerRecord } from "#outer/apps/services/mcp-runtime-preparation"
import { callOwnPlaceMcpTool } from "#outer/processor-setup/own-place-mcp"
import {
  type GatewayPluginRuntimeSource,
  sourceProviderCapabilities,
} from "#outer/plugins/runtime-source-schema"
import { listActiveGatewayPluginRuntimeSourcesForUser } from "#outer/plugins/plugin-sources"
import type { ProcessorSetupHost } from "#outer/processor-setup/processor-setup-probes"

const ManagedMcpSetupSchema = Schema.Struct({
  serverId: Schema.Trim.check(Schema.isMinLength(1)),
  setup: Schema.Struct({ permissions: SetupPermissionsDeclarationSchema }),
})

const GrantsSchema = Schema.Record(Schema.String, Schema.Json)

const SETUP_PERMISSIONS_PROBE_DEADLINE = "3 seconds"

type SetupPermissionsCandidate = {
  readonly pluginId: string
  readonly serverId: string
  readonly declaration: SetupPermissionsDeclaration
}

function setupPermissionsCandidates(
  sources: ReadonlyArray<
    Pick<GatewayPluginRuntimeSource, "pluginId" | "providers">
  >,
): ReadonlyArray<SetupPermissionsCandidate> {
  return sources.flatMap((source) =>
    sourceProviderCapabilities(source, "managed_mcp_server").flatMap(
      (capability) =>
        Option.match(
          Schema.decodeUnknownOption(ManagedMcpSetupSchema)(capability),
          {
            onNone: () => [],
            onSome: (declared) => [
              {
                pluginId: source.pluginId,
                serverId: declared.serverId.toLowerCase(),
                declaration: declared.setup.permissions,
              },
            ],
          },
        ),
    ),
  )
}

function setupPermissionsEntry(input: {
  readonly candidate: SetupPermissionsCandidate
  readonly grants: Option.Option<Readonly<Record<string, Schema.Json>>>
}): SetupPermissionsEntry {
  return {
    pluginId: input.candidate.pluginId,
    serverId: input.candidate.serverId,
    application: input.candidate.declaration.application,
    permissions: input.candidate.declaration.permissions.map((permission) => {
      const granted = Option.map(input.grants, (grants) => grants[permission])
      return {
        permission,
        state: Option.match(granted, {
          onNone: () => "unchecked" as const,
          onSome: (value) =>
            value === true
              ? ("granted" as const)
              : value === false
                ? ("missing" as const)
                : ("unchecked" as const),
        }),
      }
    }),
    grantable: input.candidate.declaration.grant !== undefined,
  }
}

function callOnThisComputer(input: {
  readonly personId: string
  readonly pluginId: string
  readonly serverId: string
  readonly toolName: string
  readonly args: Readonly<Record<string, Schema.Json>>
}) {
  return Effect.gen(function* () {
    const record = yield* userMcpServerRecord({
      personId: input.personId,
      serverId: input.serverId,
      ownerPluginId: input.pluginId,
    })
    if (record?.place === undefined || record.ownerPluginId !== input.pluginId)
      return yield* Effect.fail(
        new Error(`MCP server ${input.serverId} does not run in a place.`),
      )
    return yield* callOwnPlaceMcpTool({
      pluginId: input.pluginId,
      serverId: input.serverId,
      server: record.place,
      toolName: input.toolName,
      args: input.args,
    })
  })
}

export class SetupPermissionsGrantError extends Data.TaggedError(
  "SetupPermissionsGrantError",
)<{
  readonly code: "unknown_server" | "not_grantable" | "not_this_computer"
  readonly message: string
}> {}

const SETUP_PERMISSIONS_GRANT_DEADLINE = "30 seconds"

export function grantSetupPermissions(input: {
  readonly personId: string
  readonly host: ProcessorSetupHost
  readonly pluginId: string
  readonly serverId: string
}) {
  return Effect.gen(function* () {
    const candidate = setupPermissionsCandidates(
      yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId).pipe(
        Effect.orElseSucceed(() => []),
      ),
    ).find(
      (entry) =>
        entry.pluginId === input.pluginId &&
        entry.serverId === input.serverId.toLowerCase(),
    )
    if (candidate === undefined)
      return yield* new SetupPermissionsGrantError({
        code: "unknown_server",
        message: `No installed plugin ${input.pluginId} declares permissions for ${input.serverId}.`,
      })
    const grant = candidate.declaration.grant
    if (grant === undefined)
      return yield* new SetupPermissionsGrantError({
        code: "not_grantable",
        message: `${candidate.declaration.application.displayName} cannot ask for its permissions from here.`,
      })
    if (input.host !== "local")
      return yield* new SetupPermissionsGrantError({
        code: "not_this_computer",
        message:
          "Permissions are granted on the computer that runs the plugin.",
      })
    yield* callOnThisComputer({
      personId: input.personId,
      pluginId: candidate.pluginId,
      serverId: candidate.serverId,
      toolName: grant.tool,
      args: { ...grant.arguments },
    }).pipe(
      Effect.timeoutOption(SETUP_PERMISSIONS_GRANT_DEADLINE),
      Effect.ignore,
    )
    return yield* setupPermissionsStatus(input)
  })
}

export function setupPermissionsStatus(input: {
  readonly personId: string
  readonly host: ProcessorSetupHost
}) {
  return Effect.gen(function* () {
    const candidates = setupPermissionsCandidates(
      yield* listActiveGatewayPluginRuntimeSourcesForUser(input.personId, {
        duringReload: "use_latest",
      }).pipe(Effect.orElseSucceed(() => [])),
    )
    if (candidates.length === 0 || input.host !== "local")
      return candidates.map((candidate) =>
        setupPermissionsEntry({ candidate, grants: Option.none() }),
      )
    return yield* Effect.forEach(
      candidates,
      (candidate) =>
        Effect.gen(function* () {
          const reported = yield* callOnThisComputer({
            personId: input.personId,
            pluginId: candidate.pluginId,
            serverId: candidate.serverId,
            toolName: candidate.declaration.probe.tool,
            args: { ...candidate.declaration.probe.arguments },
          }).pipe(
            Effect.option,
            Effect.timeoutOption(SETUP_PERMISSIONS_PROBE_DEADLINE),
            Effect.map(Option.flatten),
          )
          return setupPermissionsEntry({
            candidate,
            grants: Option.flatMap(reported, (result) =>
              Schema.decodeUnknownOption(GrantsSchema)(
                result.structuredContent,
              ),
            ),
          })
        }),
      { concurrency: 4 },
    )
  })
}
