import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { PluginArtifactRelativePathSchema } from "@outer/gate/contracts/plugin-runtime-services"
import {
  PRESENTATION_SURFACE_CATALOG,
  PresentationLayoutCeilingsSchema,
  PresentationOrderingHintsSchema,
  type PresentationSurfaceRef,
  PresentationSurfaceRefSchema,
} from "@outer/gate/contracts/plugin-presentation"
import {
  PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION,
  PresentationActionDeclarationSchema,
} from "@outer/gate/contracts/presentation-action"
import {
  PRESENTATION_CELL_CHANNEL_SCHEMA_VERSION,
  PRESENTATION_CELL_LEASE_SCHEMA_VERSION,
  PRESENTATION_CELL_POLICY_SCHEMA_VERSION,
  PRESENTATION_CELL_PRINCIPAL_SCHEMA_VERSION,
  PRESENTATION_CELL_PROTOCOL_REF,
  PRESENTATION_CELL_SECURITY_PROFILE,
  PresentationCellHostEnforcedCeilingsSchema,
} from "@outer/services/presentation-cell"
import {
  canonicalPresentationJson,
  presentationContentAddress as computePresentationContentAddress,
  type PresentationCanonicalValue,
} from "@outer/services/presentation"
import {
  UI_DOCUMENT_CEILINGS,
  UI_DOCUMENT_PROTOCOL_REF,
  UI_DOCUMENT_SCHEMA_VERSION,
  UI_DOCUMENT_UPDATE_SCHEMA_VERSION,
} from "@outer/services/ui-document"
import { Data, Effect, Schema } from "effect"

export const PRESENTATION_CONTRIBUTION_SCHEMA_VERSION =
  "presentation-contribution.v1" as const
export const PRESENTATION_MEMBER_SCHEMA_VERSION =
  "presentation-member.v1" as const
export const PRESENTATION_HOST_BUNDLE_ENTRY = "dist/plugin.mjs" as const

export function presentationCellBundleEntry(contributionId: string): string {
  const segment =
    contributionId
      .trim()
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "artifact"
  return `assets/presentation-cells/${segment}.mjs`
}

const strictDecodeOptions = { onExcessProperty: "error" } as const
const IdentifierSchema = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(160),
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/u),
)
const PositiveIntegerSchema = Schema.Int.check(Schema.isGreaterThan(0))
const ScopeKindSchema = Schema.Literals([
  "root",
  "task",
  "attempt",
  "folder_version",
  "artifact",
  "space",
  "product_user",
  "authoring_preview",
])
const CanonicalScopeKindsSchema = Schema.Array(ScopeKindSchema).check(
  Schema.isMinLength(1),
  Schema.isMaxLength(8),
  Schema.makeFilter((kinds) =>
    new Set(kinds).size === kinds.length &&
    kinds.every(
      (kind, index) => index === 0 || kinds[index - 1]!.localeCompare(kind) < 0,
    )
      ? undefined
      : "Presentation scope kinds must be unique and canonically ordered.",
  ),
)
const CanonicalActionDeclarationsSchema = Schema.Array(
  PresentationActionDeclarationSchema,
).check(
  Schema.isMaxLength(64),
  Schema.makeFilter((declarations) => {
    const ids = declarations.map(({ actionId }) => actionId)
    return new Set(ids).size === ids.length &&
      ids.every(
        (id, index) => index === 0 || ids[index - 1]!.localeCompare(id) < 0,
      )
      ? undefined
      : "Presentation action declarations must have unique, canonically ordered IDs."
  }),
)

export const PresentationSubjectDeclarationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("sibling_callable"),
    capabilityId: IdentifierSchema,
    capabilityProtocol: IdentifierSchema,
    capabilityFingerprint: GatewayContentAddressSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("subject_protocol"),
    protocolId: IdentifierSchema,
    protocolVersion: PositiveIntegerSchema,
    schemaFingerprint: GatewayContentAddressSchema,
  }),
])
export type PresentationSubjectDeclaration = Schema.Schema.Type<
  typeof PresentationSubjectDeclarationSchema
