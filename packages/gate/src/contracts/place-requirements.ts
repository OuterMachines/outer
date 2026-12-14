import { GatewayNonEmptyStringSchema } from "@outer/gate/contracts/common"
import { Schema } from "effect"

const Identifier = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)
const Identifiers = Schema.Array(Identifier).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((values) =>
    values.every((value, index) => index === 0 || values[index - 1]! < value)
      ? undefined
      : "Place capabilities must be sorted and unique.",
  ),
)

const PositiveInteger = Schema.Int.check(Schema.isGreaterThan(0))

export const PlaceGpuIdSchema = Schema.String.check(
  Schema.isPattern(/^gpu:[0-9a-f]{64}$/u),
)
export const PlaceGpusSchema = Schema.NonEmptyArray(
  Schema.Struct({
    device: PlaceGpuIdSchema,
    name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    memoryBytes: Schema.optional(PositiveInteger),
  }),
).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((values) =>
    values.every(
      (gpu, index) => index === 0 || values[index - 1]!.device < gpu.device,
    )
      ? undefined
      : "A Place lists each GPU once in device order.",
  ),
)
export const PlaceCapacityLimitsSchema = Schema.Struct({
  cpuMillis: PositiveInteger,
  memoryBytes: PositiveInteger,
  storageBytes: PositiveInteger,
})

export const PLACE_MEMORY_GRANULE_BYTES = 1_048_576

export const PlaceSizeSchema = Schema.Struct({
  memoryBytes: PositiveInteger.check(
    Schema.makeFilter((value) =>
      value % PLACE_MEMORY_GRANULE_BYTES === 0
        ? undefined
        : "Place memory must be a whole number of MiB.",
    ),
  ),
  cpuCount: PositiveInteger,
})
export type PlaceSize = Schema.Schema.Type<typeof PlaceSizeSchema>

const NonNegativeInteger = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
const PlaceSizeBoundsSchema = Schema.Struct({
  minimum: NonNegativeInteger,
  maximum: NonNegativeInteger,
})

export const PlaceSizeRangeSchema = Schema.Struct({
  memoryBytes: PlaceSizeBoundsSchema,
  cpuCount: PlaceSizeBoundsSchema,
})
export type PlaceSizeRange = Schema.Schema.Type<typeof PlaceSizeRangeSchema>

export function placeSizeWithinRange(input: {
  readonly size: PlaceSize
  readonly range: PlaceSizeRange
}) {
  return (
    input.size.memoryBytes >= input.range.memoryBytes.minimum &&
    input.size.memoryBytes <= input.range.memoryBytes.maximum &&
    input.size.cpuCount >= input.range.cpuCount.minimum &&
    input.size.cpuCount <= input.range.cpuCount.maximum
  )
}

export const PLACE_MINIMUM_VM_MEMORY_BYTES = 1_073_741_824
export const PLACE_MINIMUM_VM_CPU_COUNT = 1

export const SpaceVmSizeSchema = PlaceSizeSchema.check(
  Schema.makeFilter((size) =>
    size.memoryBytes >= PLACE_MINIMUM_VM_MEMORY_BYTES &&
    size.cpuCount >= PLACE_MINIMUM_VM_CPU_COUNT
      ? undefined
      : "A Space VM needs at least 1 GiB of memory and 1 CPU.",
  ),
)
export type SpaceVmSize = PlaceSize

export const PLACE_DISK_GRANULE_BYTES = 1_073_741_824
export const SPACE_VM_DISK_DEFAULT_BYTES = 64 * PLACE_DISK_GRANULE_BYTES
export const SPACE_VM_DISK_MAXIMUM_BYTES = 256 * PLACE_DISK_GRANULE_BYTES

export const SpaceVmDiskBytesSchema = PositiveInteger.check(
  Schema.makeFilter((value) =>
    value % PLACE_DISK_GRANULE_BYTES === 0 &&
    value >= SPACE_VM_DISK_DEFAULT_BYTES &&
    value <= SPACE_VM_DISK_MAXIMUM_BYTES
      ? undefined
      : "A Space VM's disk is a whole number of GiB from 64 GiB to 256 GiB.",
  ),
)

export const SpaceVmCountSchema = Schema.Literals([1, 2]).annotate({
  description:
    "How many VMs of a place that keeps its VMs running for a Space run for this Space at once: 1 or 2. Absent is 1.",
})
export type SpaceVmCount = Schema.Schema.Type<typeof SpaceVmCountSchema>

