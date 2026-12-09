import * as EffectBunServices from "@effect/platform-bun/BunServices"
import type { Crypto } from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { Layer } from "effect"

export type BunServices = EffectBunServices.BunServices | Crypto

export const layer: Layer.Layer<BunServices> = Layer.merge(
  EffectBunServices.layer,
  NodeCrypto.layer,
)