>

const PresentationContributionDefinitionBaseFields = {
  contributionId: IdentifierSchema,
  surface: PresentationSurfaceRefSchema,
  subject: PresentationSubjectDeclarationSchema,
  acceptedScopeKinds: CanonicalScopeKindsSchema,
  projectionSchemaFingerprint: GatewayContentAddressSchema,
  actions: CanonicalActionDeclarationsSchema,
  ordering: PresentationOrderingHintsSchema,
  layout: PresentationLayoutCeilingsSchema,
}

export const UiDocumentPresentationContributionDefinitionSchema = Schema.Struct(
  {
    variant: Schema.Literal("ui_document"),
    ...PresentationContributionDefinitionBaseFields,
    document: Schema.Struct({ producerId: IdentifierSchema }),
    resources: Schema.Struct({
      maximumDocumentBytes: PositiveIntegerSchema.check(
        Schema.isLessThanOrEqualTo(UI_DOCUMENT_CEILINGS.maximumCanonicalBytes),
      ),
      maximumResourceRefs: PositiveIntegerSchema.check(
        Schema.isLessThanOrEqualTo(UI_DOCUMENT_CEILINGS.maximumMediaReferences),
      ),
    }),
  },
)
export type UiDocumentPresentationContributionDefinition = Schema.Schema.Type<
  typeof UiDocumentPresentationContributionDefinitionSchema
>

export const PresentationCellContributionDefinitionSchema = Schema.Struct({
  variant: Schema.Literal("presentation_cell"),
  ...PresentationContributionDefinitionBaseFields,
  webBundle: Schema.Struct({ sourcePath: PluginArtifactRelativePathSchema }),
  resources: PresentationCellHostEnforcedCeilingsSchema,
})
export type PresentationCellContributionDefinition = Schema.Schema.Type<
  typeof PresentationCellContributionDefinitionSchema
>

export const PresentationContributionDefinitionSchema = Schema.Union([
  UiDocumentPresentationContributionDefinitionSchema,
  PresentationCellContributionDefinitionSchema,
])
export type PresentationContributionDefinition = Schema.Schema.Type<
  typeof PresentationContributionDefinitionSchema
>

const FingerprintedSurfaceMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  ref: PresentationSurfaceRefSchema,
  contractFingerprint: GatewayContentAddressSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const FingerprintedSubjectMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  declaration: PresentationSubjectDeclarationSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const FingerprintedScopeMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  acceptedKinds: CanonicalScopeKindsSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const FingerprintedProjectionMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  format: Schema.Literal("json_schema_2020_12"),
  schemaFingerprint: GatewayContentAddressSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const FingerprintedActionMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION),
  declarations: CanonicalActionDeclarationsSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const FingerprintedHostMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  entry: PluginArtifactRelativePathSchema,
  contentFingerprint: GatewayContentAddressSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const UiDocumentResourceMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  profile: Schema.Struct({
    kind: Schema.Literal("ui_document"),
    maximumDocumentBytes: PositiveIntegerSchema.check(
      Schema.isLessThanOrEqualTo(UI_DOCUMENT_CEILINGS.maximumCanonicalBytes),
    ),
    maximumResourceRefs: PositiveIntegerSchema.check(
      Schema.isLessThanOrEqualTo(UI_DOCUMENT_CEILINGS.maximumMediaReferences),
    ),
  }),
  memberFingerprint: GatewayContentAddressSchema,
})
const PresentationCellResourceMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  profile: Schema.Struct({
    kind: Schema.Literal("presentation_cell"),
    ceilings: PresentationCellHostEnforcedCeilingsSchema,
  }),
  memberFingerprint: GatewayContentAddressSchema,
})
const UiDocumentProtocolMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  ref: Schema.Struct({
    id: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.id),
    version: Schema.Literal(UI_DOCUMENT_PROTOCOL_REF.version),
  }),
  contractVersions: Schema.Struct({
    document: Schema.Literal(UI_DOCUMENT_SCHEMA_VERSION),
    update: Schema.Literal(UI_DOCUMENT_UPDATE_SCHEMA_VERSION),
  }),
  memberFingerprint: GatewayContentAddressSchema,
})
const PresentationCellProtocolMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  ref: Schema.Struct({
    id: Schema.Literal(PRESENTATION_CELL_PROTOCOL_REF.id),
    version: Schema.Literal(PRESENTATION_CELL_PROTOCOL_REF.version),
  }),
  contractVersions: Schema.Struct({
    policy: Schema.Literal(PRESENTATION_CELL_POLICY_SCHEMA_VERSION),
    principal: Schema.Literal(PRESENTATION_CELL_PRINCIPAL_SCHEMA_VERSION),
    lease: Schema.Literal(PRESENTATION_CELL_LEASE_SCHEMA_VERSION),
    channel: Schema.Literal(PRESENTATION_CELL_CHANNEL_SCHEMA_VERSION),
  }),
  securityProfile: Schema.Literal(PRESENTATION_CELL_SECURITY_PROFILE),
  memberFingerprint: GatewayContentAddressSchema,
})
const UiDocumentMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  producerId: IdentifierSchema,
  protocolSchemaFingerprint: GatewayContentAddressSchema,
  ceilingsFingerprint: GatewayContentAddressSchema,
  memberFingerprint: GatewayContentAddressSchema,
})
const PresentationWebBundleMemberSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PRESENTATION_MEMBER_SCHEMA_VERSION),
  entry: PluginArtifactRelativePathSchema,
  contentFingerprint: GatewayContentAddressSchema,
  dependencyFingerprint: GatewayContentAddressSchema,
  securityProfile: Schema.Literal(PRESENTATION_CELL_SECURITY_PROFILE),
  memberFingerprint: GatewayContentAddressSchema,
})

const PreparedPresentationBaseFields = {
  schemaVersion: Schema.Literal(PRESENTATION_CONTRIBUTION_SCHEMA_VERSION),
  contributionId: IdentifierSchema,
  surface: FingerprintedSurfaceMemberSchema,
  subject: FingerprintedSubjectMemberSchema,
  scope: FingerprintedScopeMemberSchema,
  projection: FingerprintedProjectionMemberSchema,
  actions: FingerprintedActionMemberSchema,
  host: FingerprintedHostMemberSchema,
  ordering: PresentationOrderingHintsSchema,
  layout: PresentationLayoutCeilingsSchema,
  contributionFingerprint: GatewayContentAddressSchema,
}

export const PreparedUiDocumentPresentationContributionSchema = Schema.Struct({
  variant: Schema.Literal("ui_document"),
  ...PreparedPresentationBaseFields,
  resources: UiDocumentResourceMemberSchema,
  protocol: UiDocumentProtocolMemberSchema,
  document: UiDocumentMemberSchema,
})
export const PreparedPresentationCellContributionSchema = Schema.Struct({
  variant: Schema.Literal("presentation_cell"),
  ...PreparedPresentationBaseFields,
  resources: PresentationCellResourceMemberSchema,
  protocol: PresentationCellProtocolMemberSchema,
  webBundle: PresentationWebBundleMemberSchema,
})
export const PreparedPresentationContributionSchema = Schema.Union([
  PreparedUiDocumentPresentationContributionSchema,
  PreparedPresentationCellContributionSchema,
])
export type PreparedPresentationContribution = Schema.Schema.Type<
  typeof PreparedPresentationContributionSchema
>

