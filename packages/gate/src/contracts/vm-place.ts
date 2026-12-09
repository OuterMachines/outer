import { Schema } from "effect"

const LabelSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)

const ByteCountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

export const GatewayMachinePlatformSchema = Schema.Literals([
  "darwin",
  "linux",
  "windows",
  "other",
])
export type GatewayMachinePlatform = Schema.Schema.Type<
  typeof GatewayMachinePlatformSchema
>

export const GatewayMachineArchitectureSchema = Schema.Literals([
  "arm64",
  "x64",
  "other",
])
export type GatewayMachineArchitecture = Schema.Schema.Type<
  typeof GatewayMachineArchitectureSchema
>

export const GatewayMachineHostFeatureSchema = Schema.Literals(["kvm"])
export type GatewayMachineHostFeature = Schema.Schema.Type<
  typeof GatewayMachineHostFeatureSchema
>

export const GatewayMachineFactsSchema = Schema.Struct({
  platform: GatewayMachinePlatformSchema,
  osName: LabelSchema,
  osVersion: Schema.NullOr(LabelSchema),
  architecture: GatewayMachineArchitectureSchema,
  chip: Schema.NullOr(LabelSchema),
  memoryBytes: ByteCountSchema,
  freeDiskBytes: Schema.NullOr(ByteCountSchema),
  hostFeatures: Schema.Array(GatewayMachineHostFeatureSchema).check(
    Schema.isMaxLength(8),
  ),
})
export type GatewayMachineFacts = Schema.Schema.Type<
  typeof GatewayMachineFactsSchema
>
