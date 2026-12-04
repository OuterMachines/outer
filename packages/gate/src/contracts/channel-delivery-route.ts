import type {
  GatewayRecord,
  GatewayUnknownValue,
} from "@outer/gate/contracts/common"
import { Schema } from "effect"

const NonEmptyTrimmedString = Schema.Trim.check(Schema.isMinLength(1))
const UnknownRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const Sha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)
export const ChannelAppChannelIdSchema = NonEmptyTrimmedString
export const ChannelMessageIdSchema = NonEmptyTrimmedString

/** Generic reply coordinates shared by every channel adapter. */
export const ChannelDeliveryRouteSchema = Schema.Struct({
  routeVersion: Schema.Literal(1),
  appChannelId: ChannelAppChannelIdSchema,
  laneJid: NonEmptyTrimmedString,
  replyToMessageId: Schema.optional(ChannelMessageIdSchema),
  parentLaneJid: Schema.optional(NonEmptyTrimmedString),
  provider: Schema.optional(UnknownRecordSchema),
})

export const ChannelDeliveryMetadataSchema = Schema.StructWithRest(
  Schema.Struct({
    route: ChannelDeliveryRouteSchema,
  }),
  [UnknownRecordSchema],
)

export type ChannelDeliveryRoute = Schema.Codec.Encoded<
  typeof ChannelDeliveryRouteSchema
>
export type ChannelDeliveryMetadata = Schema.Codec.Encoded<
  typeof ChannelDeliveryMetadataSchema
>

export const TURN_REPLY_EFFECT_ROUTE_SCHEMA_VERSION =
  "turn-reply-effect-route.v1" as const

const TurnReplyEgressCoordinatesConnectionBindingIdSchema =
  NonEmptyTrimmedString

export const TurnReplyEgressCoordinatesSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("channel"),
    route: ChannelDeliveryRouteSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("provider"),
    connectionBindingId: TurnReplyEgressCoordinatesConnectionBindingIdSchema,
    source: Schema.Struct({
      bundle: NonEmptyTrimmedString,
      event: NonEmptyTrimmedString,
      surfaceFingerprint: Sha256Schema,
    }),
    operation: NonEmptyTrimmedString,
    target: NonEmptyTrimmedString,
  }),
])
export type TurnReplyEgressCoordinates = Schema.Schema.Type<
  typeof TurnReplyEgressCoordinatesSchema
>

/**
 * Immutable reply-effect route pinned by one reply-owning delivery. Transport
 * coordinates remain source-specific while the effect and lease identity is
 * shared by every turn source.
 */
const TurnReplyEffectRouteDeliveryIdSchema = NonEmptyTrimmedString
const TurnReplyEffectRouteCapabilityIdSchema = Schema.optional(
  NonEmptyTrimmedString,
)

export const TurnReplyEffectRouteSchema = Schema.Struct({
  schemaVersion: Schema.Literal(TURN_REPLY_EFFECT_ROUTE_SCHEMA_VERSION),
  deliveryId: TurnReplyEffectRouteDeliveryIdSchema,
  replyLeaseKey: NonEmptyTrimmedString,
  provider: Schema.Struct({
    kind: NonEmptyTrimmedString,
    id: NonEmptyTrimmedString,
    capabilityId: TurnReplyEffectRouteCapabilityIdSchema,
  }),
  coordinates: TurnReplyEgressCoordinatesSchema,
})
export type TurnReplyEffectRoute = Schema.Schema.Type<
  typeof TurnReplyEffectRouteSchema
>

const decodeRoute = Schema.decodeUnknownOption(ChannelDeliveryRouteSchema, {
  onExcessProperty: "error",
})
const decodeTurnReplyEffectRoute = Schema.decodeUnknownSync(
  TurnReplyEffectRouteSchema,
  { onExcessProperty: "error" },
)
const decodeMetadata = Schema.decodeUnknownOption(
  ChannelDeliveryMetadataSchema,
  {
    onExcessProperty: "error",
  },
)

export function channelDeliveryRouteFromMetadata(
  metadata: GatewayUnknownValue,
): ChannelDeliveryRoute | null {
  const decoded = decodeMetadata(metadata)
  return decoded._tag === "Some" ? decoded.value.route : null
}

export function channelDeliveryRouteFromUnknown(
  value: GatewayUnknownValue,
): ChannelDeliveryRoute | null {
  const decoded = decodeRoute(value)
  return decoded._tag === "Some" ? decoded.value : null
}

export function channelDeliveryMetadata(
  metadata: Readonly<GatewayRecord> | undefined,
  route: ChannelDeliveryRoute,
): GatewayRecord {
  return {
    ...metadata,
    route,
  }
}

export function turnReplyEffectRouteFromUnknown(
  value: GatewayUnknownValue,
): TurnReplyEffectRoute {
  return decodeTurnReplyEffectRoute(value)
}
