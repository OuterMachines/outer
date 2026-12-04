import { durableIdentityBase64Url } from "#outer/crypto/hash"
import type { GatewayProviderAuthRecord } from "#outer/gateway/http/types"
import { Option, Result, Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"

export function providerAuthAccountIdentity(
  record: Pick<
    GatewayProviderAuthRecord,
    "credential" | "providerId" | "accountProviderId"
  >,
) {
  const credential = record.credential
  const subject =
    credential?.type === "oauth"
      ? credential.accountId?.trim() || credential.refresh || credential.access
      : credential?.type === "api_key"
        ? credential.key
        : "disconnected"
  return durableIdentityBase64Url("outer.provider-auth.account.v1", [
    record.accountProviderId ?? record.providerId,
    credential?.type === "oauth" && credential.accountId?.trim()
      ? "account"
      : (credential?.type ?? "none"),
    credential?.type === "oauth" ? (credential.enterpriseUrl ?? "") : "",
    subject,
  ])
}

const EmailSchema = Schema.String.check(
  Schema.isPattern(/^[^\s@]+@[^\s@]+\.[^\s@]+$/u),
)
const decodeTokenEmail = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Union([
      Schema.Struct({ email: EmailSchema }),
      Schema.Struct({
        "https://api.openai.com/profile": Schema.Struct({ email: EmailSchema }),
      }),
    ]),
  ),
)

function tokenEmail(token: string | undefined) {
  const payload = token?.split(".")[1]
  if (payload === undefined) return undefined
  const text = Base64Url.decodeString(payload)
  if (Result.isFailure(text)) return undefined
  return Option.match(decodeTokenEmail(text.success), {
    onNone: () => undefined,
    onSome: (claims) =>
      "email" in claims
        ? claims.email
        : claims["https://api.openai.com/profile"].email,
  })
}

export function providerAuthAccountLabel(
  credential: GatewayProviderAuthRecord["credential"],
): string | undefined {
  if (credential?.type === "oauth")
    return tokenEmail(credential.access) ?? tokenEmail(credential.refresh)
  if (credential?.type === "api_key" && credential.key.length >= 8)
    return `API key ending ${credential.key.slice(-4)}`
  return undefined
}
