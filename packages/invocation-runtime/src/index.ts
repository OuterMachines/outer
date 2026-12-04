/**
 * Outer invocation runtime bootstrap.
 */

import {
  RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT,
  RUNTIME_EXECUTABLE_SERVES_PLACE_FILES,
} from "@outer/services/runtime-executable/types"

export {}

try {
  const runner =
    process.env[RUNTIME_EXECUTABLE_SERVES_ENVIRONMENT] ===
    RUNTIME_EXECUTABLE_SERVES_PLACE_FILES
      ? await import("#runner-place-worker")
      : await import("#runner-bootstrap")
  await runner.main()
} catch (err) {
  console.error(
    `[invocation-runtime] Fatal runtime error outside main: ${
      err instanceof Error ? err.stack || err.message : String(err)
    }`,
  )
  process.exitCode = 1
}
