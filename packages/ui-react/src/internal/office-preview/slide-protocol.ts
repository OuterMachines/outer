// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type {
  VectorBitmap,
  VectorRequest,
} from "#internal/office-preview/vector-pictures"
import type { Method } from "#internal/office-preview/worker-rpc"

export type SlideSummary = {
  /** In CSS pixels. */
  readonly width: number
  readonly height: number
  readonly hidden: boolean
  readonly notes: string | undefined
}

export type SlideTarget = {
  readonly kind:
    | "text"
    | "picture"
    | "table"
    | "chart"
    | "shape"
    | "placeholder"
  readonly name: string
  readonly left: number
  readonly top: number
  readonly width: number
  readonly height: number
}

export type SlidePainted =
  | {
      readonly kind: "painted"
      readonly bitmap: ImageBitmap
      readonly vectors: ReadonlyArray<VectorRequest>
    }
  | { readonly kind: "failed" }
  | { readonly kind: "cancelled" }

export type SlideMethods = {
  readonly open: Method<
    { readonly bytes: ArrayBuffer },
    ReadonlyArray<SlideSummary>
  >
  readonly paint: Method<
    { readonly index: number; readonly density: number },
    SlidePainted
  >
  readonly vectors: Method<ReadonlyArray<VectorBitmap>, void>
  readonly targets: Method<
    { readonly index: number },
    ReadonlyArray<SlideTarget>
  >
}
