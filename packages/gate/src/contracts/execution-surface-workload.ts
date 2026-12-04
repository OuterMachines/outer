import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { Schema } from "effect"

const BoundedIdentifierSchema = GatewayNonEmptyStringSchema.check(
  Schema.isMaxLength(4_096),
)

export const ExecutionSurfaceManagedWorkloadSchema = Schema.Struct({
  workloadId: BoundedIdentifierSchema,
  providerId: BoundedIdentifierSchema,
  providerFingerprint: GatewayContentAddressSchema,
  profileId: BoundedIdentifierSchema,
  profileFingerprint: GatewayContentAddressSchema,
  imageFingerprint: GatewayContentAddressSchema,
  baseFingerprint: GatewayContentAddressSchema,
  managementIdentity: GatewayContentAddressSchema,
}).annotate({ identifier: "ExecutionSurfaceManagedWorkload" })
export type ExecutionSurfaceManagedWorkload = Schema.Schema.Type<
  typeof ExecutionSurfaceManagedWorkloadSchema
>
