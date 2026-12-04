import { Layer } from "effect"

export function isolatedRuntimeLayer<A, E, R>(layer: Layer.Layer<A, E, R>) {
  return Layer.suspend(() => Layer.fresh(layer))
}
