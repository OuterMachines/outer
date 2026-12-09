import {
  decodeModelResponse,
  decodeModelTurnEvent,
  MODEL_SCHEMA_VERSION,
} from "@outer/gate/contracts/model"
import { Effect, Option, Predicate, Schema } from "effect"
import {
  EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
  EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION,
  EvidenceSearchProtocol,
} from "../evidence-search/index.js"
import { ModelProviderProtocol } from "../model/protocol.js"

import {
  ATTEMPT_SCHEMA_VERSION,
  ProcessorProtocol,
} from "../processor/protocol.js"
import {
  createProtocolConformanceKit,
  type ProtocolConformanceCase,
  type ProtocolConformanceCheck,
  type ProtocolConformanceError,
  protocolConformanceError,
} from "../protocol/conformance.js"
import {
  type AnyProtocolModule,
  type ProtocolBoundaryRecord,
  ProtocolBoundaryRecordSchema,
  type ProtocolBoundaryValue,
  protocolVersionSatisfiesRange,
} from "../protocol/index.js"
import { SecretStoreProtocol } from "../secret-store/protocol.js"
import { TelemetrySinkProtocol } from "../telemetry-sink/protocol.js"
import { TELEMETRY_SINK_RECORD_SCHEMA_VERSION } from "../telemetry-sink/types.js"
import { ToolUiRendererProtocol } from "../tool-ui/protocol.js"
import { ToolProtocol } from "../tool/protocol.js"
import {
  type PreparedTriggerSurfaceContribution,
  type ProviderEgressRequest,
  type ProviderRuntimeRealizeRequest,
  type ProviderTriggerCandidate,
  TriggerProtocol,
  verifyProviderSurfaceHandshake,
} from "../trigger/protocol.js"
import {
  createProtocolRegistrationIndex,
  decodeProtocolRegistrationDescriptor,
  findForbiddenProtocolRegistrationPath,
  firstPartyProtocolInventory,
  PROTOCOL_REGISTRATION_SCHEMA_VERSION,
  type ProtocolInventoryClassification,
  type ProtocolRegistrationDeclaration,
  type ProtocolRegistrationDescriptor,
} from "./registration.js"
import { allProtocols } from "./registry.js"

const processorTurn = {
  personId: "person-conformance",
  runtimeInventoryRevision: {
    pluginRuntimeSourceRevision: 1,
  },
  space: {
    space: {
      slug: "conformance-space",
      manifest: {},
    },
  },
  queued: {
    runId: "run-conformance",
    threadId: "session-conformance",
  },
  prompt: "Run the processor conformance turn.",
  payload: {
    prompt: "Run the processor conformance turn.",
  },
  source: "protocol-conformance",
  fallbackReason: "none",
} as const

const processorAttachment = {
  attachmentId: "conformance-processor-attachment",
  processorId: "conformance-processor",
  protocol: ProcessorProtocol.ref,
  personId: "person-conformance",
  threadId: "session-conformance",
  spaceSlug: "conformance-space",
  attachedAt: "2026-06-12T00:00:00.000Z",
} as const

const processorTaskAttempt = {
  schemaVersion: ATTEMPT_SCHEMA_VERSION,
  provider: {
    kind: "processor",
    providerId: "processor-fixture",
    protocolId: "outer.processor",
  },
  taskRef: {
    kind: "task",
    taskId: "task-processor-conformance",
  },
  attemptRef: {
    kind: "attempt",
    taskId: "task-processor-conformance",
    attemptId: "invocation-processor-conformance",
  },
  authorityRefs: ["task:task-processor-conformance"],
  inputEvidenceRefs: [
    {
      evidenceId: "evidence-processor-conformance-input",
      taskId: "task-processor-conformance",
      kind: "fact",
    },
  ],
  prompt: "Run the Task-rooted processor conformance invocation.",
  payload: {
    source: "protocol-conformance",
  },
} as const

