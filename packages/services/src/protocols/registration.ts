import { AttemptKindSchema } from "@outer/gate/contracts/invocation"
import { SpaceEnvironmentSchema } from "@outer/gate/contracts/space-environment"
import {
  AuthorityDeclarationSchema,
  type ProtocolBoundaryValue,
  type ProtocolId,
  ProtocolIdSchema,
  ProtocolRefSchema,
} from "@outer/services/protocol"
import { PublishedCallableSchema } from "@outer/services/tool"
import { Predicate, Schema } from "effect"

const NonEmptyString = Schema.Trim.check(Schema.isMinLength(1))

export const PROTOCOL_REGISTRATION_SCHEMA_VERSION =
  "protocol-registration.v2" as const

const ForbiddenRegistrationKeySchema = Schema.String.check(
  Schema.makeFilter((value) =>
    forbiddenProtocolRegistrationKey(value)
      ? `Protocol registration payloads cannot reference session/run/subagent/lane authority fields: ${value}`
      : undefined,
  ),
)

const RegistrationMetadataSchema = Schema.Record(
  ForbiddenRegistrationKeySchema,
  Schema.Unknown,
)

export const ProtocolResourceSubjectKindSchema = Schema.Literals([
  "task",
  "attempt",
  "runtime_operation",
])
export type ProtocolResourceSubjectKind = Schema.Schema.Type<
  typeof ProtocolResourceSubjectKindSchema
>

const ProtocolResourceDeclarationSchema = Schema.Struct({
  meter: NonEmptyString,
  unit: NonEmptyString,
  subjectKinds: Schema.Array(ProtocolResourceSubjectKindSchema).check(
    Schema.isMinLength(1),
  ),
  defaultLimit: Schema.optional(
    Schema.Number.check(Schema.isFinite(), Schema.isGreaterThanOrEqualTo(0)),
  ),
  metadata: Schema.optional(RegistrationMetadataSchema),
})

export const ProtocolEvidenceSchemaDeclarationSchema = Schema.Struct({
  schemaId: NonEmptyString,
  kind: Schema.Literals(["record", "artifact", "receipt"]),
  schemaRef: NonEmptyString,
  mediaTypes: Schema.optional(Schema.Array(NonEmptyString)),
  metadata: Schema.optional(RegistrationMetadataSchema),
})
export type ProtocolEvidenceSchemaDeclaration = Schema.Schema.Type<
  typeof ProtocolEvidenceSchemaDeclarationSchema
>

export const ProtocolEvidenceSearchProviderDeclarationSchema = Schema.Struct({
  providerId: NonEmptyString,
  displayName: NonEmptyString,
  protocolId: ProtocolIdSchema,
  evidenceKinds: Schema.Array(NonEmptyString).check(Schema.isMinLength(1)),
  authority: Schema.Array(AuthorityDeclarationSchema),
  resources: Schema.Array(ProtocolResourceDeclarationSchema),
  metadata: Schema.optional(RegistrationMetadataSchema),
})
export type ProtocolEvidenceSearchProviderDeclaration = Schema.Schema.Type<
  typeof ProtocolEvidenceSearchProviderDeclarationSchema
>

export const ProtocolRegistrationDeclarationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("callable"),
    callable: PublishedCallableSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("attempt_provider"),
    provider: Schema.Struct({
      kind: AttemptKindSchema,
      providerId: NonEmptyString,
      protocolId: ProtocolIdSchema,
      displayName: NonEmptyString,
      routeTags: Schema.Array(NonEmptyString),
      metadata: Schema.optional(RegistrationMetadataSchema),
    }),
  }),
  Schema.Struct({
    kind: Schema.Literal("space_place"),
    place: SpaceEnvironmentSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("evidence_schema"),
    evidence: ProtocolEvidenceSchemaDeclarationSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("evidence_search_provider"),
    evidenceSearchProvider: ProtocolEvidenceSearchProviderDeclarationSchema,
  }),
])
export type ProtocolRegistrationDeclaration = Schema.Schema.Type<
  typeof ProtocolRegistrationDeclarationSchema
