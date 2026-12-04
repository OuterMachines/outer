import * as NodeCrypto from "@outer/utils/node-crypto"
import { Layer } from "effect"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"

export {
  StreamingHash,
  type Sha256Hasher,
} from "@outer/services/streaming-hash"

export const layer = Layer.merge(NodeCrypto.layer, nodeStreamingHashLayer)
