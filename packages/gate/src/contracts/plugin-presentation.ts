import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "./common.js"
import { OwnerPrincipalRefSchema } from "./owner-principal.js"
import { CurrentSpaceProjectionSchema, SpaceRefSchema } from "./space.js"
import { SpaceFolderVersionRefSchema } from "./space-folders.js"
import { TaskRefSchema } from "./task-refs.js"
import { AttemptIdSchema } from "./task.js"

export const PRESENTATION_CONTRACT_SCHEMA_VERSION =
  "plugin-presentation.v1" as const
export const PRESENTATION_PLAN_SCHEMA_VERSION =
  "plugin-presentation-plan.v1" as const

const NonNegativeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const PresentationIdSchema = GatewayNonEmptyStringSchema.check(
  Schema.isMaxLength(160),
)

export const PresentationSurfaceRefSchema = Schema.Union([
  Schema.Struct({
    id: Schema.Literal("tool.result"),
    version: Schema.Literal(1),
  }),
  Schema.Struct({
    id: Schema.Literal("artifact.preview"),
    version: Schema.Literal(1),
  }),
])
export type PresentationSurfaceRef = Schema.Schema.Type<
  typeof PresentationSurfaceRefSchema
>

export const PresentationProtocolRefSchema = Schema.Union([
  Schema.Struct({
    id: Schema.Literal("outer.ui-document"),
    version: Schema.Literal(1),
  }),
  Schema.Struct({
    id: Schema.Literal("outer.presentation-cell"),
    version: Schema.Literal(1),
  }),
])
export type PresentationProtocolRef = Schema.Schema.Type<
  typeof PresentationProtocolRefSchema
>

const TaskLineageSchema = Schema.Struct({
  rootRef: TaskRefSchema,
  taskRef: TaskRefSchema,
})

const AttemptLineageSchema = Schema.Struct({
  ...TaskLineageSchema.fields,
  attemptId: AttemptIdSchema,
})

const RootPresentationScopeSchema = Schema.Struct({
  kind: Schema.Literal("root"),
  rootRef: TaskRefSchema,
})

const TaskPresentationScopeSchema = Schema.Struct({
  kind: Schema.Literal("task"),
  ...TaskLineageSchema.fields,
})

const AttemptPresentationScopeSchema = Schema.Struct({
  kind: Schema.Literal("attempt"),
  lineage: AttemptLineageSchema,
})

export const PresentationScopeSchema = Schema.Union([
  RootPresentationScopeSchema,
  TaskPresentationScopeSchema,
  AttemptPresentationScopeSchema,
  Schema.Struct({
    kind: Schema.Literal("folder_version"),
    space: SpaceRefSchema,
    resource: SpaceFolderVersionRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("artifact"),
    ...TaskLineageSchema.fields,
    artifactFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("space"),
    projection: CurrentSpaceProjectionSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("product_user"),
    productId: PresentationIdSchema,
    viewer: OwnerPrincipalRefSchema,
    activationFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("authoring_preview"),
    lineage: AttemptLineageSchema,
    candidateFingerprint: GatewayContentAddressSchema,
    activationFingerprint: GatewayContentAddressSchema,
  }),
])
export type PresentationScope = Schema.Schema.Type<
  typeof PresentationScopeSchema
>

export const PresentationSubjectRefSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sibling_callable"),
    artifactFingerprint: GatewayContentAddressSchema,
    capabilityId: PresentationIdSchema,
    capabilityProtocol: PresentationIdSchema,
    capabilityFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("task_artifact"),
    ...TaskLineageSchema.fields,
    artifactFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("folder_version"),
    space: SpaceRefSchema,
    resource: SpaceFolderVersionRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("authoring_candidate"),
    lineage: AttemptLineageSchema,
    candidateFingerprint: GatewayContentAddressSchema,
  }),
])
export type PresentationSubjectRef = Schema.Schema.Type<
  typeof PresentationSubjectRefSchema
>

const PresentationClientProfileSchema = Schema.Literals([
  "chromium",
  "webkit",
  "electron_chromium",
])

const boundedUniqueRefs = <A, I, R>(schema: Schema.Codec<A, I, R>) =>
  Schema.Array(schema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(16),
    Schema.makeFilter((values) =>
      new Set(values.map((value) => JSON.stringify(value))).size ===
      values.length
        ? undefined
        : "Presentation capability references must be unique.",
    ),
  )

export const PresentationClientCapabilitiesSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_CONTRACT_SCHEMA_VERSION),
  clientId: PresentationIdSchema,
  pageId: PresentationIdSchema,
  profile: PresentationClientProfileSchema,
  supportedSurfaces: boundedUniqueRefs(PresentationSurfaceRefSchema),
  supportedProtocols: boundedUniqueRefs(PresentationProtocolRefSchema),
  isolatedFrameSupported: Schema.Boolean,
  maxDocumentBytes: PositiveIntegerSchema,
  maxFrameWidth: PositiveIntegerSchema,
  maxFrameHeight: PositiveIntegerSchema,
})
export type PresentationClientCapabilities = Schema.Schema.Type<
  typeof PresentationClientCapabilitiesSchema
>

export const PresentationOrderingHintsSchema = Schema.Struct({
  group: Schema.optional(PresentationIdSchema),
  order: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(-1000),
    Schema.isLessThanOrEqualTo(1000),
  ),
})

export const PresentationLayoutCeilingsSchema = Schema.Struct({
  maxWidth: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(1920)),
  maxHeight: PositiveIntegerSchema.check(Schema.isLessThanOrEqualTo(1200)),
  resize: Schema.Literals(["none", "height", "bounded"]),
})

export const PresentationProjectionFrontierSchema = Schema.Struct({
  revision: NonNegativeIntegerSchema,
  basisFingerprint: GatewayContentAddressSchema,
})

export const PresentationRefusalCodeSchema = Schema.Literals([
  "unknown_surface",
  "unsupported_surface_version",
  "unsupported_protocol",
  "unsupported_profile",
  "unsupported_scope",
  "subject_provenance_mismatch",
  "no_eligible_contribution",
  "visibility_denied",
  "invalid_plan",
])

export const PresentationRefusalSchema = Schema.Struct({
  kind: Schema.Literal("presentation_refusal"),
  code: PresentationRefusalCodeSchema,
  surface: Schema.NullOr(PresentationSurfaceRefSchema),
  consumer: Schema.Literals([
    "tool_result",
    "artifact_preview",
    "presentation_controller",
  ]),
  message: GatewayNonEmptyStringSchema,
})
export type PresentationRefusal = Schema.Schema.Type<
  typeof PresentationRefusalSchema
>

export const PresentationVisibleHostStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("loading") }),
  Schema.Struct({ kind: Schema.Literal("ready") }),
  Schema.Struct({
    kind: Schema.Literal("unsupported"),
    refusal: PresentationRefusalSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("refused"),
    refusal: PresentationRefusalSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("revoked"),
    reason: GatewayNonEmptyStringSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("failed"),
    diagnosticId: PresentationIdSchema,
  }),
])

const PlanEntryBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_PLAN_SCHEMA_VERSION),
  instanceId: PresentationIdSchema,
  artifactFingerprint: GatewayContentAddressSchema,
  contributionId: PresentationIdSchema,
  surface: PresentationSurfaceRefSchema,
  scope: PresentationScopeSchema,
  subject: PresentationSubjectRefSchema,
  protocol: PresentationProtocolRefSchema,
  viewer: OwnerPrincipalRefSchema,
  clientId: PresentationIdSchema,
  pageId: PresentationIdSchema,
  projectionFrontier: PresentationProjectionFrontierSchema,
  principalFingerprint: GatewayContentAddressSchema,
  leaseId: PresentationIdSchema,
  ordering: PresentationOrderingHintsSchema,
  layout: PresentationLayoutCeilingsSchema,
  hostState: PresentationVisibleHostStateSchema,
})

function planEntryIssue(entry: Schema.Schema.Type<typeof PlanEntryBaseSchema>) {
  if (
    entry.subject.kind === "sibling_callable" &&
    entry.subject.artifactFingerprint !== entry.artifactFingerprint
  ) {
    return "Sibling callable provenance must match the presenting artifact."
  }
  if (entry.surface.id === "tool.result") {
    return entry.scope.kind !== "attempt" ||
      entry.subject.kind !== "sibling_callable" ||
      entry.protocol.id !== "outer.ui-document"
      ? "tool.result requires exact Attempt scope, sibling callable provenance, and outer.ui-document@1."
      : undefined
  }
  return !["artifact", "authoring_preview"].includes(entry.scope.kind) ||
    !["task_artifact", "authoring_candidate"].includes(entry.subject.kind) ||
    entry.protocol.id !== "outer.presentation-cell"
    ? "artifact.preview requires artifact/preview scope, artifact/candidate provenance, and outer.presentation-cell@1."
    : undefined
}

