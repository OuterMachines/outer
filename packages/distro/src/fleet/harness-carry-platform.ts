import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect } from "effect"
import * as BunCrypto from "#outer/crypto/platform/bun-crypto"

export const platform = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  effect.pipe(
    Effect.provide(BunFileSystem.layer),
    Effect.provide(BunPath.layer),
    Effect.provide(BunCrypto.layer),
  )
