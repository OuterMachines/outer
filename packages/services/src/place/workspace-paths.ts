import { Effect, Schema } from "effect"
import type { WorkspaceHostBinding } from "#services/sandbox/workspace-provider"
import {
  PlaceWorkspacePathBindingsSchema,
  placeError,
} from "#services/place/service"

export const validateExecutionWorkspacePaths = (input: {
  readonly hostBinding: WorkspaceHostBinding
  readonly bindings: typeof PlaceWorkspacePathBindingsSchema.Type
}) =>
  Effect.gen(function* () {
    const bindings = yield* Schema.decodeUnknownEffect(
      PlaceWorkspacePathBindingsSchema,
      { onExcessProperty: "error" },
    )(input.bindings)
    const sources = new Set(bindings.map((binding) => binding.from))
    const targets = new Set(bindings.map((binding) => binding.to))
    if (
      sources.size !== bindings.length ||
      targets.size !== bindings.length ||
      bindings.some(
        (binding) =>
          !input.hostBinding.mounts.some(
            (mount) => mount.hostPath === binding.from,
          ) ||
          !binding.to.startsWith("/") ||
          binding.to.includes("\\") ||
          binding.to.includes("\0") ||
          binding.to
            .slice(1)
            .split("/")
            .some((part) => part === "" || part === "." || part === "..") ||
          input.hostBinding.mounts.some(
            (mount) =>
              binding.to === mount.hostPath ||
              binding.to.startsWith(`${mount.hostPath}/`),
          ),
      )
    )
      return yield* Effect.fail(
        placeError({
          code: "validation_failed",
          message:
            "Place workspace paths do not preserve the exact admitted mount identities.",
        }),
      )
    return bindings
  }).pipe(
    Effect.mapError((cause) =>
      placeError({
        code: "validation_failed",
        message: "Place workspace path validation failed.",
        cause,
      }),
    ),
  )