export const PresentationPlanEntrySchema = PlanEntryBaseSchema.check(
  Schema.makeFilter(planEntryIssue),
)
export type PresentationPlanEntry = Schema.Schema.Type<
  typeof PresentationPlanEntrySchema
>

export const PresentationPlanSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_PLAN_SCHEMA_VERSION),
  planId: PresentationIdSchema,
  client: PresentationClientCapabilitiesSchema,
  entries: Schema.Array(PresentationPlanEntrySchema).check(
    Schema.isMaxLength(128),
    Schema.makeFilter((entries) => {
      const ids = entries.map(({ instanceId }) => instanceId)
      if (new Set(ids).size !== ids.length) {
        return "Presentation plan instance IDs must be unique."
      }
      const slots = new Map<string, PresentationSurfaceRef>()
      for (const { surface, scope, subject } of entries) {
        const slot = JSON.stringify({ surface, scope, subject })
        const predecessor = slots.get(slot)
        if (predecessor) {
          const contract = PRESENTATION_SURFACE_CATALOG.find(
            (candidate) =>
              candidate.surface.id === predecessor.id &&
              candidate.surface.version === predecessor.version,
          )
          if (contract?.multiplicity !== "many") {
            return "Only presentation surfaces with catalog multiplicity many admit repeated exact subject slots."
          }
        } else {
          slots.set(slot, surface)
        }
      }
      return undefined
    }),
  ),
}).check(
  Schema.makeFilter((plan) =>
    plan.entries.every(
      ({ clientId, pageId }) =>
        clientId === plan.client.clientId && pageId === plan.client.pageId,
    )
      ? undefined
      : "Every plan entry must bind the plan client and page exactly.",
  ),
)
export type PresentationPlan = Schema.Schema.Type<typeof PresentationPlanSchema>

export const PresentationSurfaceContractSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_CONTRACT_SCHEMA_VERSION),
  surface: PresentationSurfaceRefSchema,
  scopes: boundedUniqueRefs(
    Schema.Literals([
      "root",
      "task",
      "attempt",
      "folder_version",
      "artifact",
      "space",
      "product_user",
      "authoring_preview",
    ]),
  ),
  protocols: boundedUniqueRefs(PresentationProtocolRefSchema),
  multiplicity: Schema.Literals(["zero_or_one", "many"]),
  ordering: Schema.Literal("host_order_then_artifact_contribution_instance"),
  layout: PresentationLayoutCeilingsSchema,
  interaction: Schema.Boolean,
  hostStates: boundedUniqueRefs(
    Schema.Literals(["empty", "loading", "unsupported", "revoked", "failed"]),
  ),
  diagnosticConsumer: Schema.Literals(["tool_result", "artifact_preview"]),
})
export type PresentationSurfaceContract = Schema.Schema.Type<
  typeof PresentationSurfaceContractSchema
>

export const PRESENTATION_SURFACE_CATALOG = Schema.decodeUnknownSync(
  Schema.Array(PresentationSurfaceContractSchema),
  { onExcessProperty: "error" },
)([
  {
    schemaVersion: PRESENTATION_CONTRACT_SCHEMA_VERSION,
    surface: { id: "tool.result", version: 1 },
    scopes: ["attempt"],
    protocols: [{ id: "outer.ui-document", version: 1 }],
    multiplicity: "zero_or_one",
    ordering: "host_order_then_artifact_contribution_instance",
    layout: { maxWidth: 1920, maxHeight: 1200, resize: "height" },
    interaction: true,
    hostStates: ["empty", "loading", "unsupported", "revoked", "failed"],
    diagnosticConsumer: "tool_result",
  },
  {
    schemaVersion: PRESENTATION_CONTRACT_SCHEMA_VERSION,
    surface: { id: "artifact.preview", version: 1 },
    scopes: ["artifact", "authoring_preview"],
    protocols: [{ id: "outer.presentation-cell", version: 1 }],
    multiplicity: "zero_or_one",
    ordering: "host_order_then_artifact_contribution_instance",
    layout: { maxWidth: 1920, maxHeight: 1200, resize: "bounded" },
    interaction: true,
    hostStates: ["empty", "loading", "unsupported", "revoked", "failed"],
    diagnosticConsumer: "artifact_preview",
  },
])

