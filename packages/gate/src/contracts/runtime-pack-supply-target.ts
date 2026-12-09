import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { ExecutionSurfaceManagedWorkloadSchema } from "@outer/gate/contracts/execution-surface-workload"
import { Schema } from "effect"

export const RuntimePackFullComputerSupplyTargetSchema = Schema.Struct({
  kind: Schema.Literal("full_computer"),
  computer: ComputerIdentityRefSchema,
})
export const RuntimePackManagedWorkloadSupplyTargetSchema = Schema.Struct({
  kind: Schema.Literal("managed_workload"),
  computer: ComputerIdentityRefSchema,
  reservationId: GatewayNonEmptyStringSchema,
  reservationReceiptContentAddress: GatewayContentAddressSchema,
  lifecycleOperationId: GatewayNonEmptyStringSchema,
  lifecycleRequestContentAddress: GatewayContentAddressSchema,
  lifecycleResultContentAddress: GatewayContentAddressSchema,
  workload: ExecutionSurfaceManagedWorkloadSchema,
})
export const RuntimePackGuestTargetSchema = Schema.Struct({
  platform: Schema.Literals(["linux", "darwin"]),
  architecture: Schema.Literals(["arm64", "x64"]),
  compatibilityTier: Schema.Literals(["musl", "native"]),
})
export type RuntimePackGuestTarget = Schema.Schema.Type<
  typeof RuntimePackGuestTargetSchema
>
export const RUNTIME_PACK_GUEST_VM_SETUP_DELIVERY = "vm_setup_install.v1"
export const RuntimePackGuestDeliverySchema = Schema.Literal(
  RUNTIME_PACK_GUEST_VM_SETUP_DELIVERY,
)
export type RuntimePackGuestDelivery = Schema.Schema.Type<
  typeof RuntimePackGuestDeliverySchema
>

export const RuntimePackPlaceGuestSupplyTargetSchema = Schema.Struct({
  kind: Schema.Literal("place_guest"),
  computer: ComputerIdentityRefSchema,
  providerId: GatewayNonEmptyStringSchema,
  providerFingerprint: GatewayContentAddressSchema,
  profileId: GatewayNonEmptyStringSchema,
  profileFingerprint: GatewayContentAddressSchema,
  guestTarget: RuntimePackGuestTargetSchema,
  delivery: RuntimePackGuestDeliverySchema,
})
export type RuntimePackPlaceGuestSupplyTarget = Schema.Schema.Type<
  typeof RuntimePackPlaceGuestSupplyTargetSchema
>
export const RuntimePackSupplyTargetSchema = Schema.Union([
  RuntimePackFullComputerSupplyTargetSchema,
  RuntimePackManagedWorkloadSupplyTargetSchema,
  RuntimePackPlaceGuestSupplyTargetSchema,
])
export type RuntimePackSupplyTarget = Schema.Schema.Type<
  typeof RuntimePackSupplyTargetSchema
>
