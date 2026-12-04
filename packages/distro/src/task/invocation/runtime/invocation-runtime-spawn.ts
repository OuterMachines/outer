import {
  type RuntimeExecutableApi,
  RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES,
} from "@outer/services/runtime-executable"
import { Effect } from "effect"
import type { Path as EffectPath } from "effect/Path"

function resolveInvocationRuntimePackageDir(input: {
  readonly path: EffectPath
  readonly currentFile: string
  readonly workspacePackageExists: boolean
}): string {
  const workspaceCandidate = resolveWorkspaceInvocationRuntimePackageDir(input)
  if (input.workspacePackageExists) {
    return workspaceCandidate
  }

  return input.path.resolve(process.cwd(), "packages", "invocation-runtime")
}

export function resolveWorkspaceInvocationRuntimePackageDir(input: {
  readonly path: EffectPath
  readonly currentFile: string
}): string {
  let currentDir = input.path.dirname(input.currentFile)
  for (let depth = 0; depth < 16; depth += 1) {
    const parent = input.path.dirname(currentDir)
    if (
      input.path.basename(currentDir) === "distro" &&
      input.path.basename(parent) === "packages"
    ) {
      return input.path.resolve(parent, "invocation-runtime")
    }
    if (parent === currentDir) break
    currentDir = parent
  }
  return input.path.resolve(process.cwd(), "packages", "invocation-runtime")
}

export function resolveInvocationRuntimeSpawnSpec(input: {
  readonly runtimeExecutable: RuntimeExecutableApi
  readonly path: EffectPath
  readonly currentFile: string
  readonly workspacePackageExists: boolean
}) {
  const packageDir = resolveInvocationRuntimePackageDir(input)
  return Effect.gen(function* () {
    const environmentProjection =
      yield* input.runtimeExecutable.environmentProjection("isolated_cell")
    return yield* input.runtimeExecutable.internalLaunchPlan(
      "invocation-runtime",
      RUNTIME_EXECUTABLE_HOST_ARTIFACT_ADDRESSES["invocation-runtime"],
      { cwd: packageDir, environmentProjection },
    )
  })
}
