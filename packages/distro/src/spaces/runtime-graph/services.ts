import type { RuntimeServiceStatusRecord } from "#outer/gateway/http/types"
import type { ProjectionData } from "#outer/spaces/services/space-projection-data"
import { type Effect, Context as EffectContext, Schema } from "effect"

import type {
  currentSpaceGraphSnapshot,
  currentSpaceRuntimeOverlay,
  makeSpaceProjectionQueries,
} from "#outer/spaces/services/space-projection-runtime"
import type { makeSpaceViewMaterializer } from "#outer/spaces/services/space-view-materializer"

const NonNegativeInteger = Schema.Number.check(
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(0),
)

const SpaceGraphRevisionSchema = Schema.Struct({
  revision: NonNegativeInteger,
})

const SpaceRuntimeOverlayRevisionSchema = Schema.Struct({
  revision: NonNegativeInteger,
})

export const SpaceGraphSnapshotSchema = Schema.Struct({
  personId: Schema.String,
  spaceSlug: Schema.String,
  graphRevision: SpaceGraphRevisionSchema,
  compiledAtMs: NonNegativeInteger,
  data: Schema.Unknown,
})

export const SpaceRuntimeOverlaySchema = Schema.Struct({
  personId: Schema.String,
  spaceSlug: Schema.String,
  overlayRevision: SpaceRuntimeOverlayRevisionSchema,
  capturedAtMs: NonNegativeInteger,
  runtimeSourceRevision: NonNegativeInteger,
  state: Schema.Unknown,
})

const materializedViewSchemaFields = {
  personId: Schema.String,
  spaceSlug: Schema.String,
  viewKind: Schema.String,
  graphRevision: SpaceGraphRevisionSchema,
  overlayRevision: SpaceRuntimeOverlayRevisionSchema,
  materializedAtMs: NonNegativeInteger,
  value: Schema.Unknown,
} as const

export const SpaceMaterializedViewSchema = Schema.Struct(
  materializedViewSchemaFields,
)

export type SpaceGraphSnapshot = Omit<
  Schema.Schema.Type<typeof SpaceGraphSnapshotSchema>,
  "data"
> & {
  readonly data: ProjectionData
}
export type SpaceRuntimeOverlay = Omit<
  Schema.Schema.Type<typeof SpaceRuntimeOverlaySchema>,
  "state"
> & {
  readonly state: {
    readonly activeThreadIdBySpace: ProjectionData["activeThreadIdBySpace"]
    readonly providerAuthRecords: ProjectionData["providerAuthRecords"]
    readonly serviceStatuses: ReadonlyArray<RuntimeServiceStatusRecord>
  }
}

export type SpaceMaterializedView<A> = Omit<
  Schema.Schema.Type<typeof SpaceMaterializedViewSchema>,
  "value"
> & {
  readonly value: A
}

export type SpaceGraphCompilerApi = {
  readonly compile: (
    input: Parameters<typeof currentSpaceGraphSnapshot>[0],
  ) => Effect.Effect<
    SpaceGraphSnapshot,
    Effect.Error<ReturnType<typeof currentSpaceGraphSnapshot>>
  >
}

export class SpaceGraphCompiler extends EffectContext.Service<
  SpaceGraphCompiler,
  SpaceGraphCompilerApi
>()("@outer/distro/SpaceGraphCompiler") {}

export type SpaceGraphSnapshotStoreApi = {
  readonly current: SpaceGraphCompilerApi["compile"]
}

export class SpaceGraphSnapshotStore extends EffectContext.Service<
  SpaceGraphSnapshotStore,
  SpaceGraphSnapshotStoreApi
>()("@outer/distro/SpaceGraphSnapshotStore") {}

type SpaceRuntimeOverlayServiceApi = {
  readonly current: typeof currentSpaceRuntimeOverlay
}

export class SpaceRuntimeOverlayService extends EffectContext.Service<
  SpaceRuntimeOverlayService,
  SpaceRuntimeOverlayServiceApi
>()("@outer/distro/SpaceRuntimeOverlayService") {}

type SpaceViewMaterializerApi = Effect.Success<typeof makeSpaceViewMaterializer>

export class SpaceViewMaterializer extends EffectContext.Service<
  SpaceViewMaterializer,
  SpaceViewMaterializerApi
>()("@outer/distro/SpaceViewMaterializer") {}

export type SpaceProjectionQueryServiceApi = Effect.Success<
  typeof makeSpaceProjectionQueries
>

export class SpaceProjectionQueryService extends EffectContext.Service<
  SpaceProjectionQueryService,
  SpaceProjectionQueryServiceApi
>()("@outer/distro/SpaceProjectionQueryService") {}