export const ProcessorConformanceKit = createProtocolConformanceKit({
  protocol: ProcessorProtocol,
  cases: [
    {
      operation: "attach",
      input: {
        personId: processorAttachment.personId,
        space: processorTurn.space,
        threadId: processorAttachment.threadId,
        source: "protocol-conformance",
      },
      assert: (response, context) => {
        const attachment = record(response)
        return attachment.protocol === undefined ||
          record(attachment.protocol).id !== context.protocol.id
          ? Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "attach.protocol_identity",
                message:
                  "Processor attachment did not identify the processor protocol.",
                details: { attachment },
              }),
            )
          : Effect.void
      },
    },
    {
      operation: "invoke",
      input: processorTaskAttempt,
      assert: (response, context) => {
        const result = record(response)
        const evidenceRefs = Array.isArray(result.evidenceRefs)
          ? result.evidenceRefs
          : []
        return evidenceRefs.length > 0
          ? Effect.void
          : Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "invoke.evidence_refs",
                message:
                  "Processor Task invocation must settle with Task evidence refs.",
                details: { result },
              }),
            )
      },
    },
    {
      operation: "respond",
      input: {
        attachment: processorAttachment,
        turn: processorTurn,
        initiator: {
          type: "kernel",
          runId: processorTurn.queued.runId,
          source: "protocol-conformance",
        },
      },
      assert: (response, context) => {
        const result = record(response)
        return result.status === "ok" || result.status === "error"
          ? Effect.void
          : Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "respond.result_status",
                message:
                  "Processor respond result must settle with ok or error.",
                details: { result },
              }),
            )
      },
    },
    {
      operation: "cancel",
      input: {
        attachment: processorAttachment,
        runId: processorTurn.queued.runId,
        personId: processorAttachment.personId,
        source: "protocol-conformance",
        reason: "conformance_cancel",
      },
    },
    {
      operation: "detach",
      input: {
        attachment: processorAttachment,
        reason: "conformance_detach",
      },
    },
  ],
})

const decodeProtocolConformanceRecord = Schema.decodeUnknownOption(
  ProtocolBoundaryRecordSchema,
)

function record(value: ProtocolBoundaryValue): ProtocolBoundaryRecord {
  return Option.getOrElse(decodeProtocolConformanceRecord(value), () => ({}))
}

function recordArray(
  value: ProtocolBoundaryValue,
): ReadonlyArray<ProtocolBoundaryRecord> {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const entry = record(item)
        return Object.keys(entry).length > 0 ? [entry] : []
      })
    : []
}

export type ProtocolRegistrationManifestConformanceReport = {
  readonly protocolId: string
  readonly providerId: string
  readonly checks: ReadonlyArray<ProtocolConformanceCheck>
}

export type FirstPartyProtocolConformanceCoverage = {
  readonly protocolId: string
  readonly disposition: ProtocolInventoryClassification["disposition"]
  readonly coverage: "registration_manifest" | "inventory_classification"
  readonly reason: string
}

