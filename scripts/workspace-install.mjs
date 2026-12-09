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

export async function workspaceInstallRequirement(desktop) {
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
  let missingNativePackages = false
  if (desktop) {
    const root = await Bun.file(`${repoRoot}package.json`).json()
    const version = root.workspaces.catalog["@opentui/core"]
    const nativePackages = new Bun.Glob(
      `node_modules/.bun/@opentui+core-linux-${process.arch}@${version}*/node_modules/@opentui/core-linux-${process.arch}/package.json`,
    )
    missingNativePackages = !nativePackages.scanSync({ cwd: repoRoot }).next()
      .value
  }
  const reason =
    installed?.fingerprint !== fingerprint
      ? "Workspace dependencies need installation"
      : missingNativePackages
        ? "Desktop compilation needs cross-platform dependencies"
        : null
  return reason === null
    ? null
    : {
        reason,
        args: [
          "install",
          "--frozen-lockfile",
          ...(missingNativePackages ? ["--os=*", "--cpu=*"] : []),
        ],
      }
}

if (import.meta.main) {
  await Bun.write(
    receiptPath,
    JSON.stringify({
      fingerprint: await workspaceInstallFingerprint(),
    }),
  )
}
