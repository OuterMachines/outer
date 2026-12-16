import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import { Schema } from "effect"

// Versioned data contracts. Transports and live authority checks belong to their owners.
export {
  SpaceResourceFailureSchema,
  type SpaceResourceFailure,
} from "#space-resources/common.js"
export {
  LibraryResourceRefSchema,
  type LibraryResourceRef,
  LibraryFolderRefSchema,
  type LibraryFolderRef,
  LibraryResourceDescriptorSchema,
  type LibraryResourceDescriptor,
  LibraryResourceObservationSchema,
  SpaceResourceBindingSchema,
  BoundFolderSchema,
  BoundFoldersSchema,
  type BoundFolder,
  SpaceResourceProposalSchema,
  type SpaceResourceProposal,
  SpaceResourceViewSchema,
  type SpaceResourceView,
  SpaceResourcePlanSchema,
  type SpaceResourcePlan,
  type SpaceResourceBinding,
  LibraryResourceGrantSchema,
  type LibraryResourceGrant,
  ResourceBindingStampSchema,
  type ResourceBindingStamp,
} from "#space-resources/library.js"
export * from "#space-resources/files.js"
export * from "#space-resources/program-files.js"
export * from "#space-resources/jobs.js"
export * from "#space-resources/tool-workload.js"
export * from "#space-resources/tool-execution.js"
export * from "#space-resources/programs.js"
export * from "#space-resources/templates.js"

/** All persisted and transport-facing v1 inputs must use exact decoding, including nested fields. */
export function decodeSpaceResourceSync<
  S extends Schema.Decoder<GatewayUnknownValue>,
>(schema: S) {
  const decode = Schema.decodeUnknownSync(schema, { onExcessProperty: "error" })
  return (input: GatewayUnknownValue): S["Type"] => decode(input)
}