>
export type ProtocolRegistrationDeclarationKind =
  ProtocolRegistrationDeclaration["kind"]

export const ProtocolRegistrationDescriptorSchema = Schema.Struct({
  schemaVersion: Schema.Literal(PROTOCOL_REGISTRATION_SCHEMA_VERSION),
  protocol: ProtocolRefSchema,
  publisher: Schema.Struct({
    kind: Schema.Literals(["bundle", "space", "runtime"]),
    id: NonEmptyString,
    metadata: Schema.optional(RegistrationMetadataSchema),
  }),
  declarations: Schema.Array(ProtocolRegistrationDeclarationSchema).check(
    Schema.isMinLength(1),
  ),
  authority: Schema.Array(AuthorityDeclarationSchema),
  resources: Schema.Array(ProtocolResourceDeclarationSchema),
  metadata: Schema.optional(RegistrationMetadataSchema),
}).check(
  Schema.makeFilter((descriptor) => {
    const forbiddenPath = findForbiddenProtocolRegistrationPath(descriptor)
    return forbiddenPath
      ? `Protocol registration payloads cannot reference session/run/subagent/lane authority fields: ${forbiddenPath}`
      : undefined
  }),
)
export type ProtocolRegistrationDescriptor = Schema.Schema.Type<
  typeof ProtocolRegistrationDescriptorSchema
>

const decodeRegistrationDescriptorStrict = Schema.decodeUnknownSync(
  ProtocolRegistrationDescriptorSchema,
)
const decodeRegistrationDeclarationStrict = Schema.decodeUnknownSync(
  ProtocolRegistrationDeclarationSchema,
)

export function decodeProtocolRegistrationDescriptor(
  input: ProtocolBoundaryValue,
): ProtocolRegistrationDescriptor {
  const forbiddenPath = findForbiddenProtocolRegistrationPath(input)
  if (forbiddenPath !== undefined) {
    throw new Error(
      `Protocol registration payloads cannot reference session/run/subagent/lane authority fields: ${forbiddenPath}`,
    )
  }
  return decodeRegistrationDescriptorStrict(input, {
    onExcessProperty: "error",
  })
}

export function decodeProtocolRegistrationDeclaration(
  input: ProtocolBoundaryValue,
): ProtocolRegistrationDeclaration {
  return decodeRegistrationDeclarationStrict(input, {
    onExcessProperty: "error",
  })
}

export const ProtocolRegistrationQuerySchema = Schema.Struct({
  consumer: Schema.Literals(["authoring", "installable_bundle_validation"]),
  protocolId: Schema.optional(ProtocolIdSchema),
  kind: Schema.optional(
    Schema.Literals([
      "callable",
      "attempt_provider",
      "space_place",
      "trigger",
      "evidence_schema",
      "evidence_search_provider",
    ]),
  ),
})
export type ProtocolRegistrationQuery = Schema.Schema.Type<
  typeof ProtocolRegistrationQuerySchema
>
export type ProtocolRegistrationQueryInput =
  (typeof ProtocolRegistrationQuerySchema)["Encoded"]

export type ProtocolRegistrationIndex = {
  readonly registrations: ReadonlyArray<ProtocolRegistrationDescriptor>
  readonly query: (
    input: ProtocolRegistrationQueryInput,
  ) => ReadonlyArray<ProtocolRegistrationDeclaration>
  readonly forAuthoring: () => ReadonlyArray<ProtocolRegistrationDeclaration>
  readonly forInstallableBundleValidation: () => ReadonlyArray<ProtocolRegistrationDeclaration>
}

