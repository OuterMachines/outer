import { Layer } from "effect"

export function sharedRuntimeLayer<A, E, R>(layer: Layer.Layer<A, E, R>) {
  return Layer.suspend(() => layer)
}
