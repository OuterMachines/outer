import {
  type ConstellationHost,
  type PartitionIdentity,
  SurfaceRouteAdmissionSchema,
} from "@outer/constellation"
import {
  admitResidentSurface,
  makeReactDomSurfaceResidence,
  type ReactDomSurfaceResidence,
} from "@outer/constellation/react-dom"
import { Effect, Schema, type Scope } from "effect"

import { OuterClientRootSurface } from "#bootstrap-surfaces"
import {
  OuterClientRootSurfaceId,
  type OuterClientSpaceCatalog,
} from "#internal/client-root-contract"

/**
 * The client's one mounting path for the root Surface. It owns the residence
 * the root Surface lives in for the whole client lifetime and admits the root
 * Surface into it once per partition. The bootstrap tree hosts
 * `residence` through Constellation's residence host; admission, binding
 * custody, attachment reconciliation, and release stay with Constellation and
 * the partition.
 */
export interface OuterClientRootSurfaceResidence {
  readonly residence: ReactDomSurfaceResidence
  readonly admit: <PartitionError, Requirements>(options: {
    readonly host: ConstellationHost<PartitionError, Requirements>
    readonly partitionIdentity: PartitionIdentity
    readonly spaceCatalog: OuterClientSpaceCatalog
  }) => Effect.Effect<void, never, Scope.Scope>
}

const decodeRootSurfaceRoute = Schema.decodeUnknownSync(
  SurfaceRouteAdmissionSchema,
  { onExcessProperty: "error" },
)

export const makeOuterClientRootSurfaceResidence: Effect.Effect<
  OuterClientRootSurfaceResidence,
  never,
  Scope.Scope
> = Effect.gen(function* () {
  const residence = yield* makeReactDomSurfaceResidence()
  residence.container.setAttribute("data-outer-client-root-surface", "")
  return Object.freeze({
    residence,
    admit: (options) =>
      admitResidentSurface({
        host: options.host,
        route: decodeRootSurfaceRoute({
          partitionIdentity: options.partitionIdentity,
          definitionId: OuterClientRootSurfaceId,
          definitionVersion: OuterClientRootSurface.version,
          input: { version: 1, items: options.spaceCatalog },
          occurrenceKey: "AQ",
          rendererKey: { renderer: "react-dom", id: OuterClientRootSurfaceId },
          // The residence owns the attachment axis; the value here is the
          // attached-state target and is overridden by what the host reports.
          activity: {
            attachment: "attached",
            visibility: "visible",
            focus: "focused",
            application: "foreground",
          },
        }),
        residence,
      }).pipe(Effect.asVoid, Effect.orDie),
  } satisfies OuterClientRootSurfaceResidence)
})
