import { Effect, FileSystem, Path } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"
import {
  makeHostProcessEnvironment,
  projectHostProcessEnvironment,
} from "@outer/process-environment/host"
import * as BunServices from "@outer/utils/bun-services"
import {
  VM_NETWORK_GO_TOOLCHAIN,
  VM_NETWORK_PROGRAM,
  VM_NETWORK_TARGETS,
  vmNetworkBuildFolder,
} from "#vm-network/program"

const build = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const root = path.resolve(import.meta.dir, "..")
  const native = path.join(root, "native")
  const files = (yield* fs.readDirectory(native))
    .filter(
      (name) =>
        (name.endsWith(".go") && !name.endsWith("_test.go")) ||
        name === "go.mod" ||
        name === "go.sum",
    )
    .sort()
  const inputs = yield* Effect.forEach(files, (name) =>
    fs.readFileString(path.join(native, name)),
  )
  const environment = yield* makeHostProcessEnvironment({
    purpose: "artifact_builder",
    managedPlatform: process.env,
  }).pipe(Effect.flatMap(projectHostProcessEnvironment))
  const stamp = JSON.stringify({
    toolchain: VM_NETWORK_GO_TOOLCHAIN,
    files,
    inputs,
  })
  for (const target of VM_NETWORK_TARGETS) {
    const folder = yield* vmNetworkBuildFolder(root, target)
    yield* fs.makeDirectory(folder, { recursive: true })
    const executable = path.join(folder, VM_NETWORK_PROGRAM)
    const receipt = path.join(folder, "build.json")
    const cached =
      (yield* fs.exists(executable)) &&
      (yield* fs.exists(receipt)) &&
      (yield* fs.readFileString(receipt)) === stamp
    if (cached) continue
    const code = yield* spawner.exitCode(
      ChildProcess.make(
        "go",
        [
          "build",
          "-trimpath",
          "-buildvcs=false",
          "-ldflags=-s -w",
          "-o",
          `${executable}.partial`,
          ".",
        ],
        {
          cwd: native,
          env: {
            ...environment,
            GOOS: target.platform,
            GOARCH: target.goArchitecture,
            CGO_ENABLED: "0",
            GOTOOLCHAIN: VM_NETWORK_GO_TOOLCHAIN,
          },
          extendEnv: false,
          stdin: "ignore",
          stdout: "ignore",
          stderr: "inherit",
        },
      ),
    )
    if (code !== 0)
      yield* Effect.fail(
        new Error(
          `Building ${VM_NETWORK_PROGRAM} failed for ${target.platform}-${target.architecture}.`,
        ),
      )
    yield* fs.rename(`${executable}.partial`, executable)
    yield* fs.chmod(executable, 0o755)
    yield* fs.writeFileString(receipt, stamp)
  }
})

Effect.runPromise(build.pipe(Effect.provide(BunServices.layer))).catch(
  (error: Error) => {
    process.stderr.write(`${error.message}\n`)
    process.exitCode = 1
  },
)