export function orderPresentationPlanEntries(
  entries: ReadonlyArray<PresentationPlanEntry>,
) {
  return [...entries].sort((left, right) => {
    const surface = left.surface.id.localeCompare(right.surface.id)
    if (surface !== 0) return surface
    const group = (left.ordering.group ?? "").localeCompare(
      right.ordering.group ?? "",
    )
    if (group !== 0) return group
    const order = left.ordering.order - right.ordering.order
    if (order !== 0) return order
    return [
      [left.artifactFingerprint, right.artifactFingerprint],
      [left.contributionId, right.contributionId],
      [left.instanceId, right.instanceId],
    ].reduce(
      (comparison, [leftValue, rightValue]) =>
        comparison || leftValue!.localeCompare(rightValue!),
      0,
    )
  })
}

function refusal(
  code: PresentationRefusal["code"],
  surface: PresentationSurfaceRef | null,
  message: string,
): PresentationRefusal {
  return {
    kind: "presentation_refusal",
    code,
    surface,
    consumer:
      surface?.id === "tool.result"
        ? "tool_result"
        : surface?.id === "artifact.preview"
          ? "artifact_preview"
          : "presentation_controller",
    message,
  }
}

// SAFETY: the adjacent Gate schema, discriminant, or constructor establishes the ABI invariant before this adaptation.
export function admitPresentationClientSelection(input: {
  readonly client: PresentationClientCapabilities
  readonly surface: PresentationSurfaceRef
  readonly protocol: PresentationProtocolRef
  readonly scope: PresentationScope
}) {
  if (
    !input.client.supportedSurfaces.some(
      ({ id, version }) =>
        id === input.surface.id && version === input.surface.version,
    )
  ) {
    return refusal(
      "unsupported_surface_version",
      input.surface,
      "Client does not support the exact semantic surface version.",
    )
  }
  if (
    !input.client.supportedProtocols.some(
      ({ id, version }) =>
        id === input.protocol.id && version === input.protocol.version,
    )
  ) {
    return refusal(
      "unsupported_protocol",
      input.surface,
      "Client does not support the exact presentation protocol version.",
    )
  }
  const contract = PRESENTATION_SURFACE_CATALOG.find(
    ({ surface }) => surface.id === input.surface.id,
  )!
  if (!(contract.scopes as ReadonlyArray<string>).includes(input.scope.kind)) {
    return refusal(
      "unsupported_scope",
      input.surface,
      "Semantic surface does not admit this presentation scope.",
    )
  }
  if (
    !contract.protocols.some(
      ({ id, version }) =>
        id === input.protocol.id && version === input.protocol.version,
    )
  ) {
    return refusal(
      "unsupported_protocol",
      input.surface,
      "Semantic surface does not admit this presentation protocol.",
    )
  }
  if (
    input.protocol.id === "outer.presentation-cell" &&
    !input.client.isolatedFrameSupported
  ) {
    return refusal(
      "unsupported_profile",
      input.surface,
      "Client cannot materialize the required isolated frame profile.",
    )
  }
  return { kind: "admitted" as const }
}

const strictOptions = { onExcessProperty: "error" } as const

export const decodePresentationSurfaceRef = Schema.decodeUnknownSync(
  PresentationSurfaceRefSchema,
  strictOptions,
)
export const decodePresentationScope = Schema.decodeUnknownSync(
  PresentationScopeSchema,
  strictOptions,
)
export const decodePresentationSubjectRef = Schema.decodeUnknownSync(
  PresentationSubjectRefSchema,
  strictOptions,
)
export const decodePresentationClientCapabilities = Schema.decodeUnknownSync(
  PresentationClientCapabilitiesSchema,
  strictOptions,
)
export const decodePresentationSurfaceContract = Schema.decodeUnknownSync(
  PresentationSurfaceContractSchema,
  strictOptions,
)
export const decodePresentationPlanEntry = Schema.decodeUnknownSync(
  PresentationPlanEntrySchema,
  strictOptions,
)
export const decodePresentationPlan = Schema.decodeUnknownSync(
  PresentationPlanSchema,
  strictOptions,
)
