import { fileURLToPath } from "node:url"

const repoRoot = fileURLToPath(new URL("../", import.meta.url))
const receiptPath = `${repoRoot}node_modules/.outer-install.json`

export async function workspaceInstallFingerprint() {
  const root = await Bun.file(`${repoRoot}package.json`).json()
  const manifests = new Set(["package.json"])
  for (const workspace of root.workspaces.packages) {
    for await (const file of new Bun.Glob(`${workspace}/package.json`).scan({
      cwd: repoRoot,
      onlyFiles: true,
    })) {
      manifests.add(file)
    }
  }
  const files = [...manifests, "bun.lock"].sort()
  const hasher = new Bun.CryptoHasher("sha256")
  hasher.update(Bun.version)
  for (const file of files) {
    hasher.update(file)
    hasher.update(await Bun.file(`${repoRoot}${file}`).arrayBuffer())
  }
  return hasher.digest("hex")
}

export async function workspaceInstallRequirement() {
  const fingerprint = await workspaceInstallFingerprint()
  const receipt = Bun.file(receiptPath)
  let installed = null
  if (await receipt.exists()) {
    try {
      installed = await receipt.json()
    } catch {
      installed = null
    }
  }
  return installed?.fingerprint !== fingerprint
    ? {
        reason: "Workspace dependencies need installation",
        args: ["install", "--frozen-lockfile"],
      }
    : null
}

if (import.meta.main) {
  await Bun.write(
    receiptPath,
    JSON.stringify({
      fingerprint: await workspaceInstallFingerprint(),
    }),
  )
}
