import type { Effect, Scope } from "effect"

import type {
  ConstellationHost,
  ConstellationPartitionProducer,
} from "#contracts/application"
import type { SurfaceCatalog } from "#contracts/surface-admission"
import type { ProductReadFamilyCatalog } from "#contracts/product-read-family"
import { makeApplicationRuntime } from "#internal/application-runtime"

export const makeConstellationHost: <
  Services,
  PartitionError,
  Requirements,
>(options: {
  readonly catalog: SurfaceCatalog
  readonly readFamilies: ProductReadFamilyCatalog
  readonly partitionProducer: ConstellationPartitionProducer<
    Services,
    PartitionError,
    Requirements
  >
}) => Effect.Effect<
  ConstellationHost<PartitionError, Requirements>,
  never,
  Scope.Scope
> = makeApplicationRuntime
