import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import { type GatewayPluginArtifactRuntimeSource } from "#outer/plugins/runtime-source-schema"
import { Schema } from "effect"
import { sha256Hex } from "#outer/crypto/hash"
import { Effect } from "effect"

const decodeGatewayJsonValue = Schema.decodeUnknownSync(GatewayJsonValueSchema)

const stableJson = sharedCanonicalJson

export function managedMcpConfigCacheKey(input: {
  readonly databasePath?: string
  readonly personId: string
  readonly source: Pick<
    GatewayPluginArtifactRuntimeSource,
    | "pluginKey"
    | "pluginId"
    | "artifactFingerprint"
    | "serviceSettings"
    | "userSettings"
  >
  readonly serverId: string
  readonly spaceSlug?: string
}) {
  return sha256Hex([
    sharedCanonicalJson([
      input.databasePath?.trim() ?? "",
      input.personId,
      input.spaceSlug?.trim().toLowerCase() ?? "__user__",
      input.source.pluginKey ?? input.source.pluginId,
      input.source.artifactFingerprint ?? "artifact:null",
      input.serverId.trim().toLowerCase(),
      stableJson(
        decodeGatewayJsonValue({
          serviceSettings: input.source.serviceSettings ?? null,
          userSettings: input.source.userSettings ?? null,
        }),
      ),
    ]),
  ]).pipe(Effect.map((digest) => `sha256:${digest}`))
}
