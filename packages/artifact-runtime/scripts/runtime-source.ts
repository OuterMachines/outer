export function artifactRuntimeSource(): string {
  const built = Bun.spawnSync(
    [
      process.execPath,
      "build",
      Bun.resolveSync("#artifact-runtime/runtime-entry", import.meta.dir),
      "--target=browser",
      "--format=iife",
      "--production",
      "--conditions=development",
    ],
    {
      cwd: `${import.meta.dir}/..`,
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env, BUN_BE_BUN: "1" },
    },
  )
  if (built.exitCode !== 0)
    throw new Error(
      `The artifact runtime did not build: ${built.stderr.toString()}`,
    )
  return built.stdout.toString()
}
