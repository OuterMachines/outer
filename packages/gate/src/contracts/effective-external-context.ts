import { ChannelOriginAnchorSchema } from "@outer/gate/contracts/channel-routing"
import { IntentRoutingSelectionSchema } from "@outer/gate/contracts/intent-routing"
import { Schema } from "effect"
import {
  GatewayContentAddressSchema,
  GatewayNonEmptyStringSchema,
} from "@outer/gate/contracts/common"

export const EFFECTIVE_EXTERNAL_CONTEXT_MANIFEST_SCHEMA_VERSION =
  "effective-external-context-manifest.v2" as const
export const EXTERNAL_CONTEXT_MAX_OPERATIONS = 64
export const EXTERNAL_CONTEXT_MAX_CLASSES = 64
export const EXTERNAL_CONTEXT_MAX_PERMISSIONS = 32
export const EXTERNAL_CONTEXT_MAX_ENTRIES = 32
export const EXTERNAL_CONTEXT_MAX_PAGE_SIZE = 1_000
export const EXTERNAL_CONTEXT_MAX_FILTER_TERMS = 32

export const ExternalContextIdentifierSchema =
  GatewayNonEmptyStringSchema.check(Schema.isMaxLength(256))
export const ExternalContextUtf8IdentifierSchema =
  ExternalContextIdentifierSchema.check(
    Schema.makeFilter((value) =>
      new TextEncoder().encode(value).byteLength <= 256
        ? undefined
        : "External-context identifiers cannot exceed 256 UTF-8 bytes.",
    ),
  )
export const ExternalContextActorRefSchema = Schema.Struct({
  namespace: ExternalContextUtf8IdentifierSchema,
  opaqueActorId: ExternalContextUtf8IdentifierSchema,
})
export const ExternalContextDescriptionSchema =
  GatewayNonEmptyStringSchema.check(Schema.isMaxLength(4_096))
export const ExternalContextCallableAddressSchema =
  GatewayNonEmptyStringSchema.check(
    Schema.isMaxLength(1_024),
    Schema.isPattern(/^outer:\/\/[^/]+\/[^/]+\/callables\/[^/]+$/u),
  )
export const ExternalContextRevisionSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const ExternalContextSafeCountSchema = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
export const ExternalContextIsoTimestampSchema = Schema.String.check(
  Schema.makeFilter((value) => {
    const epochMs = Date.parse(value)
    return Number.isFinite(epochMs) && new Date(epochMs).toISOString() === value
      ? undefined
      : "External-context timestamps must be canonical UTC ISO instants."
  }),
)

export function externalContextCanonicalUniqueIssue(
  values: ReadonlyArray<string>,
  label: string,
): string | undefined {
  const sorted = [...values].sort()
  if (new Set(values).size !== values.length) {
    return `${label} must be unique.`
  }
  return sorted.some((value, index) => value !== values[index])
    ? `${label} must use canonical code-unit order.`
    : undefined
}

export function boundedExternalContextIdentifiers(max: number, label: string) {
  return Schema.Array(ExternalContextIdentifierSchema)
    .check(Schema.isMaxLength(max))
    .check(
      Schema.makeFilter((values) =>
        externalContextCanonicalUniqueIssue(values, label),
      ),
    )
}

export const ExternalContextOpaqueRefSchema = Schema.Struct({
  namespace: ExternalContextIdentifierSchema,
  value: ExternalContextIdentifierSchema,
})
export type ExternalContextOpaqueRef = Schema.Schema.Type<
  typeof ExternalContextOpaqueRefSchema
>

export const ExternalContextOperationLimitsSchema = Schema.Struct({
  maxPageSize: ExternalContextSafeCountSchema.check(
    Schema.isLessThanOrEqualTo(EXTERNAL_CONTEXT_MAX_PAGE_SIZE),
  ),
  maxFilterTerms: ExternalContextSafeCountSchema.check(
    Schema.isLessThanOrEqualTo(EXTERNAL_CONTEXT_MAX_FILTER_TERMS),
  ),
})

export const ExternalInteractionBindingRevocationSchema = Schema.Struct({
  revision: ExternalContextRevisionSchema,
  state: Schema.Literals(["active", "revoked"]),
  revocationRef: Schema.NullOr(ExternalContextIdentifierSchema),
  decidedAt: ExternalContextIsoTimestampSchema,
}).check(
  Schema.makeFilter((revocation) =>
    (revocation.state === "active" && revocation.revocationRef === null) ||
    (revocation.state === "revoked" && revocation.revocationRef !== null)
      ? undefined
      : "External interaction revocation state and reference disagree.",
  ),
)