function protocolFixtureSlug(protocolId: string) {
  return protocolId
    .replace(/[^a-zA-Z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
}

function protocolClassificationFor(
  protocolId: string,
  inventory: ReadonlyArray<ProtocolInventoryClassification>,
) {
  return inventory.find(
    (classification) => classification.protocolId === protocolId,
  )
}

function rawDescriptorProtocolId(descriptor: ProtocolBoundaryValue) {
  const root = record(descriptor)
  const protocol = record(root.protocol)
  return Predicate.isString(protocol.id) && protocol.id.trim()
    ? protocol.id
    : "unknown"
}

function conformanceFailure(input: {
  readonly protocolId: string
  readonly providerId: string
  readonly checkId: string
  readonly fieldPath: string
  readonly message: string
  readonly details?: ProtocolBoundaryRecord
}) {
  const errorInput = {
    protocolId: input.protocolId,
    providerId: input.providerId,
    checkId: input.checkId,
    fieldPath: input.fieldPath,
    message: input.message,
  }
  if (input.details) Object.assign(errorInput, { details: input.details })
  return Effect.fail(protocolConformanceError(errorInput))
}

function declarationKinds(
  declarations: ReadonlyArray<ProtocolRegistrationDeclaration>,
) {
  return new Set(declarations.map((declaration) => declaration.kind))
}

export function firstPartyProtocolRegistrationDescriptor(
  protocol: AnyProtocolModule,
): ProtocolRegistrationDescriptor {
  const classification = protocolClassificationFor(
    protocol.id,
    firstPartyProtocolInventory,
  )
  if (!classification) {
    throw new Error(
      `First-party protocol ${protocol.id} is missing  inventory classification.`,
    )
  }
  const slug = protocolFixtureSlug(protocol.id)
  return decodeProtocolRegistrationDescriptor({
    schemaVersion: PROTOCOL_REGISTRATION_SCHEMA_VERSION,
    protocol: {
      id: protocol.id,
      version: protocol.version,
      range: protocol.versionRange,
    },
    publisher: {
      kind: "runtime",
      id: `${slug}-conformance`,
    },
    declarations: [
      {
        kind: "attempt_provider",
        provider: {
          kind: "tool",
          providerId: `${slug}-provider`,
          protocolId: protocol.id,
          displayName: `${protocol.summary} provider`,
          routeTags: [slug, classification.disposition],
        },
      },
      {
        kind: "evidence_schema",
        evidence: {
          schemaId: `${slug}-receipt`,
          kind: "receipt",
          schemaRef: `outer://admin/main/evidence-schemas/${slug}-receipt`,
          metadata: {
            protocolId: protocol.id,
            disposition: classification.disposition,
          },
        },
      },
    ],
    authority: protocol.authority,
    resources: [
      {
        meter: `${slug}-operations`,
        unit: "operation",
        subjectKinds: ["task", "attempt"],
        defaultLimit: 1,
      },
    ],
    metadata: {
      disposition: classification.disposition,
      ...(classification.replacementProtocolId
        ? { replacementProtocolId: classification.replacementProtocolId }
        : {}),
    },
  })
}

export const firstPartyProtocolRegistrationConformanceDescriptors: ReadonlyArray<ProtocolRegistrationDescriptor> =
  Object.freeze(allProtocols.map(firstPartyProtocolRegistrationDescriptor))

export const firstPartyProtocolConformanceCoverage: ReadonlyArray<FirstPartyProtocolConformanceCoverage> =
  Object.freeze(
    firstPartyProtocolInventory.map((classification) => {
      const coverage: FirstPartyProtocolConformanceCoverage["coverage"] =
        allProtocols.some(
          (protocol) => protocol.id === classification.protocolId,
        )
          ? "registration_manifest"
          : "inventory_classification"
      return {
        protocolId: classification.protocolId,
        disposition: classification.disposition,
        coverage,
        reason: classification.reason,
      }
    }),
  )

export function assertProtocolRegistrationManifestConformance(input: {
  readonly descriptor: unknown
  readonly providerId?: string
  readonly protocols?: ReadonlyArray<AnyProtocolModule>
  readonly inventory?: ReadonlyArray<ProtocolInventoryClassification>
}): Effect.Effect<
  ProtocolRegistrationManifestConformanceReport,
  ProtocolConformanceError
> {
  return Effect.gen(function* () {
    const providerId = input.providerId ?? "protocol-registration-manifest"
    const protocols = input.protocols ?? allProtocols
    const inventory = input.inventory ?? firstPartyProtocolInventory
    const forbiddenPath = findForbiddenProtocolRegistrationPath(
      input.descriptor,
    )
    if (forbiddenPath !== undefined) {
      return yield* conformanceFailure({
        protocolId: rawDescriptorProtocolId(input.descriptor),
        providerId,
        checkId: "registration_descriptor.schema",
        fieldPath: forbiddenPath,
        message:
          "Protocol registration descriptor contains a forbidden session/run/subagent/lane authority field.",
      })
    }
    const descriptor = yield* Effect.try({
      try: () => decodeProtocolRegistrationDescriptor(input.descriptor),
      catch: (error) =>
        protocolConformanceError({
          protocolId: rawDescriptorProtocolId(input.descriptor),
          providerId,
          checkId: "registration_descriptor.schema",
          fieldPath:
            findForbiddenProtocolRegistrationPath(input.descriptor) ?? "$",
          message:
            "Protocol registration descriptor failed v2 conformance decoding.",
          details: { error: String(error) },
        }),
    })
    const checks: ProtocolConformanceCheck[] = [
      {
        id: "registration_descriptor.schema",
        status: "passed",
        message: "Registration descriptor decodes through the v2 schema.",
      },
    ]
    const protocol = protocols.find(
      (entry) => entry.id === descriptor.protocol.id,
    )
    if (!protocol) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.registry",
        fieldPath: "$.protocol.id",
        message:
          "Registration descriptor references a protocol outside the registry.",
      })
    }
    if (descriptor.protocol.version !== protocol.version) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.version",
        fieldPath: "$.protocol.version",
        message:
          "Registration descriptor protocol version does not match the registry entry.",
        details: {
          expected: protocol.version,
          actual: descriptor.protocol.version,
        },
      })
    }
    if (
      !protocolVersionSatisfiesRange({
        version: protocol.version,
        range: descriptor.protocol.range ?? protocol.versionRange,
      })
    ) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.range",
        fieldPath: "$.protocol.range",
        message:
          "Registration descriptor range does not accept the registry version.",
      })
    }
    checks.push({
      id: "registration_descriptor.registry",
      status: "passed",
      message: "Registration descriptor points at a registered protocol.",
    })

    const classification = protocolClassificationFor(
      descriptor.protocol.id,
      inventory,
    )
    if (!classification) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.classification",
        fieldPath: "$.protocol.id",
        message:
          "First-party protocol has no hard-cutover inventory classification.",
      })
    }
    checks.push({
      id: "registration_descriptor.classification",
      status: "passed",
      message: "Protocol has a hard-cutover inventory classification.",
    })

    if (
      protocol.authority.length > 0 &&
      descriptor.authority.length < protocol.authority.length
    ) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.authority",
        fieldPath: "$.authority",
        message:
          "Registration descriptor omits authority declarations required by the protocol.",
      })
    }
    checks.push({
      id: "registration_descriptor.authority",
      status: "passed",
      message: "Authority declarations decode and cover protocol authority.",
    })

    if (descriptor.resources.length === 0) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.resources",
        fieldPath: "$.resources",
        message:
          "Registration descriptor must declare at least one Task-era resource meter.",
      })
    }
    checks.push({
      id: "registration_descriptor.resources",
      status: "passed",
      message: "Resource declarations decode through Task-era subjects.",
    })

    const kinds = declarationKinds(descriptor.declarations)
    if (!kinds.has("evidence_schema")) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.evidence_schema",
        fieldPath: "$.declarations",
        message:
          "Registration descriptor must include an evidence schema declaration.",
      })
    }
    checks.push({
      id: "registration_descriptor.evidence_schema",
      status: "passed",
      message: "Evidence schema declarations decode before runtime loading.",
    })

    const index = createProtocolRegistrationIndex([descriptor])
    const authoredDeclarations = index.forAuthoring()
    if (authoredDeclarations.length === 0) {
      return yield* conformanceFailure({
        protocolId: descriptor.protocol.id,
        providerId,
        checkId: "registration_descriptor.query",
        fieldPath: "$.declarations",
        message:
          "Registration descriptor did not publish authoring metadata without provider code.",
      })
    }
    checks.push({
      id: "registration_descriptor.query",
      status: "passed",
      message: "Registration descriptor is queryable without provider code.",
    })

    return {
      protocolId: descriptor.protocol.id,
      providerId,
      checks,
    }
  })
}

