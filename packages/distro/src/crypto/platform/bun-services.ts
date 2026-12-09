import * as BunServices from "@outer/utils/bun-services"
import { Layer } from "effect"
import { nodeStreamingHashLayer } from "@outer/services/streaming-hash"

export const layer = Layer.merge(BunServices.layer, nodeStreamingHashLayer)
