import * as EffectContext from "effect/Context"

import type {
  ExecutionSurfacePrepareInput,
  ExecutionSurfacePrepareResult,
} from "./types.js"

export interface RuntimeExecutionSurfaceServiceApi {
  readonly prepareRun: (
    input: ExecutionSurfacePrepareInput,
  ) => Promise<ExecutionSurfacePrepareResult>
}

export class RuntimeExecutionSurfaceService extends EffectContext.Service<
  RuntimeExecutionSurfaceService,
  RuntimeExecutionSurfaceServiceApi
>()("@outer/RuntimeExecutionSurfaceService") {}