export const SpaceToolServersOffSchema = Schema.Array(
  GatewayNonEmptyStringSchema,
)
  .check(
    Schema.isMaxLength(256),
    Schema.makeFilter((values) =>
      values.every((value, index) => index === 0 || values[index - 1]! < value)
        ? undefined
        : "A place names each tool server it switches off once, sorted.",
    ),
  )
  .annotate({
    description:
      "The ids of the tool servers of this Space's plugins that its Tasks do not use in this place, though the place could run them. Their tools stay offered in the Space's other places, and a call naming this place is refused before anything starts.",
  })

export const SpaceVmPlaceSchema = Schema.Struct({
  available: Schema.Boolean,
  directNetwork: Schema.Boolean,
  sizes: Schema.NullOr(PlaceSizeRangeSchema),
  defaultSize: Schema.NullOr(PlaceSizeSchema),
})
export type SpaceVmPlace = Schema.Schema.Type<typeof SpaceVmPlaceSchema>

export const SpaceVmSizeUnavailableSchema = Schema.Struct({
  code: Schema.Literal("vm_size_unavailable"),
  spaceId: GatewayNonEmptyStringSchema,
  requested: PlaceSizeSchema,
  available: Schema.NullOr(PlaceSizeRangeSchema),
  providerId: GatewayNonEmptyStringSchema,
  profileId: GatewayNonEmptyStringSchema,
})
export type SpaceVmSizeUnavailable = Schema.Schema.Type<
  typeof SpaceVmSizeUnavailableSchema
>

export const SpaceVmSizeIgnoredSchema = Schema.Struct({
  code: Schema.Literal("vm_size_ignored"),
  spaceId: GatewayNonEmptyStringSchema,
  requested: PlaceSizeSchema,
  providerId: GatewayNonEmptyStringSchema,
  profileId: GatewayNonEmptyStringSchema,
})
export type SpaceVmSizeIgnored = Schema.Schema.Type<
  typeof SpaceVmSizeIgnoredSchema
>

export const PlaceCapabilitiesSchema = Schema.Struct({
  maximumAttemptCapacity: Schema.optional(PlaceCapacityLimitsSchema),
  defaultAttemptCapacity: Schema.optional(PlaceCapacityLimitsSchema),
  guestOperatingSystem: Identifier,
  guestArchitecture: Identifier,
  brokers: Identifiers,
  tools: Identifiers,
  devices: Identifiers,
})
export type PlaceCapabilities = Schema.Schema.Type<
  typeof PlaceCapabilitiesSchema
>

export const PlaceRequirementsSchema = Schema.Struct({
  computerId: Schema.optional(Identifier),
  providerId: Schema.optional(Identifier),
  profileId: Schema.optional(Identifier),
  guestOperatingSystem: Schema.optional(Identifier),
  guestArchitecture: Schema.optional(Identifier),
  workspaceIsolationOwner: Schema.optional(
    Schema.Literals(["folder_owned", "place_owned"]),
  ),
  brokers: Schema.optional(Identifiers),
  tools: Schema.optional(Identifiers),
  devices: Schema.optional(Identifiers),
})
export type PlaceRequirements = Schema.Schema.Type<
  typeof PlaceRequirementsSchema
>

export function placeRequirementMismatches(input: {
  readonly requirements: PlaceRequirements
  readonly computerId?: string
  readonly providerId: string
  readonly profileId: string
  readonly supportedWorkspaceIsolationOwners: ReadonlyArray<string>
  readonly placeCapabilities?: PlaceCapabilities
}) {
  const mismatches: Array<{
    readonly required: string
    readonly observed: string
  }> = []
  for (const field of [
    "computerId",
    "providerId",
    "profileId",
    "guestOperatingSystem",
    "guestArchitecture",
  ] as const) {
    const required = input.requirements[field]
    const observed =
      field === "computerId" || field === "providerId" || field === "profileId"
        ? input[field]
        : input.placeCapabilities?.[field]
    if (required !== undefined && required !== observed)
      mismatches.push({
        required: `${field}:${required}`,
        observed: observed ?? "unreported",
      })
  }
  const owner = input.requirements.workspaceIsolationOwner
  if (
    owner !== undefined &&
    !input.supportedWorkspaceIsolationOwners.includes(owner)
  )
    mismatches.push({
      required: `workspaceIsolationOwner:${owner}`,
      observed:
        input.supportedWorkspaceIsolationOwners.join(",") || "unreported",
    })
  for (const field of ["brokers", "tools", "devices"] as const) {
    for (const required of input.requirements[field] ?? []) {
      if (!input.placeCapabilities?.[field].includes(required))
        mismatches.push({
          required: `${field}:${required}`,
          observed: "unreported",
        })
    }
  }
  return mismatches
}