export function toolProviderConformanceKit(input: {
  readonly invoke: {
    readonly tool: string
    readonly arguments: ProtocolBoundaryRecord
  }
}) {
  return createProtocolConformanceKit({
    protocol: ToolProtocol,
    cases: [
      {
        operation: "describe",
        input: undefined,
        assert: (response, context) => {
          const tools = recordArray(record(response).tools)
          return tools.some((tool) => tool.name === input.invoke.tool)
            ? Effect.void
            : Effect.fail(
                protocolConformanceError({
                  protocolId: context.protocol.id,
                  providerId: context.providerId,
                  checkId: "describe.includes_invoke_tool",
                  message:
                    "Tool provider describe response did not include the invoke fixture tool.",
                  details: { tool: input.invoke.tool },
                }),
              )
        },
      },
      {
        operation: "invoke",
        input: input.invoke,
      },
    ],
  })
}

export function triggerProviderConformanceKit(input: {
  readonly prepared: PreparedTriggerSurfaceContribution
  readonly realize: ProviderRuntimeRealizeRequest
  readonly candidate: ProviderTriggerCandidate
  readonly egress: ProviderEgressRequest
  readonly expectedProviderCorrelation?: {
    readonly namespace: string
    readonly providerId: string
  }
}) {
  return createProtocolConformanceKit({
    protocol: TriggerProtocol,
    cases: [
      {
        operation: "realize",
        input: input.realize,
        assert: (response, context) => {
          return verifyProviderSurfaceHandshake({
            installedArtifactFingerprint: input.realize.artifactFingerprint,
            prepared: input.prepared,
            handshake: response,
          }).pipe(
            Effect.asVoid,
            Effect.mapError((cause) =>
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "realize.matches_prepared_surface",
                message:
                  "Trigger provider realization did not match the prepared static surface.",
                details: { cause: cause.message },
              }),
            ),
          )
        },
      },
      {
        operation: "emitCandidate",
        input: input.candidate,
        assert: (_response, context) => {
          const source = input.prepared.sourceFingerprints.find(
            (preparedSource) =>
              preparedSource.bundle === input.candidate.source.bundle &&
              preparedSource.event === input.candidate.source.event,
          )
          return source &&
            source.surfaceFingerprint ===
              input.candidate.source.surfaceFingerprint &&
            input.candidate.artifactFingerprint ===
              input.realize.artifactFingerprint &&
            input.candidate.runtimeGeneration ===
              input.realize.runtimeGeneration
            ? Effect.void
            : Effect.fail(
                protocolConformanceError({
                  protocolId: context.protocol.id,
                  providerId: context.providerId,
                  checkId: "emitCandidate.matches_realization",
                  message:
                    "Trigger provider candidate did not match the authenticated prepared realization.",
                }),
              )
        },
      },
      {
        operation: "egress",
        input: input.egress,
        assert: (response, context) => {
          const surface = input.prepared.contribution.sources.find(
            (preparedSource) =>
              preparedSource.bundle === input.egress.source.bundle &&
              preparedSource.event === input.egress.source.event,
          )
          const sourceFingerprint = input.prepared.sourceFingerprints.find(
            (preparedSource) =>
              preparedSource.bundle === input.egress.source.bundle &&
              preparedSource.event === input.egress.source.event,
          )?.surfaceFingerprint
          if (
            !surface ||
            sourceFingerprint !== input.egress.source.surfaceFingerprint ||
            !surface.egress.includes(input.egress.operation)
          ) {
            return Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "egress.matches_prepared_surface",
                message:
                  "Trigger provider egress operation was not present on the prepared source.",
              }),
            )
          }
          if (!input.expectedProviderCorrelation) return Effect.void
          const correlation = record(record(response).providerCorrelation)
          return correlation.namespace ===
            input.expectedProviderCorrelation.namespace &&
            correlation.providerId ===
              input.expectedProviderCorrelation.providerId
            ? Effect.void
            : Effect.fail(
                protocolConformanceError({
                  protocolId: context.protocol.id,
                  providerId: context.providerId,
                  checkId: "egress.provider_correlation",
                  message:
                    "Trigger provider egress did not return the declared provider correlation identity.",
                  details: {
                    expectedProviderCorrelation:
                      input.expectedProviderCorrelation,
                  },
                }),
              )
        },
      },
    ],
  })
}

