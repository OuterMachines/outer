import {
  runtimeExecutableInternalModePermission,
  type RuntimeExecutableAdmissionEnvelope,
} from "@outer/services/runtime-executable"
import { RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION } from "@outer/services/runtime-executable/types"
import { Effect } from "effect"
import * as Crypto from "@outer/utils/crypto"

export const invocationRuntimeAdmission = (input: {
  readonly parentExecutable: RuntimeExecutableAdmissionEnvelope["parentExecutable"]
  readonly artifactContentAddress: RuntimeExecutableAdmissionEnvelope["artifactContentAddress"]
  readonly authority: RuntimeExecutableAdmissionEnvelope["authority"]
  readonly scope: string
}) =>
  Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const admission: RuntimeExecutableAdmissionEnvelope = {
      schemaVersion: RUNTIME_EXECUTABLE_ADMISSION_SCHEMA_VERSION,
      protocolVersion: "1.0.0",
      mode: "invocation-runtime",
      parentExecutable: input.parentExecutable,
      artifactContentAddress: input.artifactContentAddress,
      authority: input.authority,
      grant: {
        grantId: input.scope,
        permissions: [
          runtimeExecutableInternalModePermission("invocation-runtime"),
        ],
        reaches: [
          { kind: "artifact", contentAddress: input.artifactContentAddress },
        ],
      },
      transport: {
        kind: "inherited-authenticated-pipe",
        controlDescriptor: 3,
        inputDescriptor: 0,
        outputDescriptor: 1,
        errorDescriptor: 2,
      },
      cancellation: { cancellationId: input.scope, deadlineEpochMs: null },
      hostAuthentication: {
        nonce: yield* crypto.randomUUIDv4,
        oneTimeToken: yield* crypto.randomUUIDv4,
      },
      execution: { kind: "builtin", environment: {} },
    }
    return admission
  })
