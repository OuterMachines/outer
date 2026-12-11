import {
  ComputerAddressCertificateSchema,
  ComputerAddressOriginSchema,
  ComputerAddressTrustSchema,
} from "@outer/gate/contracts/computer-addresses"
import {
  ContextIdentityIdSchema,
  ContextIdentitySchema,
} from "@outer/gate/contracts/context-identity"
import { Schema } from "effect"
import { GatewayNonEmptyStringSchema } from "./common.js"

export const SHARED_SPACE_INVITE_LIFETIME_MS = 24 * 60 * 60 * 1000
export const SHARED_SPACE_INVITE_WRONG_GUESS_LIMIT = 5
export const SHARED_SPACE_SESSION_LIFETIME_MS = 15 * 60 * 1000
export const SHARED_SPACE_SOCKET_TICKET_LIFETIME_MS = 60 * 1000
export const SHARED_SPACE_INVITE_LINK_ROUTE = "/shared-space-invite/"
export const SHARED_SPACE_SESSION_PROOF_SCHEMA_VERSION =
  "outer.shared-space-session-proof.v2" as const

export const SharedSpaceRoleSchema = Schema.Literals(["contributor", "viewer"])
export type SharedSpaceRole = Schema.Schema.Type<typeof SharedSpaceRoleSchema>

export const SharedSpaceMemberStatusSchema = Schema.Literals([
  "active",
  "revoked",
])
export type SharedSpaceMemberStatus = Schema.Schema.Type<
  typeof SharedSpaceMemberStatusSchema
>

export const SharedSpaceConnectionStatusSchema = Schema.Literals([
  "connected",
  "offline",
  "revoked",
])
export type SharedSpaceConnectionStatus = Schema.Schema.Type<
  typeof SharedSpaceConnectionStatusSchema
>

export const SpaceSharedRoomSummarySchema = Schema.Struct({
  remote: Schema.Boolean,
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  role: Schema.Literals(["owner", "contributor", "viewer"]),
  status: SharedSpaceConnectionStatusSchema,
  remoteSlug: Schema.optional(GatewayNonEmptyStringSchema),
})
export type SpaceSharedRoomSummary = Schema.Schema.Type<
  typeof SpaceSharedRoomSummarySchema
>

export const SharedSpaceInviteCreateInputSchema = Schema.Struct({
  role: Schema.optional(SharedSpaceRoleSchema),
  label: Schema.optional(Schema.NullOr(Schema.String)),
})
export type SharedSpaceInviteCreateInput = Schema.Schema.Type<
  typeof SharedSpaceInviteCreateInputSchema
>

export const SharedSpaceInviteCreatedSchema = Schema.Struct({
  inviteId: GatewayNonEmptyStringSchema,
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  spaceName: Schema.String,
  ownerName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  code: GatewayNonEmptyStringSchema,
  addresses: Schema.Array(GatewayNonEmptyStringSchema),
  inviteLink: Schema.NullOr(GatewayNonEmptyStringSchema),
  expiresAt: GatewayNonEmptyStringSchema,
})
export type SharedSpaceInviteCreated = Schema.Schema.Type<
  typeof SharedSpaceInviteCreatedSchema
>

export const SharedSpacePendingInviteSchema = Schema.Struct({
  inviteId: GatewayNonEmptyStringSchema,
  role: SharedSpaceRoleSchema,
  label: Schema.NullOr(Schema.String),
  createdAt: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
})
export type SharedSpacePendingInvite = Schema.Schema.Type<
  typeof SharedSpacePendingInviteSchema
>

export const SharedSpaceMemberSchema = Schema.Struct({
  personId: ContextIdentityIdSchema,
  displayName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  status: SharedSpaceMemberStatusSchema,
  joinedAt: GatewayNonEmptyStringSchema,
  updatedAt: GatewayNonEmptyStringSchema,
  roomPublicKeyPresent: Schema.Boolean,
})
export type SharedSpaceMember = Schema.Schema.Type<
  typeof SharedSpaceMemberSchema
>

export const SharedSpaceSharingOverviewSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  spaceName: Schema.String,
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  members: Schema.Array(SharedSpaceMemberSchema),
  pendingInvites: Schema.Array(SharedSpacePendingInviteSchema),
})
export type SharedSpaceSharingOverview = Schema.Schema.Type<
  typeof SharedSpaceSharingOverviewSchema
>