export function toolUiRendererConformanceKit() {
  return createProtocolConformanceKit({
    protocol: ToolUiRendererProtocol,
    cases: [
      {
        operation: "describe",
        input: undefined,
        assert: (response, context) => {
          const manifest = record(record(response).manifest)
          const renderers = recordArray(manifest.renderers)
          if (renderers.length === 0) {
            return Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "describe.renderers_non_empty",
                message:
                  "Tool-UI renderer manifest did not include any renderer entries.",
              }),
            )
          }
          const entryUrl =
            typeof manifest.entryUrl === "string"
              ? manifest.entryUrl.trim()
              : ""
          const cacheKey =
            typeof manifest.cacheKey === "string"
              ? manifest.cacheKey.trim()
              : ""
          return entryUrl && cacheKey
            ? Effect.void
            : Effect.fail(
                protocolConformanceError({
                  protocolId: context.protocol.id,
                  providerId: context.providerId,
                  checkId: "describe.entry_integrity",
                  message:
                    "Tool-UI renderer manifest must carry entryUrl and cacheKey integrity metadata.",
                  details: { entryUrl, cacheKey },
                }),
              )
        },
      },
    ],
  })
}

const secretStoreRef = "user/conformance-token"
const secretStoreValue = "sensitive-conformance-token"