export function createProtocolRegistrationIndex(
  registrations: ReadonlyArray<ProtocolRegistrationDescriptor>,
): ProtocolRegistrationIndex {
  const decoded = registrations.map(decodeProtocolRegistrationDescriptor)
  const query = (input: ProtocolRegistrationQueryInput) => {
    const registrationQuery = Schema.decodeUnknownSync(
      ProtocolRegistrationQuerySchema,
    )(input)
    return decoded.flatMap((registration) => {
      if (
        registrationQuery.protocolId &&
        registration.protocol.id !== registrationQuery.protocolId
      ) {
        return []
      }
      return registration.declarations.filter((declaration) => {
        if (
          registrationQuery.kind &&
          declaration.kind !== registrationQuery.kind
        ) {
          return false
        }
        return true
      })
    })
  }

  return Object.freeze({
    registrations: Object.freeze([...decoded]),
    query,
    forAuthoring: () => query({ consumer: "authoring" }),
    forInstallableBundleValidation: () =>
      query({ consumer: "installable_bundle_validation" }),
  })
}

export const ProtocolInventoryDispositionSchema = Schema.Literals([
  "preserve",
  "rebind-to-task",
  "replace",
  "delete",
])
export type ProtocolInventoryDisposition = Schema.Schema.Type<
  typeof ProtocolInventoryDispositionSchema
>

export const ProtocolInventoryClassificationSchema = Schema.Struct({
  protocolId: ProtocolIdSchema,
  disposition: ProtocolInventoryDispositionSchema,
  reason: NonEmptyString,
  replacementProtocolId: Schema.optional(ProtocolIdSchema),
})
export type ProtocolInventoryClassification = Schema.Schema.Type<
  typeof ProtocolInventoryClassificationSchema
>

const decodeProtocolInventoryClassification = Schema.decodeUnknownSync(
  ProtocolInventoryClassificationSchema,
)

export const firstPartyProtocolInventory: ReadonlyArray<ProtocolInventoryClassification> =
  Object.freeze(
    [
      {
        protocolId: "outer.processor",
        disposition: "rebind-to-task",
        reason:
          "Processor execution must consume Task-rooted invocation attempts instead of sessions and runs.",
      },
      {
        protocolId: "outer.composer",
        disposition: "preserve",
        reason:
          "Composer providers remain host registry query protocols; accepted intent still enters through root Task and Task authority.",
      },
      {
        protocolId: "outer.credential-provider-registry",
        disposition: "rebind-to-task",
        reason:
          "Credential provider registries enumerate Task-usable auth descriptors while secret materialization remains scoped to provider auth records.",
      },
      {
        protocolId: "outer.place-provider",
        disposition: "replace",
        replacementProtocolId: "outer.workspace-provider",
        reason:
          "The legacy place provider conflates workspace preparation with physical launch; Workspace Provider owns only leases.",
      },
      {
        protocolId: "outer.workspace-provider",
        disposition: "preserve",
        reason:
          "Workspace Providers prepare and release filesystem leases without owning process launch.",
      },
      {
        protocolId: "outer.place",
        disposition: "preserve",
        reason:
          "Execution Cell Hosts are the required physical launch and confinement protocol for every local-code cell.",
      },
      {
        protocolId: "outer.execution-surface-lifecycle",
        disposition: "delete",
        reason:
          "No plugin provided a managed execution surface lifecycle, so the protocol, its provider host and its tables were retired.",
      },
      {
        protocolId: "outer.execution-surface",
        disposition: "preserve",
        reason:
          "Execution surfaces remain provider protocols with Task-scoped authority and resource declarations.",
      },
      {
        protocolId: "outer.mcp",
        disposition: "rebind-to-task",
        reason:
          "MCP discovery becomes dynamic callable discovery with Task-scoped authority grants.",
      },
      {
        protocolId: "outer.evidence-search",
        disposition: "preserve",
        reason:
          "Evidence Search is a derived, source-linked index over policy-admitted Task Evidence.",
      },
      {
        protocolId: "outer.model",
        disposition: "rebind-to-task",
        reason:
          "Model provider calls are single-shot Task-rooted invocations; the kernel owns loops, routing, tools, and evidence receipts.",
      },
      {
        protocolId: "outer.model-graph",
        disposition: "rebind-to-task",
        reason:
          "Model graph remains Task-aware route policy above the stateless outer.model provider face.",
      },
      {
        protocolId: "outer.provider-storage",
        disposition: "preserve",
        reason:
          "Provider storage remains a protocol family with explicit authority and provenance.",
      },
      {
        protocolId: "outer.resource-accounting",
        disposition: "replace",
        replacementProtocolId: "outer.task-resource-meter",
        reason:
          "Old agent-session resource subjects are replaced by Task, Invocation and runtime-operation meters.",
      },

      {
        protocolId: "outer.folder-kind-provider",
        disposition: "preserve",
        reason:
          "Folder kind providers implement kind-owned custody and version semantics below kernel-owned Space authority, bindings, isolation, head CAS, and receipts.",
      },
      {
        protocolId: "outer.scheduler",
        disposition: "preserve",
        reason:
          "Scheduler providers perform pure occurrence computation while the host owns durable alarms and Task admission.",
      },
      {
        protocolId: "outer.secret-store",
        disposition: "rebind-to-task",
        reason:
          "Secrets materialize only through Task-scoped SecretRefs and redacted receipts.",
      },
      {
        protocolId: "outer.telemetry-sink",
        disposition: "rebind-to-task",
        reason:
          "Telemetry events must carry runtime event envelopes and evidence refs.",
      },
      {
        protocolId: "outer.tool",
        disposition: "preserve",
        reason:
          "Tools are already published as Task-visible callables with authority descriptors.",
      },
      {
        protocolId: "outer.tool-ui-renderer",
        disposition: "preserve",
        reason:
          "Renderer protocols remain display-only and bind to callable/artifact descriptors.",
      },
      {
        protocolId: "outer.transcription",
        disposition: "rebind-to-task",
        reason:
          "Transcription outputs become Task evidence and modal input artifacts.",
      },
      {
        protocolId: "outer.image",
        disposition: "rebind-to-task",
        reason:
          "Images a service makes become files in the calling Task's folder.",
      },
      {
        protocolId: "outer.classifier",
        disposition: "rebind-to-task",
        reason:
          "Classifier scores route relevance for a calling Task or live Gateway handle.",
      },
      {
        protocolId: "outer.password-source",
        disposition: "preserve",
        reason:
          "External password sources supply credential metadata and on-demand secret reads/writes into Outer's PasswordVault.",
      },
      {
        protocolId: "outer.trigger",
        disposition: "rebind-to-task",
        reason: "Triggers create Tasks instead of sessions or runs.",
      },
      {
        protocolId: "outer.workspace",
        disposition: "rebind-to-task",
        reason:
          "Workspace access is granted through Task-scoped file grants and address refs.",
      },
    ].map((classification) =>
      decodeProtocolInventoryClassification(classification),
    ),
  )

