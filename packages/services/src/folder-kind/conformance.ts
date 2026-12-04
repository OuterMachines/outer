import { GatewayJsonValueSchema } from "@outer/gate/contracts/common"
import { FolderKindMetadataSchema } from "@outer/gate/contracts/folder-kind-provider"
import { Cause, Effect, Exit, Option, Predicate, Schema } from "effect"
import {
  type FolderKindProviderFailure,
  FolderKindProviderFailureSchema,
  type RuntimeFolderKindProviderServiceApi,
} from "./service.js"

type ContextFreeDecoder = Schema.Decoder<unknown>

const AnyEffectSchema = Schema.declare<ContextFreeDecoder>(
  (value): value is ContextFreeDecoder => Schema.isSchema(value),
  { identifier: "AnyEffectSchema" },
)

const providerOperations = [
  "validateDescriptor",
  "prepareRegistration",
  "finalizeRegistration",
  "populateBase",
  "refreshBase",
  "finalizeSettlement",
  "recoverSettlement",
  "computeLiveDiff",
  "restoreVersion",

  "serveFetch",
  "configureClone",
  "fetchClone",
  "removeClone",

  "releaseStaging",
  "readView",
  "editCopy",
  "seal",
] as const

const operationalProviderOperations = providerOperations.filter(
  (operation) => operation !== "validateDescriptor",
)

const lifecycleProviderOperations = [
  "prepareRegistration",
  "finalizeRegistration",
  "populateBase",
  "refreshBase",
  "computeLiveDiff",
  "finalizeSettlement",
  "recoverSettlement",
  "restoreVersion",
  "serveFetch",
  "releaseStaging",
] as const

export type FolderKindProviderOperationalScenario = (
  provider: RuntimeFolderKindProviderServiceApi,
) => Effect.Effect<void, FolderKindProviderFailure>

interface ProviderOperationOutcome {}
type ProviderOperationEffect = Effect.Effect<
  ProviderOperationOutcome,
  FolderKindProviderFailure
>
const ProviderOperationRequestSchema = Schema.Unknown
type ConformanceProvider = RuntimeFolderKindProviderServiceApi & {
  readonly [Operation in (typeof providerOperations)[number]]: (
    request: Schema.Schema.Type<typeof ProviderOperationRequestSchema>,
  ) => ProviderOperationEffect
}

const OperationalScenarioSchema =
  Schema.declare<FolderKindProviderOperationalScenario>(
    (value): value is FolderKindProviderOperationalScenario =>
      typeof value === "function",
    { identifier: "FolderKindProviderOperationalScenario" },
  )

const RuntimeProviderSchema = Schema.declare<ConformanceProvider>(
  (value): value is ConformanceProvider =>
    Predicate.isObject(value) &&
    providerOperations.every(
      (operation) =>
        operation in value && Predicate.isFunction(value[operation]),
    ),
  { identifier: "RuntimeFolderKindProviderServiceApi" },
)

export const FolderKindProviderConformanceSubjectSchema = Schema.Struct({
  metadata: FolderKindMetadataSchema,
  descriptorSchema: AnyEffectSchema,
  providerRefSchema: AnyEffectSchema,
  provider: RuntimeProviderSchema,
  validDescriptor: Schema.Unknown,
  invalidDescriptor: Schema.Unknown,
  validProviderRef: Schema.Unknown,
  invalidProviderRef: Schema.Unknown,
  operationalScenario: OperationalScenarioSchema,
}).annotate({ identifier: "FolderKindProviderConformanceSubject" })
export type FolderKindProviderConformanceSubject = Schema.Schema.Type<
  typeof FolderKindProviderConformanceSubjectSchema
>

