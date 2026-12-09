import { Schema } from "effect"

export const JOIN_TOKEN_DEFAULT_DAYS = 7
export const JOIN_TOKEN_MAXIMUM_DAYS = 90
export const JOIN_DEFAULT_PORT = 6837

export const JoinTokenCreateInputSchema = Schema.Struct({
  expiresInDays: Schema.optional(
    Schema.Number.check(
      Schema.isGreaterThan(0),
      Schema.isLessThanOrEqualTo(JOIN_TOKEN_MAXIMUM_DAYS),
    ),
  ),
  uses: Schema.optional(
    Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1)),
  ),
  address: Schema.optional(Schema.NonEmptyString),
  port: Schema.optional(
    Schema.Number.check(
      Schema.isInt(),
      Schema.isGreaterThanOrEqualTo(1),
      Schema.isLessThanOrEqualTo(65_535),
    ),
  ),
}).annotate({
  description:
    "A token a machine joins this Space with. It lasts expiresInDays (7 by default, at most 90), serves any number of joins unless uses limits them, and names the address of this computer a joining machine dials: one of the addresses the token list offers; when left out, the address a network option holds for Outer on the tailnet, such as Outer's own Tailscale device's, else the computer's tailnet address. The port is the one this computer keeps for that address, 6837 unless that was taken when the first token named it; port chooses it explicitly, which Outer accepts only while no live token or joined machine uses the address's port.",
})
export type JoinTokenCreateInput = typeof JoinTokenCreateInputSchema.Type

export const JoinTokenViewSchema = Schema.Struct({
  tokenId: Schema.String,
  spaceId: Schema.String,
  address: Schema.String,
  usesAllowed: Schema.NullOr(Schema.Number),
  usesSpent: Schema.Number,
  madeAt: Schema.String,
  expiresAt: Schema.String,
  revokedAt: Schema.NullOr(Schema.String),
  state: Schema.Literals(["live", "expired", "used_up", "revoked"]),
  placesJoined: Schema.Number,
  placesRunning: Schema.Number,
})
export type JoinTokenView = typeof JoinTokenViewSchema.Type

export const JoinAddressChoiceSchema = Schema.Struct({
  address: Schema.String,
  label: Schema.String,
  network: Schema.Literals([
    "tailnet",
    "local_network",
    "this_computer",
    "other",
  ]),
  heldByOuter: Schema.Boolean,
}).annotate({
  description:
    "An address a new token can name. heldByOuter says a network option holds it for Outer itself, such as the address of Outer's own Tailscale device, which lives as long as Outer runs; the operating system does not have it.",
})
export type JoinAddressChoice = typeof JoinAddressChoiceSchema.Type

export const JoinTokenCreatedSchema = Schema.Struct({
  token: JoinTokenViewSchema,
  secret: Schema.String,
  installCommand: Schema.String,
  joinCommand: Schema.String,
}).annotate({
  description:
    "The token just made. secret is shown here once and never again: the machine takes it from the OUTER_PLACE_TOKEN environment variable (a CI secret of that name, say), never from an argument. installCommand installs, in the machine's setup step, Outer's place package for this Gateway's version: outer-exec-server and the runtime this Gateway runs there, so nothing is sent when it joins. joinCommand is the command that then joins the machine; it holds no secret. The machine's commands see the environment the join command runs with, secrets included; --env-only <names> or --no-env narrows it.",
})
export type JoinTokenCreated = typeof JoinTokenCreatedSchema.Type

export const JoinListenerViewSchema = Schema.Struct({
  address: Schema.String,
  defaultPort: Schema.Boolean,
  listening: Schema.Boolean,
  problem: Schema.NullOr(Schema.String),
}).annotate({
  description:
    "A host:port of this computer where joining machines dial, kept once chosen. defaultPort says whether it is 6837. listening says whether Outer listens there now, which it does only while a live token or a joined machine needs it; problem says why it does not when it should, such as the port being taken.",
})
export type JoinListenerView = typeof JoinListenerViewSchema.Type

export const JoinTokenListSchema = Schema.Struct({
  tokens: Schema.Array(JoinTokenViewSchema),
  addresses: Schema.Array(JoinAddressChoiceSchema),
  listeners: Schema.Array(JoinListenerViewSchema),
  installCommand: Schema.String,
}).annotate({
  description:
    "The Space's join tokens, the addresses a new token can name, the listeners, and installCommand, the line that installs this Gateway's version of Outer's place package on a machine before it joins.",
})
export type JoinTokenList = typeof JoinTokenListSchema.Type

export const JoinedPlaceViewSchema = Schema.Struct({
  placeId: Schema.String,
  name: Schema.String,
  tokenId: Schema.String,
  labels: Schema.Record(Schema.String, Schema.String),
  platform: Schema.Literals(["linux", "macos"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  ephemeral: Schema.Boolean,
  state: Schema.Literals(["running", "away", "gone"]),
  joinedAt: Schema.String,
  seenAt: Schema.String,
  goneAt: Schema.NullOr(Schema.String),
  goneReason: Schema.NullOr(Schema.String),
}).annotate({
  description:
    "A machine that joined the Space with a token. running: its connection to Outer is open. away: the connection closed and it may still come back within 15 minutes; nothing runs there meanwhile. gone: it was released, its token was revoked, or it did not come back.",
})
export type JoinedPlaceView = typeof JoinedPlaceViewSchema.Type

export const JoinedPlaceListSchema = Schema.Struct({
  places: Schema.Array(JoinedPlaceViewSchema),
})
export type JoinedPlaceList = typeof JoinedPlaceListSchema.Type

export const JoinedPlaceReleaseInputSchema = Schema.Struct({
  reason: Schema.optional(Schema.NonEmptyString),
})
export type JoinedPlaceReleaseInput = typeof JoinedPlaceReleaseInputSchema.Type