export const PreparedPresentationContributionSetSchema = Schema.Array(
  PreparedPresentationContributionSchema,
).check(
  Schema.isMaxLength(128),
  Schema.makeFilter((contributions) => {
    const ids = contributions.map(({ contributionId }) => contributionId)
    if (new Set(ids).size !== ids.length) {
      return "Prepared presentation contribution IDs must be unique."
    }
    const foldedIds = ids.map((id) => id.toLocaleLowerCase("en-US"))
    if (new Set(foldedIds).size !== foldedIds.length) {
      return "Prepared presentation contribution IDs must not case-collide."
    }
    const slots = new Map<string, PresentationSurfaceRef>()
    for (const { surface, subject } of contributions) {
      const slot = canonicalPresentationJson({
        surface: surface.ref,
        subject: subject.declaration,
      })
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
        slots.set(slot, surface.ref)
      }
    }
    return ids.every(
      (id, index) => index === 0 || ids[index - 1]!.localeCompare(id) < 0,
    )
      ? undefined
      : "Prepared presentation contributions must be canonically ordered by ID."
  }),
)

export class PresentationContributionError extends Data.TaggedError(
  "PresentationContributionError",
)<{
  readonly code:
    | "invalid_definition"
    | "invalid_member"
    | "invalid_set"
    | "fingerprint_mismatch"
  readonly contributionId: string | null
  readonly message: string
  readonly cause?: unknown
}> {}

function presentationContentAddress(value: PresentationCanonicalValue) {
  return computePresentationContentAddress(value).pipe(
    Effect.mapError(
      (cause) =>
        new PresentationContributionError({
          code: "fingerprint_mismatch",
          contributionId: null,
          message: "Presentation contribution fingerprint computation failed.",
          cause,
        }),
    ),
  )
}

function decodeDefinition(input: unknown) {
  return Schema.decodeUnknownEffect(PresentationContributionDefinitionSchema, {
    ...strictDecodeOptions,
    errors: "all",
  })(input).pipe(
    Effect.mapError(
      (cause) =>
        new PresentationContributionError({
          code: "invalid_definition",
          contributionId: null,
          message: "Presentation contribution definition is invalid.",
          cause,
        }),
    ),
  )
}

function exactSurfaceContract(definition: PresentationContributionDefinition) {
  const contract = PRESENTATION_SURFACE_CATALOG.find(
    ({ surface }) =>
      surface.id === definition.surface.id &&
      surface.version === definition.surface.version,
  )
  const expectedProtocol =
    definition.variant === "ui_document"
      ? UI_DOCUMENT_PROTOCOL_REF
      : PRESENTATION_CELL_PROTOCOL_REF
  if (
    !contract ||
    !contract.protocols.some(
      ({ id, version }) =>
        id === expectedProtocol.id && version === expectedProtocol.version,
    ) ||
    contract.scopes.length !== definition.acceptedScopeKinds.length ||
    !contract.scopes.every(
      (kind, index) => kind === definition.acceptedScopeKinds[index],
    )
  ) {
    return Effect.fail(
      new PresentationContributionError({
        code: "invalid_definition",
        contributionId: definition.contributionId,
        message:
          "Presentation variant, surface, protocol, and accepted scopes must match one exact host surface contract.",
      }),
    )
  }
  const expectedSubject =
    definition.variant === "ui_document"
      ? "sibling_callable"
      : "subject_protocol"
  if (definition.subject.kind !== expectedSubject) {
    return Effect.fail(
      new PresentationContributionError({
        code: "invalid_definition",
        contributionId: definition.contributionId,
        message:
          "Presentation subjects must match the exact host surface and protocol contract.",
      }),
    )
  }
  if (
    definition.layout.maxWidth > contract.layout.maxWidth ||
    definition.layout.maxHeight > contract.layout.maxHeight ||
    definition.layout.resize !== contract.layout.resize
  ) {
    return Effect.fail(
      new PresentationContributionError({
        code: "invalid_definition",
        contributionId: definition.contributionId,
        message:
          "Presentation layout exceeds or substitutes the host surface contract.",
      }),
    )
  }
  return Effect.succeed(contract)
}

const PresentationContributionBodySchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
type PresentationContributionBody = Schema.Schema.Type<
  typeof PresentationContributionBodySchema
>
const PresentationContributionInputSchema = Schema.Unknown
type PresentationContributionInput = Schema.Schema.Type<
  typeof PresentationContributionInputSchema
>

function fingerprinted(body: PresentationContributionBody) {
  return presentationContentAddress(body).pipe(
    Effect.map((memberFingerprint) => ({ ...body, memberFingerprint })),
  )
}

export function preparePresentationContribution(input: {
  readonly definition: PresentationContributionInput
  readonly host: {
    readonly entry: string
    readonly contentFingerprint: `sha256:${string}`
    readonly dependencyFingerprint: `sha256:${string}`
  }
  readonly webBundle?: {
    readonly entry: string
    readonly contentFingerprint: `sha256:${string}`
    readonly dependencyFingerprint: `sha256:${string}`
  }
}) {
  return Effect.gen(function* () {
    const definition = yield* decodeDefinition(input.definition)
    const contract = yield* exactSurfaceContract(definition)
    const surface = yield* fingerprinted({
      schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
      ref: definition.surface,
      contractFingerprint: yield* presentationContentAddress(contract),
    })
    const subject = yield* fingerprinted({
      schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
      declaration: definition.subject,
    })
    const scope = yield* fingerprinted({
      schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
      acceptedKinds: definition.acceptedScopeKinds,
    })
    const projection = yield* fingerprinted({
      schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
      format: "json_schema_2020_12" as const,
      schemaFingerprint: definition.projectionSchemaFingerprint,
    })
    const actions = yield* fingerprinted({
      schemaVersion: PRESENTATION_ACTION_MANIFEST_SCHEMA_VERSION,
      declarations: definition.actions,
    })
    const host = yield* fingerprinted({
      schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
      ...input.host,
    })
    const common = {
      schemaVersion: PRESENTATION_CONTRIBUTION_SCHEMA_VERSION,
      contributionId: definition.contributionId,
      surface,
      subject,
      scope,
      projection,
      actions,
      host,
      ordering: definition.ordering,
      layout: definition.layout,
    }
    const body =
      definition.variant === "ui_document"
        ? {
            variant: definition.variant,
            ...common,
            resources: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              profile: {
                kind: "ui_document" as const,
                ...definition.resources,
              },
            }),
            protocol: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              ref: UI_DOCUMENT_PROTOCOL_REF,
              contractVersions: {
                document: UI_DOCUMENT_SCHEMA_VERSION,
                update: UI_DOCUMENT_UPDATE_SCHEMA_VERSION,
              },
            }),
            document: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              producerId: definition.document.producerId,
              protocolSchemaFingerprint: yield* presentationContentAddress({
                protocol: UI_DOCUMENT_PROTOCOL_REF,
                document: UI_DOCUMENT_SCHEMA_VERSION,
                update: UI_DOCUMENT_UPDATE_SCHEMA_VERSION,
              }),
              ceilingsFingerprint:
                yield* presentationContentAddress(UI_DOCUMENT_CEILINGS),
            }),
          }
        : {
            variant: definition.variant,
            ...common,
            resources: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              profile: {
                kind: "presentation_cell" as const,
                ceilings: definition.resources,
              },
            }),
            protocol: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              ref: PRESENTATION_CELL_PROTOCOL_REF,
              contractVersions: {
                policy: PRESENTATION_CELL_POLICY_SCHEMA_VERSION,
                principal: PRESENTATION_CELL_PRINCIPAL_SCHEMA_VERSION,
                lease: PRESENTATION_CELL_LEASE_SCHEMA_VERSION,
                channel: PRESENTATION_CELL_CHANNEL_SCHEMA_VERSION,
              },
              securityProfile: PRESENTATION_CELL_SECURITY_PROFILE,
            }),
            webBundle: yield* fingerprinted({
              schemaVersion: PRESENTATION_MEMBER_SCHEMA_VERSION,
              ...(input.webBundle ??
                (yield* Effect.fail(
                  new PresentationContributionError({
                    code: "invalid_member",
                    contributionId: definition.contributionId,
                    message:
                      "Presentation-cell contributions require one exact prepared web bundle.",
                  }),
                ))),
              securityProfile: PRESENTATION_CELL_SECURITY_PROFILE,
            }),
          }
    const contributionFingerprint = yield* presentationContentAddress(body)
    return yield* Schema.decodeUnknownEffect(
      PreparedPresentationContributionSchema,
      strictDecodeOptions,
    )({ ...body, contributionFingerprint }).pipe(
      Effect.mapError(
        (cause) =>
          new PresentationContributionError({
            code: "invalid_member",
            contributionId: definition.contributionId,
            message: "Prepared presentation contribution members are invalid.",
            cause,
          }),
      ),
    )
  })
}

