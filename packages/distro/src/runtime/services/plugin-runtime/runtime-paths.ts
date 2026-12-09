import type { Path as EffectPath } from "effect/Path"
import { Effect } from "effect"
import { durableIdentityPathSegment } from "#outer/crypto/hash"

export { outerRuntimeRoots } from "#outer/runtime/storage-roots"

export function durableRuntimePathSegment(value: string, kind: string) {
  return durableIdentityPathSegment(kind, `outer.runtime-plugin-path.${kind}`, [
    value,
  ])
}

export function pluginStoragePaths(input: {
  readonly path: EffectPath
  readonly dataRoot: string
  readonly personId: string
  readonly pluginId: string
}) {
  return Effect.gen(function* () {
    const pluginSegment = yield* durableRuntimePathSegment(
      input.pluginId,
      "plugin",
    )
    const userSegment = yield* durableRuntimePathSegment(input.personId, "user")
    return {
      serviceDataDir: input.path.resolve(
        input.dataRoot,
        "plugins",
        pluginSegment,
      ),
      userDataDir: input.path.resolve(
        input.dataRoot,
        "users",
        userSegment,
        "plugins",
        pluginSegment,
      ),
    }
  })
}
