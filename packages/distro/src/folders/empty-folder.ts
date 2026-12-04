import { Effect } from "effect"
import { rmdir } from "node:fs/promises"

export function removeFolderIfEmpty(absolute: string) {
  return Effect.tryPromise({
    try: () => rmdir(absolute),
    catch: (cause) => cause,
  }).pipe(
    Effect.as(true),
    Effect.catchIf(
      (cause) =>
        cause instanceof Error &&
        "code" in cause &&
        (cause.code === "ENOTEMPTY" ||
          cause.code === "EEXIST" ||
          cause.code === "ENOENT"),
      () => Effect.succeed(false),
    ),
  )
}
