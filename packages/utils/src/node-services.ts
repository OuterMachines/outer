import * as EffectNodeServices from "@effect/platform-node/NodeServices"
import type { Crypto } from "@outer/utils/crypto"
import * as NodeCrypto from "@outer/utils/node-crypto"
import { Layer } from "effect"

export type NodeServices = EffectNodeServices.NodeServices | Crypto

export const layer: Layer.Layer<NodeServices> = Layer.merge(
  EffectNodeServices.layer,
  NodeCrypto.layer,
)