export const EffectiveExternalContextInstalledSourceSchema = Schema.Struct({
  kind: Schema.Literal("installed_plugin_ingress"),
  installationId: ExternalContextIdentifierSchema,
  pluginId: ExternalContextIdentifierSchema,
  artifactFingerprint: GatewayContentAddressSchema,
  runtimeGeneration: ExternalContextRevisionSchema,
  providerId: ExternalContextIdentifierSchema,
  ingressId: ExternalContextIdentifierSchema,
})

export const EffectiveExternalContextScopeSchema = Schema.Struct({
  personId: ExternalContextIdentifierSchema,
  spaceId: ExternalContextIdentifierSchema,
  rootId: ExternalContextIdentifierSchema,
  taskId: ExternalContextIdentifierSchema,
})
export type EffectiveExternalContextScope = Schema.Schema.Type<
  typeof EffectiveExternalContextScopeSchema
>

export const EffectiveExternalContextOperationPinSchema = Schema.Struct({
  operationId: ExternalContextIdentifierSchema,
  kind: Schema.Literals(["read_context", "reply_effect"]),
  callableAddress: ExternalContextCallableAddressSchema,
  requiredPermissions: boundedExternalContextIdentifiers(
    EXTERNAL_CONTEXT_MAX_PERMISSIONS,
    "Effective external-context operation permissions",
  ),
  limits: ExternalContextOperationLimitsSchema,
})
export type EffectiveExternalContextOperationPin = Schema.Schema.Type<
  typeof EffectiveExternalContextOperationPinSchema
>

export type EffectiveExternalContextSourceExplanation = {
  readonly declaration: {
    readonly bundle: { readonly bundleId: string; readonly version: string }
    readonly displayName: string
    readonly description: string
  }
  readonly actorConstraint: Schema.Schema.Type<
    typeof ExternalContextActorRefSchema
  > | null
  readonly originAnchor: Schema.Schema.Type<typeof ChannelOriginAnchorSchema>
  readonly routing: Schema.Schema.Type<typeof IntentRoutingSelectionSchema>
}

export type EffectiveExternalContextSourceExplanationEncoded = Omit<
  EffectiveExternalContextSourceExplanation,
  "actorConstraint" | "originAnchor" | "routing"
> & {
  readonly actorConstraint:
    | (typeof ExternalContextActorRefSchema)["Encoded"]
    | null
  readonly originAnchor: (typeof ChannelOriginAnchorSchema)["Encoded"]
  readonly routing: (typeof IntentRoutingSelectionSchema)["Encoded"]
}

export const EffectiveExternalContextSourceExplanationSchema: Schema.Codec<
  EffectiveExternalContextSourceExplanation,
  EffectiveExternalContextSourceExplanationEncoded
> = Schema.suspend(() =>
  Schema.Struct({
    declaration: Schema.Struct({
      bundle: Schema.Struct({
        bundleId: ExternalContextIdentifierSchema,
        version: ExternalContextIdentifierSchema,
      }),
      displayName: ExternalContextIdentifierSchema,
      description: ExternalContextDescriptionSchema,
    }),
    actorConstraint: Schema.NullOr(ExternalContextActorRefSchema),
    originAnchor: ChannelOriginAnchorSchema,
    routing: IntentRoutingSelectionSchema,
  }),
).annotate({ identifier: "EffectiveExternalContextSourceExplanation" })

export const EffectiveExternalContextManifestEntrySchema = Schema.Struct({
  bindingId: ExternalContextIdentifierSchema,
  bindingRevision: ExternalContextRevisionSchema,
  source: EffectiveExternalContextInstalledSourceSchema,
  connection: ExternalContextOpaqueRefSchema,
  externalSubject: ExternalContextOpaqueRefSchema,
  externalExchange: ExternalContextOpaqueRefSchema,
  contextClass: ExternalContextIdentifierSchema,
  semanticEventClass: ExternalContextIdentifierSchema,
  declarationId: ExternalContextIdentifierSchema,
  declarationIntegrityFingerprint: GatewayContentAddressSchema,
  sourceExplanation: EffectiveExternalContextSourceExplanationSchema,
  routingReceiptId: ExternalContextIdentifierSchema,
  contextSelectionReceiptId: ExternalContextIdentifierSchema,
  operations: Schema.Array(EffectiveExternalContextOperationPinSchema).check(
    Schema.isMaxLength(EXTERNAL_CONTEXT_MAX_OPERATIONS),
  ),
  replyIdentity: Schema.NullOr(ExternalContextOpaqueRefSchema),
  expiresAt: Schema.NullOr(ExternalContextIsoTimestampSchema),
  revocation: ExternalInteractionBindingRevocationSchema,
})
export type EffectiveExternalContextManifestEntry = Schema.Schema.Type<
  typeof EffectiveExternalContextManifestEntrySchema
