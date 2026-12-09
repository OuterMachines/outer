import { Context as EffectContext } from "effect"
import type { GatewayRuntimePlan } from "../types.js"

export class GatewayRuntimePlanContext extends EffectContext.Service<
  GatewayRuntimePlanContext,
  GatewayRuntimePlan
>()("@outer/gate/GatewayRuntimePlanContext") {}
