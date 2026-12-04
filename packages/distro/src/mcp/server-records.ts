import {
  isHttpMcpServer,
  isSecretRef,
  type McpServerDefinition,
} from "@outer/gate/contracts/account-settings"
import { Option, Schema, type Types } from "effect"
import type { GatewayMcpServerRecord } from "#outer/gateway/http/types"
import type { GatewayPluginRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { titleFromIdentifier } from "#outer/shared/format"

const PLUGIN_REMOTE_MCP_SERVER_AT = "2026-01-01T00:00:00.000Z"

export function mcpServerRecord(input: {
  readonly id: string
  readonly personId: string
  readonly serverId: string
  readonly definition: McpServerDefinition
  readonly custodySpaceId: string
  readonly at: string
}): GatewayMcpServerRecord {
  const definition = input.definition
  const displayName = definition.name ?? titleFromIdentifier(input.serverId)
  if (!isHttpMcpServer(definition)) {
    const env = Object.entries(definition.env ?? {})
    const secretEnv = env.flatMap(([name, value]) =>
      isSecretRef(value) ? [{ name, secret: value.secret }] : [],
    )
    return {
      id: input.id,
      personId: input.personId,
      serverId: input.serverId,
      displayName,
      source: "user",
      transportKind: "process",
      url: null,
      command: definition.command,
      args: [...(definition.args ?? [])],
      env: Object.fromEntries(
        env.flatMap(([name, value]) =>
          typeof value === "string" ? [[name, value] as const] : [],
        ),
      ),
      ...(secretEnv.length === 0
        ? {}
        : {
            secretEnv,
            apiHosts: [...(definition.apiHosts ?? [])],
            custodySpaceId: input.custodySpaceId,
          }),
      enabled: true,
      createdAt: input.at,
      updatedAt: input.at,
    }
  }
  const headers = Object.entries(definition.headers ?? {})
  const secretHeaders = [
    ...headers.flatMap(([header, value]) =>
      isSecretRef(value) ? [{ header, secret: value.secret, prefix: "" }] : [],
    ),
    ...(definition.auth !== undefined && "secret" in definition.auth
      ? [
          {
            header: "Authorization",
            secret: definition.auth.secret,
            prefix: "Bearer ",
          },
        ]
      : []),
  ]
  return {
    id: input.id,
    personId: input.personId,
    serverId: input.serverId,
    displayName,
    source: "user",
    transportKind: "streamable_http",
    url: definition.url,
    command: "",
    args: [],
    env: Object.fromEntries(
      headers.flatMap(([header, value]) =>
        typeof value === "string" ? [[header, value] as const] : [],
      ),
    ),
    ...(secretHeaders.length === 0 ? {} : { secretHeaders }),
    custodySpaceId: input.custodySpaceId,
    enabled: true,
    createdAt: input.at,
    updatedAt: input.at,
  }
}

const OAuthClientSettingSchema = Schema.Trim.check(Schema.isMinLength(1))
const decodeClientId = Schema.decodeUnknownOption(OAuthClientSettingSchema)

export function pluginRemoteMcpServerRecords(input: {
  readonly personId: string
  readonly spaceId: string
  readonly sources: ReadonlyArray<GatewayPluginRuntimeSource>
}): ReadonlyArray<GatewayMcpServerRecord> {
  return input.sources.flatMap((source) => {
    const place = (source.pinnedIn ?? []).find(
      (candidate) => !candidate.account && candidate.spaceId === input.spaceId,
    )
    if (place === undefined) return []
    return (source.remoteMcpServers ?? []).map((server) => {
      const clientId =
        server.oauthClient === undefined
          ? Option.none()
          : decodeClientId(place.options?.[server.oauthClient.clientIdSetting])
      const secret =
        server.oauthClient === undefined
          ? undefined
          : place.options?.[server.oauthClient.clientSecretSetting]
      const record: Types.Mutable<GatewayMcpServerRecord> = {
        id: `plugin-remote:${source.pluginId}:${server.id}`,
        personId: input.personId,
        serverId: server.id,
        displayName: server.name,
        source: "plugin",
        ownerPluginId: source.pluginId,
        transportKind: "streamable_http",
        url: server.url,
        command: "",
        args: [],
        env: {},
        custodySpaceId: input.spaceId,
        enabled: true,
        createdAt: PLUGIN_REMOTE_MCP_SERVER_AT,
        updatedAt: PLUGIN_REMOTE_MCP_SERVER_AT,
      }
      if (server.auth === "account") record.accountPluginId = source.pluginId
      if (server.auth === "account" && server.scopes !== undefined)
        record.accountScopes = server.scopes
      if (Option.isSome(clientId))
        record.oauthClient = isSecretRef(secret)
          ? { clientId: clientId.value, clientSecret: secret.secret }
          : { clientId: clientId.value }
      return record
    })
  })
}
