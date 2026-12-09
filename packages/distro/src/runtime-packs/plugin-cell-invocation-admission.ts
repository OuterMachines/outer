import {
  RuntimePackAttemptBindingSchema,
  RuntimePackAttemptGrantProjectionListSchema,
  type RuntimePackAttemptBinding,
  type RuntimePackAttemptGrantProjection,
} from "@outer/gate/contracts/runtime-packs"
import { Effect, Schema } from "effect"

export type RuntimePackPluginCellAttemptAdmission = {
  readonly binding: RuntimePackAttemptBinding
  readonly grants: ReadonlyArray<RuntimePackAttemptGrantProjection>
}

export function admitRuntimePackPluginCellAttempt(input: {
  readonly binding?: RuntimePackAttemptBinding
  readonly grants?: ReadonlyArray<RuntimePackAttemptGrantProjection>
  readonly hasRedeemer: boolean
}) {
  return Effect.gen(function* () {
    if (
      input.binding === undefined &&
      input.grants === undefined &&
      !input.hasRedeemer
    )
      return undefined
    if (
      input.binding === undefined ||
      input.grants === undefined ||
      !input.hasRedeemer
    )
      return yield* Effect.fail(
        new Error(
          "Plugin-cell Invocation admission requires the committed binding, exact grants, and their redemption handler together.",
        ),
      )
    const binding = yield* Schema.decodeUnknownEffect(
      RuntimePackAttemptBindingSchema,
      { onExcessProperty: "error" },
    )(input.binding)
    const grants = yield* Schema.decodeUnknownEffect(
      RuntimePackAttemptGrantProjectionListSchema,
      { onExcessProperty: "error" },
    )(input.grants)
    if (
      JSON.stringify(grants.map((grant) => grant.grantRef)) !==
        JSON.stringify(binding.opaqueExecutionGrantIds) ||
      grants.some(
        (grant) =>
          grant.resolutionSetFingerprint !== binding.resolutionSetFingerprint,
      )
    )
      return yield* Effect.fail(
        new Error(
          "Plugin-cell grants do not match the committed Invocation resolution binding.",
        ),
      )
    return {
      binding,
      grants,
    } satisfies RuntimePackPluginCellAttemptAdmission
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof Error
        ? cause
        : new Error("Plugin-cell Invocation admission is malformed.", {
            cause,
          }),
    ),
  )
}