export function classifyProtocol(
  protocolId: ProtocolId | string,
): ProtocolInventoryClassification | undefined {
  return firstPartyProtocolInventory.find(
    (classification) => classification.protocolId === protocolId,
  )
}

function forbiddenProtocolRegistrationKey(key: string) {
  return /^(?:agentSessionId|sessionId|runId|subagentId|subagentRunId|laneRoot|laneRootId|laneAuthority|laneArtifactRoot)$/i.test(
    key,
  )
}

function forbiddenProtocolRegistrationValue(value: ProtocolBoundaryValue) {
  return (
    Predicate.isString(value) &&
    /^(?:agent_session|session|run|subagent|lane_root|lane_authority|space_lane)$/i.test(
      value,
    )
  )
}

export function findForbiddenProtocolRegistrationPath(
  value: ProtocolBoundaryValue,
  path = "$",
): string | undefined {
  if (forbiddenProtocolRegistrationValue(value)) return path
  if (Array.isArray(value)) {
    for (const [index, item] of value.entries()) {
      const nested = findForbiddenProtocolRegistrationPath(
        item,
        `${path}[${index}]`,
      )
      if (nested) return nested
    }
    return undefined
  }
  if (!Predicate.isObject(value)) return undefined
  for (const [key, item] of Object.entries(value)) {
    const keyPath = `${path}.${key}`
    if (forbiddenProtocolRegistrationKey(key)) return keyPath
    const nested = findForbiddenProtocolRegistrationPath(item, keyPath)
    if (nested) return nested
  }
  return undefined
}