export class FolderKindProviderConformanceError extends Schema.TaggedError<FolderKindProviderConformanceError>()(
  "FolderKindProviderConformanceError",
  {
    kindId: Schema.String,
    law: Schema.Literals([
      "metadata",
      "descriptor_acceptance",
      "descriptor_rejection",
      "provider_ref_acceptance",
      "provider_ref_rejection",
      "file_tree_access",
      "runtime_surface",
      "runtime_descriptor_acceptance",
      "runtime_operation_failures",
      "operational_lifecycle",
      "tagged_failure",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export const FolderKindProviderConformanceResultSchema = Schema.Struct({
  kindId: FolderKindMetadataSchema.fields.kindId,
  laws: Schema.Array(
    Schema.Literals([
      "metadata",
      "descriptor_acceptance",
      "descriptor_rejection",
      "provider_ref_acceptance",
      "provider_ref_rejection",
      "file_tree_access",
      "runtime_surface",
      "runtime_descriptor_acceptance",
      "runtime_operation_failures",
      "operational_lifecycle",
      "tagged_failure",
    ]),
  ),
}).annotate({ identifier: "FolderKindProviderConformanceResult" })
export type FolderKindProviderConformanceResult = Schema.Schema.Type<
  typeof FolderKindProviderConformanceResultSchema
>

function conformanceError(
  kindId: string,
  law: FolderKindProviderConformanceError["law"],
  message: string,
  cause?: unknown,
) {
  return new FolderKindProviderConformanceError({
    kindId,
    law,
    message,
    ...(cause === undefined ? {} : { cause }),
  })
}

/**
 * Common certification floor for native and installed Folder kinds. Runtime
 * behavior and filesystem isolation are exercised separately against the same
 * kernel substrate; this suite certifies the provider-owned schema boundary.
 */
export function verifyFolderKindProviderConformance(
  raw: unknown,
): Effect.Effect<
  FolderKindProviderConformanceResult,
  FolderKindProviderConformanceError
> {
  return Effect.gen(function* () {
    const subject = yield* Schema.decodeUnknownEffect(
      FolderKindProviderConformanceSubjectSchema,
      { onExcessProperty: "error" },
    )(raw).pipe(
      Effect.mapError((cause) =>
        conformanceError(
          "unknown",
          "metadata",
          "Folder kind conformance metadata is invalid.",
          cause,
        ),
      ),
    )
    const kindId = subject.metadata.kindId
    if (
      subject.metadata.family === "materializable_file_tree" &&
      (subject.metadata.defaultAccess === "declared_tools" ||
        subject.metadata.writerPolicy === "none")
    ) {
      return yield* Effect.fail(
        conformanceError(
          kindId,
          "file_tree_access",
          "Materializable file-tree kinds must declare file access and a writer policy.",
        ),
      )
    }

    const validDescriptor = yield* Schema.decodeUnknownEffect(
      subject.descriptorSchema,
      {
        onExcessProperty: "error",
      },
    )(subject.validDescriptor).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(GatewayJsonValueSchema)),
      Effect.mapError((cause) =>
        conformanceError(
          kindId,
          "descriptor_acceptance",
          "The provider rejected its canonical descriptor fixture.",
          cause,
        ),
      ),
    )
    const invalidDescriptor = yield* Schema.decodeUnknownEffect(
      subject.descriptorSchema,
      { onExcessProperty: "error" },
    )(subject.invalidDescriptor).pipe(Effect.exit)
    if (Exit.isSuccess(invalidDescriptor)) {
      return yield* Effect.fail(
        conformanceError(
          kindId,
          "descriptor_rejection",
          "The provider accepted its deliberately invalid descriptor fixture.",
        ),
      )
    }

    yield* Schema.decodeUnknownEffect(subject.providerRefSchema, {
      onExcessProperty: "error",
    })(subject.validProviderRef).pipe(
      Effect.mapError((cause) =>
        conformanceError(
          kindId,
          "provider_ref_acceptance",
          "The provider rejected its canonical opaque version reference.",
          cause,
        ),
      ),
    )
    const invalidProviderRef = yield* Schema.decodeUnknownEffect(
      subject.providerRefSchema,
      { onExcessProperty: "error" },
    )(subject.invalidProviderRef).pipe(Effect.exit)
    if (Exit.isSuccess(invalidProviderRef)) {
      return yield* Effect.fail(
        conformanceError(
          kindId,
          "provider_ref_rejection",
          "The provider accepted its deliberately invalid opaque version reference.",
        ),
      )
    }

    yield* subject.provider
      .validateDescriptor({
        kindId,
        descriptorSchemaVersion: subject.metadata.descriptorSchemaVersion,
        descriptor: validDescriptor,
        credentialBindingPresent: false,
      })
      .pipe(
        Effect.mapError((cause) =>
          conformanceError(
            kindId,
            "runtime_descriptor_acceptance",
            "The runtime provider rejected its canonical descriptor fixture.",
            cause,
          ),
        ),
      )
    const invalidRuntimeDescriptorFixture = yield* Schema.decodeUnknownEffect(
      GatewayJsonValueSchema,
    )(subject.invalidDescriptor).pipe(
      Effect.mapError((cause) =>
        conformanceError(
          kindId,
          "tagged_failure",
          "The deliberately invalid descriptor fixture is not JSON-safe.",
          cause,
        ),
      ),
    )
    const invalidRuntimeDescriptor = yield* subject.provider
      .validateDescriptor({
        kindId,
        descriptorSchemaVersion: subject.metadata.descriptorSchemaVersion,
        descriptor: invalidRuntimeDescriptorFixture,
        credentialBindingPresent: false,
      })
      .pipe(
        Effect.match({
          onFailure: (failure) => ({ accepted: false as const, failure }),
          onSuccess: () => ({ accepted: true as const, failure: null }),
        }),
      )
    if (invalidRuntimeDescriptor.accepted) {
      return yield* Effect.fail(
        conformanceError(
          kindId,
          "tagged_failure",
          "The runtime provider accepted its deliberately invalid descriptor fixture.",
        ),
      )
    }
    const runtimeFailure = invalidRuntimeDescriptor.failure
    if (
      Option.isNone(
        Schema.decodeUnknownOption(FolderKindProviderFailureSchema)(
          runtimeFailure,
        ),
      )
    ) {
      return yield* Effect.fail(
        conformanceError(
          kindId,
          "tagged_failure",
          "The runtime provider returned an untyped descriptor failure.",
          runtimeFailure,
        ),
      )
    }

    for (const operation of operationalProviderOperations) {
      const exit = yield* subject.provider[operation]({}).pipe(Effect.exit)
      if (Exit.isSuccess(exit)) {
        return yield* Effect.fail(
          conformanceError(
            kindId,
            "runtime_operation_failures",
            `The runtime provider accepted a malformed ${operation} request.`,
          ),
        )
      }
      const failure = Cause.findErrorOption(exit.cause)
      if (
        Option.isNone(failure) ||
        Option.isNone(
          Schema.decodeUnknownOption(FolderKindProviderFailureSchema)(
            failure.value,
          ),
        )
      ) {
        return yield* Effect.fail(
          conformanceError(
            kindId,
            "runtime_operation_failures",
            `The runtime provider returned an untyped ${operation} failure.`,
            exit.cause,
          ),
        )
      }
    }

    const observations = new Map<
      (typeof lifecycleProviderOperations)[number],
      { successes: number; typedFailures: number }
    >(
      lifecycleProviderOperations.map((operation) => [
        operation,
        { successes: 0, typedFailures: 0 },
      ]),
    )
    // SAFETY: each lifecycle method below delegates to the same provider
    // operation while adding observation only; all other members are copied.
    const instrumented = {
      ...subject.provider,
      ...Object.fromEntries(
        lifecycleProviderOperations.map((operation) => [
          operation,
          (input: never) => {
            // SAFETY: the operation key comes from the lifecycle roster and
            // the wrapper preserves its input while observing the Effect.
            const execute = subject.provider[operation] as (
              request: never,
            ) => ProviderOperationEffect
            return execute(input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  observations.get(operation)!.successes += 1
                }),
              ),
              Effect.tapError((failure) =>
                Effect.sync(() => {
                  if (
                    Option.isSome(
                      Schema.decodeUnknownOption(
                        FolderKindProviderFailureSchema,
                      )(failure),
                    )
                  ) {
                    observations.get(operation)!.typedFailures += 1
                  }
                }),
              ),
            )
          },
        ]),
      ),
    } as RuntimeFolderKindProviderServiceApi
    yield* subject
      .operationalScenario(instrumented)
      .pipe(
        Effect.mapError((cause) =>
          conformanceError(
            kindId,
            "operational_lifecycle",
            "The provider operational lifecycle scenario failed.",
            cause,
          ),
        ),
      )
    for (const operation of lifecycleProviderOperations) {
      const observation = observations.get(operation)!
      const unsupportedFetch =
        operation === "serveFetch" &&
        !subject.metadata.supportsFetch &&
        observation.typedFailures > 0
      if (observation.successes === 0 && !unsupportedFetch) {
        return yield* Effect.fail(
          conformanceError(
            kindId,
            "operational_lifecycle",
            `The operational scenario did not successfully exercise ${operation}.`,
          ),
        )
      }
    }

    return Schema.decodeUnknownSync(FolderKindProviderConformanceResultSchema)({
      kindId,
      laws: [
        "metadata",
        "descriptor_acceptance",
        "descriptor_rejection",
        "provider_ref_acceptance",
        "provider_ref_rejection",
        "file_tree_access",
        "runtime_surface",
        "runtime_descriptor_acceptance",
        "runtime_operation_failures",
        "operational_lifecycle",
        "tagged_failure",
      ],
    })
  })
}