function fingerprintedMemberBodies(
  contribution: PreparedPresentationContribution,
) {
  const { memberFingerprint: _surface, ...surface } = contribution.surface
  const { memberFingerprint: _subject, ...subject } = contribution.subject
  const { memberFingerprint: _scope, ...scope } = contribution.scope
  const { memberFingerprint: _projection, ...projection } =
    contribution.projection
  const { memberFingerprint: _actions, ...actions } = contribution.actions
  const { memberFingerprint: _host, ...host } = contribution.host
  const { memberFingerprint: _resources, ...resources } = contribution.resources
  const { memberFingerprint: _protocol, ...protocol } = contribution.protocol
  if (contribution.variant === "ui_document") {
    const { memberFingerprint: _document, ...document } = contribution.document
    return {
      surface: {
        body: surface,
        actual: contribution.surface.memberFingerprint,
      },
      subject: {
        body: subject,
        actual: contribution.subject.memberFingerprint,
      },
      scope: { body: scope, actual: contribution.scope.memberFingerprint },
      projection: {
        body: projection,
        actual: contribution.projection.memberFingerprint,
      },
      actions: {
        body: actions,
        actual: contribution.actions.memberFingerprint,
      },
      host: { body: host, actual: contribution.host.memberFingerprint },
      resources: {
        body: resources,
        actual: contribution.resources.memberFingerprint,
      },
      protocol: {
        body: protocol,
        actual: contribution.protocol.memberFingerprint,
      },
      document: {
        body: document,
        actual: contribution.document.memberFingerprint,
      },
    }
  }
  const { memberFingerprint: _webBundle, ...webBundle } = contribution.webBundle
  return {
    surface: { body: surface, actual: contribution.surface.memberFingerprint },
    subject: { body: subject, actual: contribution.subject.memberFingerprint },
    scope: { body: scope, actual: contribution.scope.memberFingerprint },
    projection: {
      body: projection,
      actual: contribution.projection.memberFingerprint,
    },
    actions: { body: actions, actual: contribution.actions.memberFingerprint },
    host: { body: host, actual: contribution.host.memberFingerprint },
    resources: {
      body: resources,
      actual: contribution.resources.memberFingerprint,
    },
    protocol: {
      body: protocol,
      actual: contribution.protocol.memberFingerprint,
    },
    webBundle: {
      body: webBundle,
      actual: contribution.webBundle.memberFingerprint,
    },
  }
}

