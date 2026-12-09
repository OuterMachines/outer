import { workspaceInstallRequirement } from "#outer-workspace-install"
import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../", import.meta.url))
const desktop = process.argv[2] === "desktop" || process.argv[2] === "rebuild"

async function runBun(args) {
  const child = Bun.spawn([process.execPath, ...args], {
    cwd: repoRoot,
    stdin: "inherit",
    stdout: "inherit",
    stderr: "inherit",
  })
  const onInterrupt = () => child.kill("SIGINT")
  const onTerminate = () => child.kill("SIGTERM")
  process.on("SIGINT", onInterrupt)
  process.on("SIGTERM", onTerminate)
  try {
    return await child.exited
  } finally {
    process.off("SIGINT", onInterrupt)
    process.off("SIGTERM", onTerminate)
  }
}

try {
  const requirement = await workspaceInstallRequirement(desktop)
  if (requirement) {
    const installCommand = `bun ${requirement.args.map((arg) => arg.replaceAll("*", "'*'")).join(" ")}`
    console.log(
      `[dev-workspace] ${requirement.reason}; running ${installCommand}`,
    )
    if ((await runBun(requirement.args)) !== 0) {
      console.error(
        `Workspace installation failed; run ${installCommand} to inspect the failure`,
      )
      process.exit(1)
    }
    if (await workspaceInstallRequirement(desktop)) {
      console.error(
        `Workspace dependencies remain stale after installation; run ${installCommand}`,
      )
      process.exit(1)
    }
  }
} catch (error) {
  console.error(
    error instanceof Error && error.message.includes("; run ")
      ? error.message
      : "Cannot verify workspace dependencies; run bun install --frozen-lockfile",
  )
  process.exit(1)
}

process.exit(
  await runBun([
    "--conditions=development",
    fileURLToPath(new URL("dev-workspace.ts", import.meta.url)),
    ...process.argv.slice(2),
  ]),
)
