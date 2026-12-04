import type { ProcessorToolDefinition } from "@outer/processor"

import type { AttemptToolDefinition } from "../../host/invocation-session.js"
import type { ServiceExecutionContext } from "./context.js"
import type { RunnerHookRegistrationMap } from "./hook-definitions.js"

export interface LoadedService {
  id: string
  description: string
  enabledByDefault: boolean
  registerHooks?: (
    context: ServiceExecutionContext,
  ) => RunnerHookRegistrationMap[]
}

export type RunnerRegisteredTool =
  | ProcessorToolDefinition
  | AttemptToolDefinition
