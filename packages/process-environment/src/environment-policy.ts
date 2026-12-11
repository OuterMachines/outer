import { Data } from "effect"

export class RuntimeExecutableEnvironmentError extends Data.TaggedError(
  "RuntimeExecutableEnvironmentError",
)<{
  readonly code: "invalid_environment"
  readonly message: string
}> {}

export const FORBIDDEN_ENVIRONMENT_NAME =
  /(?:^|_)(?:AUTH|CREDENTIAL|KEY|PASSWORD|SECRET|TOKEN)(?:_|$)/iu
export const FORBIDDEN_RUNTIME_ENVIRONMENT_NAMES = new Set([
  "OUTER_RUNTIME_EXECUTABLE",
  "BUN_BE_BUN",
  "BUN_INSTALL",
  "BUN_OPTIONS",
  "DYLD_INSERT_LIBRARIES",
  "DYLD_LIBRARY_PATH",
  "LD_LIBRARY_PATH",
  "LD_PRELOAD",
  "NODE",
  "NODE_OPTIONS",
  "NODE_PATH",
])
