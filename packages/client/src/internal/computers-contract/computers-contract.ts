import { Schema } from "effect"

import { OuterIdentityColorIdSchema } from "#internal/identity-palette"
import {
  ComputerLeadTakeOverModeSchema,
  ComputerOfflineChoiceSchema,
  ComputerOfflineInputSchema,
  ComputerOfflineViewSchema,
} from "@outer/gate/contracts/computer-lead"
import {
  ComputerReadinessStateSchema,
  PairedComputerExchangeStateSchema,
} from "@outer/gate/contracts/computer-pairing"

const NonEmptyString = Schema.String.check(Schema.isMinLength(1))

export const OuterComputersSurfaceId = "outer.computers" as const

export const OuterComputersSurfaceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  /** The computer whose settings the page shows; the first computer when absent. */
  computer: Schema.optional(NonEmptyString),
  /** A field on the page to highlight, from settings search. */
  field: Schema.optional(NonEmptyString),
})
export type OuterComputersSurfaceInput =
  typeof OuterComputersSurfaceInputSchema.Type

const ComputerKindSchema = Schema.Literals([
  "laptop",
  "desktop",
  "cloud",
  "gpu",
])
export type ComputerKind = typeof ComputerKindSchema.Type
const ComputerStatusSchema = Schema.Literals([
  "available",
  "idle",
  "offline",
  "paired",
])
export type ComputerStatus = typeof ComputerStatusSchema.Type

const ComputerOuterUpdateSchema = Schema.Struct({
  version: NonEmptyString,
  currentVersion: Schema.optional(NonEmptyString),
  status: Schema.Literals([
    "available",
    "checking",
    "running",
    "failed",
    "current",
    "unknown",
  ]),
  phase: Schema.optional(
    Schema.Literals(["requested", "downloading", "downloaded"]),
  ),
  downloadPercent: Schema.optional(Schema.Number),
  detail: Schema.String,
})
export type ComputerOuterUpdate = typeof ComputerOuterUpdateSchema.Type

const ComputerOuterApartStateSchema = Schema.Literals([
  "updating",
  "unanswered",
  "refused",
  "this_older",
  "this_updating",
])
export type ComputerOuterApartState = typeof ComputerOuterApartStateSchema.Type

const ComputerOuterApartSchema = Schema.Struct({
  state: ComputerOuterApartStateSchema,
  updateComputerId: Schema.optional(NonEmptyString),
})
export type ComputerOuterApart = typeof ComputerOuterApartSchema.Type

const ComputerRecordSchema = Schema.Struct({
  id: NonEmptyString,
  /** The chosen display name, one of `names`. */
  name: NonEmptyString,
  /** Names the computer may be shown as; the mock's name select steps through them. */
  names: Schema.Array(NonEmptyString),
  /** How the sidebar labels the computer, such as "This Mac"; the name otherwise. */
  label: Schema.optional(NonEmptyString),
  kind: ComputerKindSchema,
  status: ComputerStatusSchema,
  channelDetail: Schema.optional(Schema.String),
  /** The status detail, such as "macOS" or "2h ago". */
  detail: Schema.String,
  color: Schema.optional(OuterIdentityColorIdSchema),
  availableForTask: Schema.optional(Schema.Boolean),
  defaultForNewTask: Schema.optional(Schema.Boolean),
  removable: Schema.Boolean,
  update: Schema.optional(ComputerOuterUpdateSchema),
  heldForUpdate: Schema.optional(Schema.Boolean),
  syncFault: Schema.optional(NonEmptyString),
  syncCatchingUp: Schema.optional(NonEmptyString),
  outerName: Schema.optional(NonEmptyString),
  readiness: Schema.optional(ComputerReadinessStateSchema),
  exchange: Schema.optional(PairedComputerExchangeStateSchema),
  outerApart: Schema.optional(ComputerOuterApartSchema),
})
export type ComputerRecord = typeof ComputerRecordSchema.Type

const ComputersUnavailablePolicySchema = Schema.Literals([
  "use-another-computer",
  "wait",
  "fail",
])
export type ComputersUnavailablePolicy =
  typeof ComputersUnavailablePolicySchema.Type

const ComputersSchedulingSchema = Schema.Struct({
  preferLocalComputers: Schema.Boolean,
  whenUnavailable: ComputersUnavailablePolicySchema,
})

const DeviceAddressSchema = Schema.Struct({
  origin: NonEmptyString,
  label: NonEmptyString,
  trust: Schema.Literals(["public-certificate", "pinned-certificate", "none"]),
})
export type DeviceAddress = typeof DeviceAddressSchema.Type

const ComputersPairingSchema = Schema.Struct({
  address: Schema.NullOr(NonEmptyString),
  addresses: Schema.Array(DeviceAddressSchema),
  certificateSha256: Schema.NullOr(NonEmptyString),
})
export type ComputersPairing = typeof ComputersPairingSchema.Type

const ClientKindSchema = Schema.Literals(["phone", "sign-in"])

