import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"

export const ACCOUNT_INVITE_LIFETIME_MS = 86_400_000
export const ACCOUNT_INVITE_WRONG_GUESS_LIMIT = 5
export const ACCOUNT_INVITE_LINK_ROUTE = "/invite/"

export const AccountInviteIdSchema = Schema.String.check(
  Schema.isPattern(/^account-invite:[0-9a-f-]{36}$/),
)
export type AccountInviteId = Schema.Schema.Type<typeof AccountInviteIdSchema>

export const AccountInviteCreateInputSchema = Schema.Struct({})

export const AccountInviteCreatedSchema = Schema.Struct({
  inviteId: AccountInviteIdSchema,
  code: GatewayNonEmptyStringSchema.annotate({
    description:
      "The code the invited person enters, shown as XXXX-XXXX. It is returned once, when the invite is made, and the Gateway keeps only its hash.",
  }),
  expiresAt: GatewayNonEmptyStringSchema,
})
export type AccountInviteCreated = Schema.Schema.Type<
  typeof AccountInviteCreatedSchema
>

export const AccountInviteRefusalCodeSchema = Schema.Literals([
  "invite_code_required",
  "invite_code_invalid",
  "invite_code_expired",
  "invite_code_used",
  "invite_code_spent",
])
export type AccountInviteRefusalCode = Schema.Schema.Type<
  typeof AccountInviteRefusalCodeSchema
>

export function accountInviteLink(input: {
  readonly origin: string
  readonly code: string
}) {
  return `${input.origin.replace(/\/+$/u, "")}/#${ACCOUNT_INVITE_LINK_ROUTE}${encodeURIComponent(input.code)}`
}

export function parseAccountInviteLink(
  text: string,
): { readonly origin: string; readonly code: string } | undefined {
  if (!URL.canParse(text.trim())) return undefined
  const url = new URL(text.trim())
  if (url.protocol !== "https:" && url.protocol !== "http:") return undefined
  const route = url.hash.replace(/^#/u, "")
  if (!route.startsWith(ACCOUNT_INVITE_LINK_ROUTE)) return undefined
  let code: string
  try {
    code = decodeURIComponent(
      route.slice(ACCOUNT_INVITE_LINK_ROUTE.length),
    ).trim()
  } catch {
    return undefined
  }
  return code === "" ? undefined : { origin: url.origin, code }
}