export function assertSecretReferenceEnumerationConformance(input: {
  readonly rawResponse: unknown
  readonly protocolId: string
  readonly providerId: string
}) {
  const entries = recordArray(input.rawResponse)
  const leakedValueKey = entries.find((entry) => Object.hasOwn(entry, "value"))
  const rawJson = JSON.stringify(input.rawResponse)
  if (leakedValueKey || rawJson.includes(secretStoreValue)) {
    return Effect.fail(
      protocolConformanceError({
        protocolId: input.protocolId,
        providerId: input.providerId,
        checkId: "listRefs.values_never_enumerate",
        message:
          "Secret-store listRefs response included secret values; enumeration must return refs only.",
        details: {
          leakedValueKey: leakedValueKey ?? null,
        },
      }),
    )
  }
  return Effect.void
}

export const SecretStoreProviderConformanceKit = createProtocolConformanceKit({
  protocol: SecretStoreProtocol,
  cases: [
    {
      operation: "set",
      input: {
        ref: secretStoreRef,
        value: secretStoreValue,
      },
    },
    {
      operation: "get",
      input: {
        ref: secretStoreRef,
      },
      assert: (response, context) => {
        const result = record(response)
        return result.ref === secretStoreRef &&
          result.value === secretStoreValue
          ? Effect.void
          : Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "get.round_trip",
                message:
                  "Secret-store provider did not round-trip a value through get.",
                details: { result },
              }),
            )
      },
    },
    {
      operation: "listRefs",
      input: {
        scope: "user",
      },
      assert: (_response, context) =>
        assertSecretReferenceEnumerationConformance({
          rawResponse: context.rawResponse,
          protocolId: context.protocol.id,
          providerId: context.providerId,
        }),
    },
    {
      operation: "remove",
      input: {
        ref: secretStoreRef,
      },
    },
    {
      operation: "get",
      input: {
        ref: secretStoreRef,
      },
      assert: (response, context) =>
        response === null
          ? Effect.void
          : Effect.fail(
              protocolConformanceError({
                protocolId: context.protocol.id,
                providerId: context.providerId,
                checkId: "remove.deletes_value",
                message: "Secret-store provider returned a value after remove.",
                details: { result: response },
              }),
            ),
    },
  ],
})

export const TelemetrySinkProviderConformanceKit = createProtocolConformanceKit(
  {
    protocol: TelemetrySinkProtocol,
    cases: [
      {
        operation: "record",
        input: {
          schemaVersion: TELEMETRY_SINK_RECORD_SCHEMA_VERSION,
          event: "conformance.telemetry.recorded",
          level: "info",
          occurredAt: "2026-06-12T00:00:00.000Z",
          runId: "run-conformance",
          threadId: "session-conformance",
          spaceSlug: "conformance-space",
          evidenceRefs: ["receipt:conformance"],
          fields: {
            status: "ok",
          },
        },
      },
      {
        operation: "flush",
        input: {
          reason: "conformance",
        },
      },
    ],
  },
)

const evidenceSearchCases: ReadonlyArray<ProtocolConformanceCase> = [
  {
    operation: "rank",
    input: {
      schemaVersion: EVIDENCE_SEARCH_RANK_REQUEST_SCHEMA_VERSION,
      query: "conformance",
      candidates: [
        {
          candidateId: "task-conformance",
          sourceKind: "task",
          lastActivityAt: "2026-06-12T00:00:00.000Z",
          fields: [{ name: "goal", text: "Conformance evidence." }],
        },
      ],
    },
  },
]