>

export const EffectiveExternalContextTrustedExplanationSchema = Schema.Struct({
  sourceClass: ExternalContextIdentifierSchema,
  semanticEventClasses: boundedExternalContextIdentifiers(
    EXTERNAL_CONTEXT_MAX_CLASSES,
    "External-context explanation semantic event classes",
  ),
  operationNames: boundedExternalContextIdentifiers(
    EXTERNAL_CONTEXT_MAX_OPERATIONS,
    "External-context explanation operation names",
  ),
  selectionReason: ExternalContextDescriptionSchema,
})

const EffectiveExternalContextManifestBaseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    EFFECTIVE_EXTERNAL_CONTEXT_MANIFEST_SCHEMA_VERSION,
  ),
  scope: EffectiveExternalContextScopeSchema,
  sourceRevision: Schema.Number.check(
    Schema.isInt(),
    Schema.isGreaterThanOrEqualTo(0),
  ),
  selectionDigest: GatewayContentAddressSchema,
  entries: Schema.Array(EffectiveExternalContextManifestEntrySchema).check(
    Schema.isMaxLength(EXTERNAL_CONTEXT_MAX_ENTRIES),
  ),
  trustedExplanation: EffectiveExternalContextTrustedExplanationSchema,
  digest: GatewayContentAddressSchema,
})

export const EffectiveExternalContextManifestSchema =
  EffectiveExternalContextManifestBaseSchema.check(
    Schema.makeFilter((manifest) => {
      const entryIds = manifest.entries.map(
        (entry) => `${entry.bindingId}:${entry.declarationId}`,
      )
      const entryIssue = externalContextCanonicalUniqueIssue(
        entryIds,
        "Effective external-context manifest entries",
      )
      if (entryIssue) return entryIssue
      for (const entry of manifest.entries) {
        const operationIds = entry.operations.map(
          ({ operationId }) => operationId,
        )
        const operationIssue = externalContextCanonicalUniqueIssue(
          operationIds,
          "Effective external-context manifest operations",
        )
        if (operationIssue) return operationIssue
        if (
          entry.operations.some(
            (operation) =>
              operation.kind === "reply_effect" && entry.replyIdentity === null,
          )
        ) {
          return "Reply-effect operations require an exact bound reply identity."
        }
      }
      const semanticEventClasses = [
        ...new Set(
          manifest.entries.map(({ semanticEventClass }) => semanticEventClass),
        ),
      ].sort()
      const operationNames = [
        ...new Set(
          manifest.entries.flatMap(({ operations }) =>
            operations.map(({ operationId }) => operationId),
          ),
        ),
      ].sort()
      const callableAddresses = manifest.entries.flatMap(({ operations }) =>
        operations.map(({ callableAddress }) => callableAddress),
      )
      if (new Set(callableAddresses).size !== callableAddresses.length) {
        return "Effective external-context callable addresses must be globally unique."
      }
      if (
        JSON.stringify(semanticEventClasses) !==
          JSON.stringify(manifest.trustedExplanation.semanticEventClasses) ||
        JSON.stringify(operationNames) !==
          JSON.stringify(manifest.trustedExplanation.operationNames)
      ) {
        return "Effective external-context explanation does not match the committed entries."
      }
      if (
        manifest.entries.length === 0 &&
        (manifest.sourceRevision !== 0 ||
          manifest.trustedExplanation.sourceClass !== "none" ||
          manifest.trustedExplanation.selectionReason !==
            "No external context selected.")
      ) {
        return "Empty external-context manifests require the canonical absence explanation."
      }
      return undefined
    }),
  )
export type EffectiveExternalContextManifest = Schema.Schema.Type<
  typeof EffectiveExternalContextManifestSchema
>
