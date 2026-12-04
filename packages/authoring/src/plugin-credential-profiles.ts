import {
  ExecutionProviderAuthProfileSchema,
  type ExecutionProviderAuthProfile,
} from "@outer/gate/contracts/execution-credentials"
import { Option, Schema } from "effect"

const decodeProfile = Schema.decodeUnknownOption(
  ExecutionProviderAuthProfileSchema,
)
const CredentialContextSchema = Schema.Struct({
  credentialProfiles: Schema.optional(Schema.Array(Schema.Unknown)),
  providerIds: Schema.optional(Schema.Array(Schema.String)),
})

export function pluginCredentialProfiles(
  context: unknown,
): ReadonlyArray<ExecutionProviderAuthProfile> {
  const decoded = Schema.decodeUnknownOption(CredentialContextSchema)(context)
  if (Option.isNone(decoded)) return []
  const allowedIds = new Set(decoded.value.providerIds ?? [])
  return (decoded.value.credentialProfiles ?? []).flatMap((candidate) => {
    const profile = decodeProfile(candidate)
    return Option.isSome(profile) && allowedIds.has(profile.value.providerId)
      ? [profile.value]
      : []
  })
}
