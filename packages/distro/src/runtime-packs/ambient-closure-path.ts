import type { RuntimePackAmbientClosureRequirement } from "@outer/services/runtime-executable"
import { Data, Effect } from "effect"
import { FileSystem } from "effect/FileSystem"
import { Path } from "effect/Path"

export class RuntimePackAmbientClosurePathError extends Data.TaggedError(
  "RuntimePackAmbientClosurePathError",
)<{
  readonly code: "unsafe" | "missing"
  readonly message: string
  readonly cause?: unknown
}> {}

export function resolveRuntimePackAmbientClosurePath(input: {
  readonly source: Extract<
    RuntimePackAmbientClosureRequirement["source"],
    { readonly kind: "command-output" }
  >
  readonly commandOutput: string
  readonly allowedRoots: ReadonlyArray<string>
}) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem
    const path = yield* Path
    const match = new RegExp(input.source.outputPattern, "u").exec(
      input.commandOutput,
    )
    const outputPath = match?.groups?.path ?? match?.[1]
    if (
      !outputPath ||
      !path.isAbsolute(outputPath) ||
      outputPath.includes("\0")
    )
      return yield* Effect.fail(
        new RuntimePackAmbientClosurePathError({
          code: "unsafe",
          message: "Ambient closure command did not name an absolute path.",
        }),
      )
    const roots = yield* Effect.forEach(input.allowedRoots, (root) =>
      fs.realPath(root),
    )
    const contained = (candidate: string) =>
      roots.some(
        (root) =>
          candidate === root || candidate.startsWith(`${root}${path.sep}`),
      )
    const anchorLinked = yield* Effect.match(fs.readLink(outputPath), {
      onFailure: () => false,
      onSuccess: () => true,
    })
    if (anchorLinked)
      return yield* Effect.fail(
        new RuntimePackAmbientClosurePathError({
          code: "unsafe",
          message: "Ambient closure command may not name a symbolic link.",
        }),
      )
    const anchor = yield* fs.realPath(outputPath)
    if (!contained(anchor))
      return yield* Effect.fail(
        new RuntimePackAmbientClosurePathError({
          code: "unsafe",
          message: "Ambient closure command escaped selected-computer roots.",
        }),
      )
    let projected = anchor
    if (input.source.pathProjection) {
      for (
        let level = 0;
        level < input.source.pathProjection.parentLevels;
        level++
      ) {
        const parent = path.dirname(projected)
        if (parent === projected)
          return yield* Effect.fail(
            new RuntimePackAmbientClosurePathError({
              code: "unsafe",
              message:
                "Ambient closure projection exceeded its installation ancestry.",
            }),
          )
        projected = parent
      }
      projected = path.join(projected, input.source.pathProjection.relativePath)
    }
    const linked = yield* Effect.match(fs.readLink(projected), {
      onFailure: () => false,
      onSuccess: () => true,
    })
    if (linked)
      return yield* Effect.fail(
        new RuntimePackAmbientClosurePathError({
          code: "unsafe",
          message: "Ambient closure projection may not name a symbolic link.",
        }),
      )
    const canonical = yield* fs.realPath(projected)
    if (!contained(canonical))
      return yield* Effect.fail(
        new RuntimePackAmbientClosurePathError({
          code: "unsafe",
          message:
            "Ambient closure projection escaped selected-computer roots.",
        }),
      )
    return canonical
  }).pipe(
    Effect.mapError((cause) =>
      cause instanceof RuntimePackAmbientClosurePathError
        ? cause
        : new RuntimePackAmbientClosurePathError({
            code: "missing",
            message: "Ambient closure command path is unavailable.",
            cause,
          }),
    ),
  )
}
