import type { Effect } from "effect"
import * as EffectContext from "effect/Context"
import type {
  ResourceMeterDebit,
  ResourceMeterError,
  ResourceMeterRollup,
  ResourceMeterRollupScope,
  ResourceUsageProjectionRequest,
} from "./types.js"

export interface ResourceMeterServiceApi {
  readonly debit: (
    input: ResourceMeterDebit,
  ) => Effect.Effect<ResourceMeterDebit, ResourceMeterError>
  /**
   * `projection` is optional and costs nothing when omitted: a caller that only
   * needs totals reads the same rollup it read before the Usage projection
   * existed, and never pays for the grouping join or the bucket walk.
   */
  readonly rollup: (input: {
    scope: ResourceMeterRollupScope
    projection?: ResourceUsageProjectionRequest
  }) => Effect.Effect<ResourceMeterRollup, ResourceMeterError>
}

export class ResourceMeterService extends EffectContext.Service<
  ResourceMeterService,
  ResourceMeterServiceApi
>()("@outer/services/ResourceMeterService") {}