export const SharedSpaceMemberUpdateInputSchema = Schema.Struct({
  role: Schema.optional(SharedSpaceRoleSchema),
  access: Schema.optional(SharedSpaceMemberStatusSchema),
})
export type SharedSpaceMemberUpdateInput = Schema.Schema.Type<
  typeof SharedSpaceMemberUpdateInputSchema
>

export const SharedSpaceInviteRedeemInputSchema = Schema.Struct({
  code: GatewayNonEmptyStringSchema,
  member: ContextIdentitySchema,
  displayName: Schema.optional(Schema.NullOr(Schema.String)),
  roomPublicKey: GatewayNonEmptyStringSchema,
  deviceName: Schema.optional(Schema.NullOr(Schema.String)),
})
export type SharedSpaceInviteRedeemInput = Schema.Schema.Type<
  typeof SharedSpaceInviteRedeemInputSchema
>

export const SharedSpaceOwnerComputerSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
  certificate: Schema.NullOr(ComputerAddressCertificateSchema),
  addresses: Schema.Array(
    Schema.Struct({
      url: ComputerAddressOriginSchema,
      trust: ComputerAddressTrustSchema,
    }),
  ),
}).annotate({
  description:
    "One of the owner's computers a guest may open a room session on: its id, the certificate its encrypted addresses serve, and its addresses.",
})
export type SharedSpaceOwnerComputer = Schema.Schema.Type<
  typeof SharedSpaceOwnerComputerSchema
>

export const SharedSpaceInviteRedeemedSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  spaceName: Schema.String,
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  computers: Schema.Array(SharedSpaceOwnerComputerSchema),
  computerId: GatewayNonEmptyStringSchema,
  joinedAt: GatewayNonEmptyStringSchema,
})
export type SharedSpaceInviteRedeemed = Schema.Schema.Type<
  typeof SharedSpaceInviteRedeemedSchema
>

export const SharedSpaceSessionExchangeInputSchema = Schema.Struct({
  computerId: GatewayNonEmptyStringSchema,
  spaceId: GatewayNonEmptyStringSchema,
  memberPersonId: ContextIdentityIdSchema,
  roomPublicKey: GatewayNonEmptyStringSchema,
  issuedAt: GatewayNonEmptyStringSchema,
  nonce: GatewayNonEmptyStringSchema,
  signature: GatewayNonEmptyStringSchema,
  wantSocketTicket: Schema.optional(Schema.Boolean),
})
export type SharedSpaceSessionExchangeInput = Schema.Schema.Type<
  typeof SharedSpaceSessionExchangeInputSchema
>

export const SharedSpaceSessionExchangeResponseSchema = Schema.Struct({
  sessionToken: GatewayNonEmptyStringSchema,
  expiresAt: GatewayNonEmptyStringSchema,
  socketTicket: Schema.optional(GatewayNonEmptyStringSchema),
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  spaceName: Schema.String,
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  computers: Schema.Array(SharedSpaceOwnerComputerSchema),
})
export type SharedSpaceSessionExchangeResponse = Schema.Schema.Type<
  typeof SharedSpaceSessionExchangeResponseSchema
>

export const JoinedSharedSpaceJoinInputSchema = Schema.Struct({
  inviteLink: Schema.optional(GatewayNonEmptyStringSchema),
  address: Schema.optional(GatewayNonEmptyStringSchema),
  code: Schema.optional(GatewayNonEmptyStringSchema),
})
export type JoinedSharedSpaceJoinInput = Schema.Schema.Type<
  typeof JoinedSharedSpaceJoinInputSchema
>

export const JoinedSharedSpaceSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  localSlug: GatewayNonEmptyStringSchema,
  remoteSlug: GatewayNonEmptyStringSchema,
  name: Schema.String,
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  status: SharedSpaceConnectionStatusSchema,
  addresses: Schema.Array(GatewayNonEmptyStringSchema),
  joinedAt: GatewayNonEmptyStringSchema,
  lastSyncedAt: Schema.NullOr(GatewayNonEmptyStringSchema),
})
export type JoinedSharedSpace = Schema.Schema.Type<
  typeof JoinedSharedSpaceSchema
>

export const JoinedSharedSpacesResponseSchema = Schema.Struct({
  spaces: Schema.Array(JoinedSharedSpaceSchema),
})
export type JoinedSharedSpacesResponse = Schema.Schema.Type<
  typeof JoinedSharedSpacesResponseSchema
>

export const SharedSpaceRoomSummarySchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  spaceSlug: GatewayNonEmptyStringSchema,
  spaceName: Schema.String,
  description: Schema.NullOr(Schema.String),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
  ownerPersonId: ContextIdentityIdSchema,
  ownerName: Schema.NullOr(Schema.String),
  role: SharedSpaceRoleSchema,
  activeThreadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  addresses: Schema.Array(GatewayNonEmptyStringSchema),
  lastMessageAt: Schema.NullOr(Schema.String),
  runningTaskCount: Schema.Int,
})
export type SharedSpaceRoomSummary = Schema.Schema.Type<
  typeof SharedSpaceRoomSummarySchema
>

export const SharedSpaceAccountEntrySchema = Schema.Struct({
  accountId: GatewayNonEmptyStringSchema,
  providerId: GatewayNonEmptyStringSchema,
  label: Schema.String,
  kind: Schema.String,
  isDefault: Schema.Boolean,
})
export type SharedSpaceAccountEntry = Schema.Schema.Type<
  typeof SharedSpaceAccountEntrySchema
>

export const SharedSpaceAccountsResponseSchema = Schema.Struct({
  spaceId: GatewayNonEmptyStringSchema,
  role: SharedSpaceRoleSchema,
  bridgeConnected: Schema.Boolean,
  accounts: Schema.Array(SharedSpaceAccountEntrySchema),
})
export type SharedSpaceAccountsResponse = Schema.Schema.Type<
  typeof SharedSpaceAccountsResponseSchema
>

const SHARED_SPACE_INVITE_LINK_ALSO_AT = "also"
const SHARED_SPACE_INVITE_LINK_PIN = "pin"
const CERTIFICATE_PIN = /^[a-f0-9]{64}$/u

export function formatSharedSpaceInviteLink(input: {
  readonly address: string
  readonly code: string
  readonly alsoAt?: ReadonlyArray<string>
  readonly pin?: string | null
}): string {
  const base = input.address.replace(/\/+$/u, "")
  const alsoAt = new URLSearchParams()
  if (input.pin !== undefined && input.pin !== null)
    alsoAt.append(SHARED_SPACE_INVITE_LINK_PIN, input.pin)
  for (const other of input.alsoAt ?? [])
    alsoAt.append(SHARED_SPACE_INVITE_LINK_ALSO_AT, other)
  const query = alsoAt.size > 0 ? `?${alsoAt.toString()}` : ""
  return `${base}/${query}#${SHARED_SPACE_INVITE_LINK_ROUTE}${encodeURIComponent(input.code)}`
}

function inviteLinkOrigin(raw: string): string | null {
  if (!URL.canParse(raw)) return null
  const url = new URL(raw)
  return url.protocol === "http:" || url.protocol === "https:"
    ? url.origin
    : null
}

export function parseSharedSpaceInviteLink(raw: string): {
  readonly address: string
  readonly code: string
  readonly alsoAt: ReadonlyArray<string>
  readonly pin: string | null
} | null {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null
    }
    const pinned = parsed.searchParams.get(SHARED_SPACE_INVITE_LINK_PIN)
    const pin =
      pinned !== null && CERTIFICATE_PIN.test(pinned.toLowerCase())
        ? pinned.toLowerCase()
        : null
    const alsoAt = [
      ...new Set(
        parsed.searchParams
          .getAll(SHARED_SPACE_INVITE_LINK_ALSO_AT)
          .map(inviteLinkOrigin)
          .filter(
            (origin): origin is string =>
              origin !== null && origin !== parsed.origin,
          ),
      ),
    ]
    const hashPath = parsed.hash.replace(/^#/u, "")
    const candidate = hashPath.startsWith(SHARED_SPACE_INVITE_LINK_ROUTE)
      ? hashPath
      : parsed.pathname.startsWith(SHARED_SPACE_INVITE_LINK_ROUTE)
        ? parsed.pathname
        : null
    if (candidate !== null) {
      const code = decodeURIComponent(
        candidate.slice(SHARED_SPACE_INVITE_LINK_ROUTE.length),
      ).trim()
      if (code.length > 0) {
        return { address: parsed.origin, code, alsoAt, pin }
      }
    }
    const queryCode = parsed.searchParams.get("code")?.trim()
    if (queryCode) {
      return { address: parsed.origin, code: queryCode, alsoAt, pin }
    }
    return null
  } catch {
    return null
  }
}
