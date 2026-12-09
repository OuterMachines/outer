import * as Clock from "effect/Clock"
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as EffectContext from "effect/Context"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import {
  decodeRuntimeExecutableAdmission,
  type RuntimeExecutableAdmissionEnvelope,
  type RuntimeExecutableIdentity,
  type RuntimeExecutableInternalMode,
} from "./types.js"

export class RuntimeExecutableAdmissionError extends Data.TaggedError(
  "RuntimeExecutableAdmissionError",
)<{
  readonly code:
    | "malformed_admission"
    | "mode_mismatch"
    | "transport_mismatch"
    | "release_mismatch"
    | "artifact_mismatch"
    | "runtime_root_mismatch"
    | "grant_mismatch"
    | "execution_mismatch"
    | "expired_admission"
  readonly message: string
}> {}

export type RuntimeExecutableAdmissionExpectation = {
  readonly mode: RuntimeExecutableInternalMode
  readonly controlDescriptor?: number
  readonly parentExecutable: RuntimeExecutableIdentity
  readonly artifactContentAddress?: string
  readonly acceptedArtifactContentAddresses?: ReadonlySet<string>
  readonly requiredPermissions?: ReadonlySet<string>
  readonly acceptedRuntimeRootAddresses?: ReadonlySet<string>
}

export type RuntimeExecutableAdmissionInput = Schema.Schema.Type<
  typeof Schema.Unknown
>

export type RuntimeExecutableAdmissionGuardApi = {
  readonly admit: (
    input: RuntimeExecutableAdmissionInput,
    expectation: RuntimeExecutableAdmissionExpectation,
  ) => Effect.Effect<
    RuntimeExecutableAdmissionEnvelope,
    RuntimeExecutableAdmissionError
  >
}

export class RuntimeExecutableAdmissionGuard extends EffectContext.Service<
  RuntimeExecutableAdmissionGuard,
  RuntimeExecutableAdmissionGuardApi
>()("@outer/RuntimeExecutableAdmissionGuard") {}

function sameExecutableIdentity(
  left: RuntimeExecutableIdentity,
  right: RuntimeExecutableIdentity,
) {
  return (
    left.releaseVersion === right.releaseVersion &&
    left.sourceRevision === right.sourceRevision &&
    left.platform === right.platform &&
    left.architecture === right.architecture &&
    left.compatibilityTier === right.compatibilityTier &&
    left.bunVersion === right.bunVersion &&
    left.gatewayContractVersion === right.gatewayContractVersion &&
    left.pluginRuntimeProtocolVersion === right.pluginRuntimeProtocolVersion &&
    left.webShellSha256 === right.webShellSha256 &&
    left.sha256 === right.sha256
  )
}

const forbiddenDescriptorEnvironmentNames = new Set([
  "OUTER_RUNTIME_EXECUTABLE",
  "BUN_BE_BUN",
  "BUN_INSTALL",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "NODE",
  "NODE_OPTIONS",
  "NODE_PATH",
  "PATH",
])

export const runtimeExecutableAdmissionGuardLayer = Layer.succeed(
  RuntimeExecutableAdmissionGuard,
  RuntimeExecutableAdmissionGuard.of({
    admit: (input, expectation) =>
      Effect.gen(function* () {
        const envelope = yield* decodeRuntimeExecutableAdmission(input).pipe(
          Effect.mapError(
            (cause) =>
              new RuntimeExecutableAdmissionError({
                code: "malformed_admission",
                message: `Internal runtime admission is malformed: ${String(cause)}`,
              }),
          ),
        )
        if (envelope.mode !== expectation.mode) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "mode_mismatch",
              message: `Internal runtime mode ${envelope.mode} does not match admitted mode ${expectation.mode}.`,
            }),
          )
        }
        if (
          (expectation.controlDescriptor !== undefined &&
            envelope.transport.controlDescriptor !==
              expectation.controlDescriptor) ||
          envelope.transport.inputDescriptor !== 0 ||
          envelope.transport.outputDescriptor !== 1 ||
          envelope.transport.errorDescriptor !== 2
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "transport_mismatch",
              message:
                "Internal runtime admission transport does not match the inherited control and stdio descriptor contract.",
            }),
          )
        }
        if (
          !sameExecutableIdentity(
            envelope.parentExecutable,
            expectation.parentExecutable,
          )
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "release_mismatch",
              message:
                "Internal runtime admission belongs to a foreign executable release.",
            }),
          )
        }
        if (
          expectation.artifactContentAddress &&
          envelope.artifactContentAddress !==
            expectation.artifactContentAddress &&
          !expectation.acceptedArtifactContentAddresses?.has(
            envelope.artifactContentAddress,
          )
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "artifact_mismatch",
              message:
                "Internal runtime admission belongs to a foreign artifact.",
            }),
          )
        }
        const grantsExecutableArtifact = envelope.grant.reaches.some(
          (resource) =>
            (resource.kind === "artifact" &&
              resource.contentAddress === envelope.artifactContentAddress) ||
            (resource.kind === "execution-image" &&
              resource.imageFingerprint === envelope.artifactContentAddress),
        )
        if (!grantsExecutableArtifact) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "grant_mismatch",
              message:
                "Internal runtime admission does not grant its executable artifact.",
            }),
          )
        }
        for (const permission of expectation.requiredPermissions ?? []) {
          if (envelope.grant.permissions.includes(permission)) continue
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "grant_mismatch",
              message: `Internal runtime admission is missing required permission ${permission}.`,
            }),
          )
        }
        const builtinModes = new Set<RuntimeExecutableInternalMode>([
          "invocation-runtime",
          "local-computer",
          "sandbox-bridge",
          "plugin-host",
        ])
        const execution = envelope.execution
        if (
          (execution.kind === "builtin") !==
          builtinModes.has(envelope.mode)
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "execution_mismatch",
              message:
                "Internal runtime admission execution does not match its named mode.",
            }),
          )
        }
        if (
          execution.kind === "module" &&
          !envelope.grant.reaches.some(
            (resource) =>
              resource.kind === "artifact" &&
              resource.contentAddress === execution.moduleContentAddress,
          )
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "grant_mismatch",
              message:
                "Internal runtime admission does not grant its executable module.",
            }),
          )
        }
        if (
          Object.keys(execution.environment).some((name) =>
            forbiddenDescriptorEnvironmentNames.has(name),
          )
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "execution_mismatch",
              message:
                "Internal runtime admission attempts environment-based runtime substitution.",
            }),
          )
        }
        for (const resource of envelope.grant.reaches) {
          if (
            resource.kind === "runtime-pack" &&
            expectation.acceptedRuntimeRootAddresses !== undefined &&
            !expectation.acceptedRuntimeRootAddresses.has(
              resource.runtimeRootAddress,
            )
          ) {
            return yield* Effect.fail(
              new RuntimeExecutableAdmissionError({
                code: "runtime_root_mismatch",
                message:
                  "Internal runtime admission references a foreign runtime root.",
              }),
            )
          }
        }
        const now = yield* Clock.currentTimeMillis
        if (
          envelope.cancellation.deadlineEpochMs !== null &&
          envelope.cancellation.deadlineEpochMs <= now
        ) {
          return yield* Effect.fail(
            new RuntimeExecutableAdmissionError({
              code: "expired_admission",
              message: "Internal runtime admission deadline has expired.",
            }),
          )
        }
        return envelope
      }),
  }),
)
