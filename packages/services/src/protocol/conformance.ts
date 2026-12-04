import { Effect, Schema } from "effect"
import {
  decodeProtocolRef,
  protocolVersionRangeFor,
  protocolVersionSatisfiesRange,
} from "./ids.js"
import type { AnyProtocolModule } from "./index.js"
import type {
  ProtocolBoundaryRecord,
  ProtocolBoundaryValue,
  ProtocolProviderFailure,
} from "./index.js"

export type ProtocolConformanceError = {
  readonly code: "protocol_conformance_failed"
  readonly protocolId: string
  readonly providerId: string
  readonly checkId: string
  readonly message: string
  readonly fieldPath?: string
  readonly details?: ProtocolBoundaryRecord
}

export type ProtocolConformanceCheck = {
  readonly id: string
  readonly status: "passed"
  readonly message: string
}

export type ProtocolConformanceReport = {
  readonly protocolId: string
  readonly providerId: string
  readonly checks: ReadonlyArray<ProtocolConformanceCheck>
}

export type ProtocolProviderRegistration = {
  readonly providerId: string
  readonly protocol: ProtocolBoundaryValue
}

export type ProtocolConformanceCase = {
  readonly operation: string
  readonly input: ProtocolBoundaryValue
  readonly assert?: (
    response: ProtocolBoundaryValue,
    context: {
      readonly protocol: AnyProtocolModule
      readonly providerId: string
      readonly operation: string
      readonly rawResponse: ProtocolBoundaryValue
    },
  ) => Effect.Effect<void, ProtocolConformanceError>
}

export type ProtocolConformanceKit = {
  readonly protocol: AnyProtocolModule
  readonly cases: ReadonlyArray<ProtocolConformanceCase>
}

export type ProtocolConformanceProvider = ProtocolProviderRegistration & {
  readonly operations: Record<
    string,
    (
      input: ProtocolBoundaryValue,
    ) => Effect.Effect<ProtocolBoundaryValue, ProtocolProviderFailure>
  >
}

export function protocolConformanceError(input: {
  readonly protocolId: string
  readonly providerId: string
  readonly checkId: string
  readonly message: string
  readonly fieldPath?: string
  readonly details?: ProtocolBoundaryRecord
}): ProtocolConformanceError {
  const error: ProtocolConformanceError = {
    code: "protocol_conformance_failed",
    protocolId: input.protocolId,
    providerId: input.providerId,
    checkId: input.checkId,
    message: input.message,
  }
  if (input.fieldPath) Object.assign(error, { fieldPath: input.fieldPath })
  if (input.details) Object.assign(error, { details: input.details })
  return error
}

function conformanceFailure(input: {
  readonly protocolId: string
  readonly providerId: string
  readonly checkId: string
  readonly message: string
  readonly details?: ProtocolBoundaryRecord
}) {
  return Effect.fail(protocolConformanceError(input))
}

function decodeWithSchema(
  schema: Schema.Decoder<ProtocolBoundaryValue>,
  value: ProtocolBoundaryValue,
): ProtocolBoundaryValue {
  return Schema.decodeUnknownSync(schema)(value, {
    onExcessProperty: "error",
  })
}

export function assertProtocolProviderRegistration(input: {
  readonly protocol: AnyProtocolModule
  readonly registration: ProtocolProviderRegistration
}): Effect.Effect<void, ProtocolConformanceError> {
  return Effect.gen(function* () {
    const ref = yield* Effect.try({
      try: () => decodeProtocolRef(input.registration.protocol),
      catch: (error) =>
        protocolConformanceError({
          protocolId: input.protocol.id,
          providerId: input.registration.providerId,
          checkId: "registration.protocol_ref",
          message: "Provider registration protocol ref failed to decode.",
          details: { error: String(error) },
        }),
    })
    if (ref.id !== input.protocol.id) {
      return yield* conformanceFailure({
        protocolId: input.protocol.id,
        providerId: input.registration.providerId,
        checkId: "registration.protocol_id",
        message: "Provider registration protocol id does not match the kit.",
        details: { expected: input.protocol.id, actual: ref.id },
      })
    }
    const range = ref.range ?? protocolVersionRangeFor(ref.version)
    if (!protocolVersionSatisfiesRange({ version: ref.version, range })) {
      return yield* conformanceFailure({
        protocolId: input.protocol.id,
        providerId: input.registration.providerId,
        checkId: "registration.protocol_range",
        message:
          "Provider implemented version is outside its declared protocol range.",
        details: { version: ref.version, range },
      })
    }
    if (
      !protocolVersionSatisfiesRange({
        version: input.protocol.version,
        range,
      })
    ) {
      return yield* conformanceFailure({
        protocolId: input.protocol.id,
        providerId: input.registration.providerId,
        checkId: "registration.protocol_registry_version",
        message:
          "Provider protocol range does not accept the registered protocol version.",
        details: {
          version: ref.version,
          range,
          registryVersion: input.protocol.version,
        },
      })
    }
    return yield* Effect.void
  })
}