export function validatePreparedPresentationContribution(input: unknown) {
  return Effect.gen(function* () {
    const contribution = yield* Schema.decodeUnknownEffect(
      PreparedPresentationContributionSchema,
      { ...strictDecodeOptions, errors: "all" },
    )(input).pipe(
      Effect.mapError(
        (cause) =>
          new PresentationContributionError({
            code: "invalid_member",
            contributionId: null,
            message: "Prepared presentation contribution is invalid.",
            cause,
          }),
      ),
    )
    const definition =
      contribution.variant === "ui_document"
        ? {
            variant: contribution.variant,
            contributionId: contribution.contributionId,
            surface: contribution.surface.ref,
            subject: contribution.subject.declaration,
            acceptedScopeKinds: contribution.scope.acceptedKinds,
            projectionSchemaFingerprint:
              contribution.projection.schemaFingerprint,
            actions: contribution.actions.declarations,
            ordering: contribution.ordering,
            layout: contribution.layout,
            document: { producerId: contribution.document.producerId },
            resources: {
              maximumDocumentBytes:
                contribution.resources.profile.maximumDocumentBytes,
              maximumResourceRefs:
                contribution.resources.profile.maximumResourceRefs,
            },
          }
        : {
            variant: contribution.variant,
            contributionId: contribution.contributionId,
            surface: contribution.surface.ref,
            subject: contribution.subject.declaration,
            acceptedScopeKinds: contribution.scope.acceptedKinds,
            projectionSchemaFingerprint:
              contribution.projection.schemaFingerprint,
            actions: contribution.actions.declarations,
            ordering: contribution.ordering,
            layout: contribution.layout,
            webBundle: { sourcePath: contribution.webBundle.entry },
            resources: contribution.resources.profile.ceilings,
          }
    const contract = yield* exactSurfaceContract(definition)
    if (
      contribution.surface.contractFingerprint !==
      (yield* presentationContentAddress(contract))
    ) {
      return yield* Effect.fail(
        new PresentationContributionError({
          code: "fingerprint_mismatch",
          contributionId: contribution.contributionId,
          message:
            "Prepared presentation surface contract fingerprint is stale or substituted.",
        }),
      )
    }
    if (contribution.variant === "ui_document") {
      const protocolSchemaFingerprint = yield* presentationContentAddress({
        protocol: UI_DOCUMENT_PROTOCOL_REF,
        document: UI_DOCUMENT_SCHEMA_VERSION,
        update: UI_DOCUMENT_UPDATE_SCHEMA_VERSION,
      })
      const ceilingsFingerprint =
        yield* presentationContentAddress(UI_DOCUMENT_CEILINGS)
      if (
        contribution.document.protocolSchemaFingerprint !==
          protocolSchemaFingerprint ||
        contribution.document.ceilingsFingerprint !== ceilingsFingerprint
      ) {
        return yield* Effect.fail(
          new PresentationContributionError({
            code: "fingerprint_mismatch",
            contributionId: contribution.contributionId,
            message:
              "Prepared UI-document contract or ceiling fingerprint is stale or substituted.",
          }),
        )
      }
    }
    const members = fingerprintedMemberBodies(contribution)
    for (const [name, member] of Object.entries(members)) {
      const expected = yield* presentationContentAddress(member.body)
      const actual = member.actual
      if (actual !== expected) {
        return yield* Effect.fail(
          new PresentationContributionError({
            code: "fingerprint_mismatch",
            contributionId: contribution.contributionId,
            message: `Prepared presentation ${name} member fingerprint does not match its exact members.`,
          }),
        )
      }
    }
    const { contributionFingerprint: _fingerprint, ...body } = contribution
    if (
      contribution.contributionFingerprint !==
      (yield* presentationContentAddress(body))
    ) {
      return yield* Effect.fail(
        new PresentationContributionError({
          code: "fingerprint_mismatch",
          contributionId: contribution.contributionId,
          message:
            "Prepared presentation contribution fingerprint does not match its exact members.",
        }),
      )
    }
    return contribution
  })
}

export function validatePreparedPresentationContributionSet(input: unknown) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      PreparedPresentationContributionSetSchema,
      { ...strictDecodeOptions, errors: "all" },
    )(input).pipe(
      Effect.mapError(
        (cause) =>
          new PresentationContributionError({
            code: "invalid_set",
            contributionId: null,
            message: "Prepared presentation contribution set is invalid.",
            cause,
          }),
      ),
    )
    return yield* Effect.forEach(
      decoded,
      validatePreparedPresentationContribution,
    )
  })
}
