import { SubstrateLeaseService } from "@outer/gate/substrate"
import { Config, Effect, Option, Path, Schema } from "effect"
import type { Path as EffectPath } from "effect/Path"

export const OuterRuntimeRootLocationSchema = Schema.Struct({
  substrateRoot: Schema.String.check(Schema.isMinLength(1)),
})

export type OuterRuntimeRootLocation = Schema.Schema.Type<
  typeof OuterRuntimeRootLocationSchema
>

export function outerRuntimeRoots(
  path: EffectPath,
  rawLocation?: OuterRuntimeRootLocation,
) {
  const location =
    rawLocation === undefined
      ? undefined
      : Schema.decodeUnknownSync(OuterRuntimeRootLocationSchema)(rawLocation, {
          onExcessProperty: "error",
        })
  const root = path.resolve(
    location?.substrateRoot ??
      (process.env.OUTER_RUNTIME_ROOT?.trim() ||
        (process.env.OUTER_GATEWAY_SQLITE_PATH
          ? `${process.env.OUTER_GATEWAY_SQLITE_PATH}.runtime`
          : path.join(process.cwd(), ".outer"))),
  )
  return {
    root,
    dataRoot: path.resolve(
      process.env.OUTER_SHARED_DATA_DIR?.trim() || path.join(root, "data"),
    ),
    storeRoot: path.resolve(
      process.env.OUTER_SHARED_STORE_DIR?.trim() || path.join(root, "store"),
    ),
    workspacesRoot: path.resolve(
      process.env.OUTER_SHARED_WORKSPACES_DIR?.trim() ||
        path.join(root, "workspaces"),
    ),
  }
}

export const RUNTIME_PACK_STORE_FOLDER = "runtime-packs"

export function runtimePackStoreRoot(path: EffectPath) {
  return path.join(outerRuntimeRoots(path).dataRoot, RUNTIME_PACK_STORE_FOLDER)
}

export function runtimePackContentRoot(path: EffectPath, storeRoot: string) {
  return path.join(storeRoot, "cas", "sha256")
}

export const resolveOuterRuntimeRoots = Effect.gen(function* () {
  const path = yield* Path.Path
  const lease = yield* Effect.serviceOption(SubstrateLeaseService)
  const configured = yield* Effect.all({
    runtimeRoot: Config.String("OUTER_RUNTIME_ROOT").pipe(
      Config.withDefault(""),
    ),
    databasePath: Config.String("OUTER_GATEWAY_SQLITE_PATH").pipe(
      Config.withDefault(""),
    ),
    dataRoot: Config.String("OUTER_SHARED_DATA_DIR").pipe(
      Config.withDefault(""),
    ),
    storeRoot: Config.String("OUTER_SHARED_STORE_DIR").pipe(
      Config.withDefault(""),
    ),
    workspacesRoot: Config.String("OUTER_SHARED_WORKSPACES_DIR").pipe(
      Config.withDefault(""),
    ),
  })
  const hold = Option.getOrUndefined(lease)?.hold
  const root = path.resolve(
    hold?.substrateRoot ??
      (configured.runtimeRoot.trim() ||
        (configured.databasePath.trim()
          ? `${configured.databasePath.trim()}.runtime`
          : path.join(process.cwd(), ".outer"))),
  )
  return {
    root,
    dataRoot: path.resolve(
      hold?.identityRoot ??
        (configured.dataRoot.trim() || path.join(root, "data")),
    ),
    storeRoot: path.resolve(
      configured.storeRoot.trim() || path.join(root, "store"),
    ),
    workspacesRoot: path.resolve(
      configured.workspacesRoot.trim() || path.join(root, "workspaces"),
    ),
  }
})
