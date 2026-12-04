import { Effect, Path } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"

export const resolveDevelopmentPlugin = (root: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const script = yield* path.fromFileUrl(
      new URL("prepare-development-plugin.ts", import.meta.url),
    )
    const env = yield* makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }).pipe(Effect.flatMap(projectHostProcessEnvironment))
    const output = yield* spawner.string(
      ChildProcess.make(
        "bun",
        ["--conditions=development", script, root, String(process.ppid)],
        {
          cwd: root,
          env,
          extendEnv: false,
          stdin: "ignore",
          stderr: "inherit",
        },
      ),
    )
    const artifactRoot = output.trim().split("\n").at(-1)?.trim()
    if (!artifactRoot || !path.isAbsolute(artifactRoot))
      return yield* Effect.fail(
        new Error(`Plugin compiler returned no artifact for ${root}.`),
      )
    return artifactRoot
  }).pipe(Effect.mapError((cause) => new Error(String(cause), { cause })))
