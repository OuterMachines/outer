import { createHash } from "node:crypto"
import {
  type ExecutionProviderAuthProfile,
  ExecutionProviderAuthProfileSchema,
  EXECUTION_CREDENTIAL_SCHEMA_VERSION,
} from "@outer/gate/contracts/execution-credentials"
import { Schema } from "effect"

type ProviderAuthProjectionSource = {
  readonly personId: string
  readonly providerId: string
  readonly credentialType: "api_key" | "oauth" | null
  readonly connected: boolean
  readonly updatedAt: string | null
  readonly connectionId?: string
  readonly credentialVersion?: string
}

const decodeProfile = Schema.decodeUnknownSync(
  ExecutionProviderAuthProfileSchema,
  { onExcessProperty: "error" },
)

function sha256(value: string): `sha256:${string}` {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

function publicId(prefix: string, value: string) {
  return `${prefix}:${createHash("sha256").update(value).digest("hex")}`
}

export function executionProviderAuthProfile(
  source: ProviderAuthProjectionSource,
): ExecutionProviderAuthProfile {
  const personId = source.personId
  const providerId = source.providerId.trim()
  const versionIdentity = [
    "provider-credential-version.v1",
    personId,
    providerId,
    source.credentialType ?? "unknown",
    source.updatedAt ?? "undated",
    source.connectionId ?? "legacy",
    source.credentialVersion ?? "legacy",
  ].join("\0")
  const credentialRef = source.connected
    ? {
        schemaVersion: EXECUTION_CREDENTIAL_SCHEMA_VERSION,
        kind: "credential_ref" as const,
        credentialRefId: publicId(
          "credential-ref",
          [
            "provider-credential.v1",
            personId,
            providerId,
            source.connectionId ?? "legacy",
          ].join("\0"),
        ),
        credentialVersionId: publicId("credential-version", versionIdentity),
        providerId,
        versionFingerprint: sha256(versionIdentity),
        bearer: false as const,
        resolution: "host_only" as const,
      }
    : null

  return decodeProfile({
    schemaVersion: EXECUTION_CREDENTIAL_SCHEMA_VERSION,
    providerId,
    connected: source.connected,
    credentialType: source.credentialType,
    credentialRef,
    updatedAt: source.updatedAt,
  })
}

export function executionProviderAuthProfiles(
  sources: ReadonlyArray<ProviderAuthProjectionSource>,
  allowedProviderIds?: ReadonlySet<string>,
): ReadonlyArray<ExecutionProviderAuthProfile> {
  return sources
    .filter(
      (source) =>
        allowedProviderIds === undefined ||
        allowedProviderIds.has(source.providerId.trim()),
    )
    .map(executionProviderAuthProfile)
}
