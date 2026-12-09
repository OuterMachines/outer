import { execFileSync } from "@outer/process-environment/native"
import { makeHostProcessEnvironment } from "@outer/process-environment/host"
import { Effect } from "effect"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { releaseRepositoryIssues } from "#outer-release-repository"

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
)

const trackedFiles = execFileSync("git", ["ls-files", "-z"], {
  env: Effect.runSync(
    makeHostProcessEnvironment({
      purpose: "artifact_builder",
      managedPlatform: process.env,
    }),
  ),
  cwd: repositoryRoot,
  encoding: "utf8",
})
  .split("\0")
  .filter(Boolean)
  .filter((relativePath) =>
    fs.existsSync(path.join(repositoryRoot, relativePath)),
  )

const violations = []
for (const relativePath of trackedFiles) {
  if (relativePath === ".cache" || relativePath.startsWith(".cache/")) {
    violations.push(`tracked cache output: ${relativePath}`)
  }
  if (relativePath.includes("/.astro/")) {
    violations.push(`tracked Astro cache output: ${relativePath}`)
  }
  if (/^capabilities\/plugins\/[^/]+\/catalog[.]json$/u.test(relativePath)) {
    violations.push(
      `tracked plugin build result: ${relativePath}; a prepared plugin's results stay under .cache`,
    )
  }
  if (/prepare-receipt-probe/u.test(relativePath)) {
    violations.push(`tracked preparation probe: ${relativePath}`)
  }
  if (relativePath === "products/docs/public/openapi.json") {
    violations.push(
      "tracked docs OpenAPI copy: generate products/docs/public/openapi.json during the docs build",
    )
  }
}

const openApiFiles = trackedFiles.filter((relativePath) =>
  /(?:^|\/)openapi(?:-hand-written)?[.]json$/u.test(relativePath),
)
const openApiByDigest = new Map()
for (const relativePath of openApiFiles) {
  const digest = crypto
    .createHash("sha256")
    .update(fs.readFileSync(path.join(repositoryRoot, relativePath)))
    .digest("hex")
  const matches = openApiByDigest.get(digest) ?? []
  matches.push(relativePath)
  openApiByDigest.set(digest, matches)
}
for (const matches of openApiByDigest.values()) {
  if (matches.length > 1) {
    violations.push(
      `byte-identical tracked OpenAPI files: ${matches.join(", ")}`,
    )
  }
}

violations.push(...releaseRepositoryIssues(repositoryRoot))

if (violations.length > 0) {
  process.stderr.write(
    `Generated artifact hygiene check failed:\n${violations
      .map((violation) => `- ${violation}`)
      .join("\n")}\n`,
  )
  process.exitCode = 1
} else {
  process.stdout.write(
    `Generated artifact hygiene check passed (${trackedFiles.length} tracked files inspected).\n`,
  )
}