export function createProtocolConformanceKit(input: {
  readonly protocol: AnyProtocolModule
  readonly cases: ReadonlyArray<ProtocolConformanceCase>
}): ProtocolConformanceKit {
  if (input.cases.length === 0) {
    throw new Error(
      `Protocol "${input.protocol.id}" conformance kit must exercise at least one operation.`,
    )
  }
  return Object.freeze({
    protocol: input.protocol,
    cases: Object.freeze([...input.cases]),
  })
}

export function assertProtocolConformance(input: {
  readonly kit: ProtocolConformanceKit
  readonly provider: ProtocolConformanceProvider
}): Effect.Effect<ProtocolConformanceReport, ProtocolConformanceError> {
  return Effect.gen(function* () {
    const checks: ProtocolConformanceCheck[] = []
    const protocol = input.kit.protocol
    const providerId = input.provider.providerId

    yield* assertProtocolProviderRegistration({
      protocol,
      registration: input.provider,
    })
    checks.push({
      id: "registration.protocol",
      status: "passed",
      message: "Provider protocol ref is compatible with the registry entry.",
    })

    for (const conformanceCase of input.kit.cases) {
      const operation = protocol.operations[conformanceCase.operation]
      if (!operation) {
        return yield* conformanceFailure({
          protocolId: protocol.id,
          providerId,
          checkId: `${conformanceCase.operation}.declared`,
          message: "Conformance case names an operation the protocol lacks.",
        })
      }
      const implementation =
        input.provider.operations[conformanceCase.operation]
      if (!implementation) {
        return yield* conformanceFailure({
          protocolId: protocol.id,
          providerId,
          checkId: `${conformanceCase.operation}.implementation`,
          message: "Provider does not implement a conformance operation.",
        })
      }

      const request = yield* Effect.try({
        try: () => decodeWithSchema(operation.request, conformanceCase.input),
        catch: (error) =>
          protocolConformanceError({
            protocolId: protocol.id,
            providerId,
            checkId: `${conformanceCase.operation}.request_schema`,
            message: "Conformance request fixture failed protocol decoding.",
            details: { error: String(error) },
          }),
      })
      const rawResponse = yield* implementation(request).pipe(
        Effect.mapError((error) =>
          protocolConformanceError({
            protocolId: protocol.id,
            providerId,
            checkId: `${conformanceCase.operation}.dispatch`,
            message: "Provider operation failed during conformance dispatch.",
            details: { error: String(error) },
          }),
        ),
      )
      const response = yield* Effect.try({
        try: () => decodeWithSchema(operation.response, rawResponse),
        catch: (error) =>
          protocolConformanceError({
            protocolId: protocol.id,
            providerId,
            checkId: `${conformanceCase.operation}.response_schema`,
            message: "Provider response failed protocol decoding.",
            details: { error: String(error), response: rawResponse },
          }),
      })
      if (conformanceCase.assert) {
        yield* conformanceCase.assert(response, {
          protocol,
          providerId,
          operation: conformanceCase.operation,
          rawResponse,
        })
      }
      checks.push({
        id: `${conformanceCase.operation}.schema`,
        status: "passed",
        message: "Operation request and response decoded through the protocol.",
      })
    }

    return {
      protocolId: protocol.id,
      providerId,
      checks,
    }
  })
}