const ClientRecordSchema = Schema.Struct({
  id: NonEmptyString,
  kind: ClientKindSchema,
  name: NonEmptyString,
  detail: Schema.String,
  current: Schema.Boolean,
})
export type ClientRecord = typeof ClientRecordSchema.Type

const ComputersOuterNamesSchema = Schema.Struct({
  state: Schema.Literals(["on", "off"]),
  reason: Schema.optional(Schema.String),
})
export type ComputersOuterNames = typeof ComputersOuterNamesSchema.Type

const ComputersLeadSchema = Schema.Struct({
  order: Schema.Array(NonEmptyString),
  acting: Schema.NullOr(NonEmptyString),
  away: Schema.NullOr(NonEmptyString),
  on: Schema.Boolean,
})
export type ComputersLead = typeof ComputersLeadSchema.Type

export const ComputersRecordSchema = Schema.Struct({
  version: Schema.Literal(1),
  computers: Schema.Array(ComputerRecordSchema),
  clients: Schema.Array(ClientRecordSchema),
  scheduling: Schema.optional(ComputersSchedulingSchema),
  pairing: ComputersPairingSchema,
  computerPairings: Schema.optional(
    Schema.Record(NonEmptyString, ComputersPairingSchema),
  ),
  outerNames: Schema.optional(ComputersOuterNamesSchema),
  lead: Schema.optional(ComputersLeadSchema),
  offline: Schema.optional(Schema.Array(ComputerOfflineViewSchema)),
  offlineChoices: Schema.optional(Schema.Array(ComputerOfflineChoiceSchema)),
})
export type ComputersRecord = typeof ComputersRecordSchema.Type
export type ComputersRecordEncoded = typeof ComputersRecordSchema.Encoded

export const ComputerPatchSchema = Schema.Struct({
  name: Schema.optional(NonEmptyString),
  availableForTask: Schema.optional(Schema.Boolean),
  defaultForNewTask: Schema.optional(Schema.Boolean),
})
export type ComputerPatch = typeof ComputerPatchSchema.Type

export const ComputersSchedulingPatchSchema = Schema.Struct({
  preferLocalComputers: Schema.optional(Schema.Boolean),
  whenUnavailable: Schema.optional(ComputersUnavailablePolicySchema),
})
export type ComputersSchedulingPatch =
  typeof ComputersSchedulingPatchSchema.Type

export const ComputersPairingCommandSchema = Schema.Union([
  Schema.TaggedStruct("offline", { access: ComputerOfflineInputSchema }),
  Schema.TaggedStruct("remove", { computerId: NonEmptyString }),
  Schema.TaggedStruct("resync", { computerId: NonEmptyString }),
  Schema.TaggedStruct("update-outer", { computerId: NonEmptyString }),
  Schema.TaggedStruct("update-outer-all", {
    includeThisComputer: Schema.Boolean,
  }),
  Schema.TaggedStruct("check-outer-all", {}),
  Schema.TaggedStruct("remove-client", {
    kind: ClientKindSchema,
    clientId: NonEmptyString,
  }),
  Schema.TaggedStruct("outer-names", { enabled: Schema.Boolean }),
  Schema.TaggedStruct("lead-order", {
    order: Schema.Array(NonEmptyString).check(Schema.isMinLength(1)),
  }),
  Schema.TaggedStruct("lead-take-over", {
    mode: ComputerLeadTakeOverModeSchema,
  }),
])
export type ComputersPairingCommand = typeof ComputersPairingCommandSchema.Type

export const DevicePairingKindSchema = Schema.Literals(["client", "computer"])
export type DevicePairingKind = typeof DevicePairingKindSchema.Type

export const DevicePairingSchema = Schema.Struct({
  pairingId: NonEmptyString,
  kind: DevicePairingKindSchema,
  code: NonEmptyString,
  expiresAt: NonEmptyString,
  computer: Schema.optional(
    Schema.Struct({ computerId: NonEmptyString, name: NonEmptyString }),
  ),
  madeHere: Schema.optional(NonEmptyString),
})
export type DevicePairing = typeof DevicePairingSchema.Type

const DevicePairingUpdateSchema = Schema.Literals(["added", "this"]).annotate({
  description:
    "Which computer to update before an added computer and this one exchange anything: the added computer when it runs an older Outer, this computer when it does.",
})
export type DevicePairingUpdate = typeof DevicePairingUpdateSchema.Type

export const DevicePairingProgressSchema = Schema.Struct({
  pairingId: Schema.String,
  status: Schema.Literals(["waiting", "used", "expired", "replaced", "spent"]),
  added: Schema.NullOr(
    Schema.Struct({
      kind: DevicePairingKindSchema,
      id: NonEmptyString,
      name: NonEmptyString,
      update: Schema.optional(DevicePairingUpdateSchema),
    }),
  ),
})
export type DevicePairingProgress = typeof DevicePairingProgressSchema.Type