export const EvidenceSearchProviderConformanceKit =
  createProtocolConformanceKit({
    protocol: EvidenceSearchProtocol,
    cases: evidenceSearchCases,
  })

export const evidenceSearchConformanceFixtures = {
  rankResponse: {
    schemaVersion: EVIDENCE_SEARCH_RANK_RESPONSE_SCHEMA_VERSION,
    ranked: [
      {
        candidateId: "task-conformance",
        score: 1,
        excerpts: ["Conformance evidence."],
        highlights: [{ field: "goal", start: 0, end: 11, text: "Conformance" }],
      },
    ],
  },
} as const

const modelConformanceRequest = {
  schemaVersion: MODEL_SCHEMA_VERSION,
  model: {
    providerId: "conformance-model-provider",
    modelId: "conformance-model",
  },
  system: [
    {
      kind: "text",
      text: "Answer with portable model contract data only.",
    },
  ],
  messages: [
    {
      role: "user",
      content: [{ kind: "text", text: "Say hello." }],
    },
  ],
  tools: [
    {
      name: "lookup_fact",
      description: "Look up a conformance fact.",
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string" },
        },
        required: ["query"],
      },
    },
  ],
  generation: {
    maxOutputTokens: 64,
    temperature: 0,
  },
  toolChoice: { type: "auto" },
  responseFormat: {
    type: "json",
    strategy: "auto",
    schema: {
      type: "object",
      properties: {
        text: { type: "string" },
      },
      required: ["text"],
    },
  },
  cache: {
    kind: "granular",
    read: true,
    write: true,
    key: "model-conformance",
  },
  metadata: {
    taskId: "task-conformance",
  },
} as const

const modelConformanceResponse = {
  schemaVersion: MODEL_SCHEMA_VERSION,
  content: [{ kind: "text", text: "hello" }],
  toolCalls: [],
  stopReason: "stop",
  usage: {
    inputTokens: 7,
    outputTokens: 2,
    totalTokens: 9,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
  },
  providerMetadata: {
    providerTraceId: "provider-trace-conformance",
  },
} as const

const modelConformanceStreamEvents = [
  {
    schemaVersion: MODEL_SCHEMA_VERSION,
    eventId: "event-1",
    kind: "content_delta",
    delta: { kind: "text", text: "hello" },
  },
  {
    schemaVersion: MODEL_SCHEMA_VERSION,
    eventId: "event-2",
    kind: "completed",
    response: modelConformanceResponse,
  },
] as const

export function assertStatelessModelResponseConformance(input: {
  readonly rawResponse: unknown
  readonly protocolId: string
  readonly providerId: string
}) {
  return Effect.try({
    try: () => {
      decodeModelResponse(input.rawResponse)
    },
    catch: (error) =>
      protocolConformanceError({
        protocolId: input.protocolId,
        providerId: input.providerId,
        checkId: "complete.stateless_response",
        message:
          "Model provider complete response must be strict portable data with no top-level state handles.",
        details: { error: String(error) },
      }),
  })
}

export const ModelProviderConformanceKit = createProtocolConformanceKit({
  protocol: ModelProviderProtocol,
  cases: [
    {
      operation: "complete",
      input: modelConformanceRequest,
      assert: (_response, context) =>
        assertStatelessModelResponseConformance({
          rawResponse: context.rawResponse,
          protocolId: context.protocol.id,
          providerId: context.providerId,
        }),
    },
    {
      operation: "stream",
      input: modelConformanceRequest,
      assert: (_response, context) =>
        Effect.try({
          try: () => {
            for (const event of Array.isArray(context.rawResponse)
              ? context.rawResponse
              : []) {
              decodeModelTurnEvent(event)
            }
          },
          catch: (error) =>
            protocolConformanceError({
              protocolId: context.protocol.id,
              providerId: context.providerId,
              checkId: "stream.normalized_events",
              message:
                "Model provider stream response must be normalized strict turn events.",
              details: { error: String(error) },
            }),
        }),
    },
  ],
})

export const modelConformanceFixtures = {
  request: modelConformanceRequest,
  response: modelConformanceResponse,
  streamEvents: modelConformanceStreamEvents,
} as const
