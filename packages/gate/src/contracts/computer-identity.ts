import { Schema } from "effect"

const ComputerNonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))

export const ComputerIdSchema = Schema.String.check(
  Schema.isPattern(/^computer_[a-z0-9][a-z0-9_-]{5,95}$/),
)
export type ComputerId = Schema.Schema.Type<typeof ComputerIdSchema>

export const ComputerPlatformSchema = Schema.Literals([
  "macos",
  "linux",
  "windows",
  "hosted-linux",
  "local-dev",
])
export type ComputerPlatform = Schema.Schema.Type<typeof ComputerPlatformSchema>

export const ComputerSystemSchema = Schema.Struct({
  os: Schema.optional(Schema.Literals(["linux", "macos", "windows"])),
  arch: Schema.optional(Schema.Literals(["arm64", "x64"])),
  osVersion: Schema.optional(ComputerNonEmptyStringSchema),
}).annotate({
  description:
    "Runtime-reported operating system, process architecture and optional OS version. Unreported or unsupported values are omitted.",
})
export type ComputerSystem = Schema.Schema.Type<typeof ComputerSystemSchema>

export const ComputerCapabilitySchema = Schema.Literals([
  "gateway",
  "native-messaging",
  "channel-host",
  "sandbox-docker",
  "public-ingress",
])
export type ComputerCapability = Schema.Schema.Type<
  typeof ComputerCapabilitySchema
>

export const ComputerIdentitySchema = Schema.Struct({
  computerId: ComputerIdSchema,
  displayName: ComputerNonEmptyStringSchema,
  platform: ComputerPlatformSchema,
  capabilities: Schema.Array(ComputerCapabilitySchema),
  createdAt: Schema.String,
  updatedAt: Schema.String,
})
export type ComputerIdentity = Schema.Schema.Type<typeof ComputerIdentitySchema>

export const ComputerIdentityRefSchema = Schema.Struct({
  computerId: ComputerIdSchema,
})
export type ComputerIdentityRef = Schema.Schema.Type<
  typeof ComputerIdentityRefSchema
>
