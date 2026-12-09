import type { Types } from "effect"
import type { GatewayProviderAuthCredential } from "#outer/gateway/http/types"

export type LentAccess = Extract<
  GatewayProviderAuthCredential,
  { readonly type: "oauth" }
>

const lent = new Map<string, LentAccess>()

const lentKey = (accountId: string, version: number) =>
  `${accountId}:${version}`

export function heldLentAccess(accountId: string, version: number) {
  return lent.get(lentKey(accountId, version))
}

export function holdLentAccess(input: {
  readonly accountId: string
  readonly version: number
  readonly access: LentAccess
}) {
  for (const key of lent.keys())
    if (key.startsWith(`${input.accountId}:`)) lent.delete(key)
  const access: Types.Mutable<LentAccess> = {
    type: "oauth",
    access: input.access.access,
  }
  if (input.access.expires !== undefined) access.expires = input.access.expires
  if (input.access.accountId !== undefined)
    access.accountId = input.access.accountId
  if (input.access.enterpriseUrl !== undefined)
    access.enterpriseUrl = input.access.enterpriseUrl
  lent.set(lentKey(input.accountId, input.version), access)
}

export function forgetLentAccess(accountId: string) {
  for (const key of lent.keys())
    if (key.startsWith(`${accountId}:`)) lent.delete(key)
}
