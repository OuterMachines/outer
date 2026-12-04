import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"

const EvidenceObjectIdentifier = Schema.Trim.check(Schema.isMinLength(1))

export const EvidenceObjectRefSchema = Schema.Struct({
  store: EvidenceObjectIdentifier,
  key: EvidenceObjectIdentifier,
  mediaType: EvidenceObjectIdentifier,
  contentAddress: Schema.optional(GatewayContentAddressSchema),
})
export type EvidenceObjectRef = Schema.Codec.Encoded<
  typeof EvidenceObjectRefSchema
>
