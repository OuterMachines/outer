import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const THIRD_PARTY_NOTICES_FILE_NAME = "THIRD-PARTY-NOTICES.txt"

export const SHIPPED_WORKSPACES = Object.freeze([
  "products/outer",
  "products/desktop",
  "products/web",
  "products/tui",
])

const PLUGINS_FOLDER = "capabilities/plugins"
const LEGAL_FILE_NAME =
  /^(?:licen[sc]e|copying|notice|third[-_]?party[-_]?notices?)(?:[-_.].*)?$/iu
const SECTION_RULE = "=".repeat(78)
const BUN_LICENSE_PATH = fileURLToPath(
  new URL("./third-party/bun-LICENSE.md", import.meta.url),
)

function readManifest(packageDirectory) {
  return JSON.parse(
    fs.readFileSync(path.join(packageDirectory, "package.json"), "utf8"),
  )
}

function resolveDependency(fromDirectory, dependencyName) {
  let current = fromDirectory
  for (;;) {
    const candidate = path.join(current, "node_modules", dependencyName)
    if (fs.existsSync(path.join(candidate, "package.json"))) {
      return fs.realpathSync(candidate)
    }
    const parent = path.dirname(current)
    if (parent === current) return undefined
    current = parent
  }
}

function declaredLicense(manifest) {
  if (typeof manifest.license === "string") return manifest.license
  if (typeof manifest.license?.type === "string") return manifest.license.type
  if (Array.isArray(manifest.licenses)) {
    return manifest.licenses
      .map((entry) => entry?.type)
      .filter((type) => typeof type === "string")
      .join(" OR ")
  }
  return ""
}

function sourceAddress(manifest) {
  const repository =
    typeof manifest.repository === "string"
      ? manifest.repository
      : manifest.repository?.url
  const address =
    typeof repository === "string" && repository.length > 0
      ? repository
      : manifest.homepage
  return typeof address === "string"
    ? address.replace(/^git\+/u, "").replace(/\.git$/u, "")
    : ""
}

function legalText(packageDirectory) {
  return fs
    .readdirSync(packageDirectory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && LEGAL_FILE_NAME.test(entry.name))
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right))
    .map((fileName) =>
      fs
        .readFileSync(path.join(packageDirectory, fileName), "utf8")
        .replaceAll("\r\n", "\n")
        .trim(),
    )
    .filter((text) => text.length > 0)
    .join("\n\n")
}

function collectThirdPartyPackages(input) {
  const repoRoot = fs.realpathSync(input.repoRoot)
  const installedMarker = `${path.sep}node_modules${path.sep}`
  const pending = (input.workspaces ?? SHIPPED_WORKSPACES).map((workspace) =>
    fs.realpathSync(path.join(repoRoot, workspace)),
  )
  const visited = new Set()
  const packages = new Map()
  const missing = []

  while (pending.length > 0) {
    const packageDirectory = pending.pop()
    if (visited.has(packageDirectory)) continue
    visited.add(packageDirectory)
    const manifest = readManifest(packageDirectory)
    const firstParty =
      packageDirectory.startsWith(`${repoRoot}${path.sep}`) &&
      !packageDirectory.includes(installedMarker)
    if (!firstParty) {
      const license = declaredLicense(manifest)
      packages.set(`${manifest.name}@${manifest.version}`, {
        name: manifest.name,
        version: manifest.version,
        license,
        source: sourceAddress(manifest),
        text:
          legalText(packageDirectory) ||
          `This package ships no licence file. Its manifest declares: ${license || "no licence"}.`,
      })
    }
    const optional = new Set([
      ...Object.keys(manifest.optionalDependencies ?? {}),
      ...Object.keys(manifest.peerDependencies ?? {}),
    ])
    for (const dependencyName of new Set([
      ...Object.keys(manifest.dependencies ?? {}),
      ...optional,
    ])) {
      const resolved = resolveDependency(packageDirectory, dependencyName)
      if (resolved !== undefined) {
        pending.push(resolved)
      } else if (!optional.has(dependencyName)) {
        missing.push(`${manifest.name} -> ${dependencyName}`)
      }
    }
  }

  if (missing.length > 0) {
    throw new Error(
      `Third-party notices need an installed workspace; these dependencies are not installed: ${missing.slice(0, 20).join(", ")}.`,
    )
  }
  return [...packages.values()].sort(
    (left, right) =>
      left.name.localeCompare(right.name) ||
      left.version.localeCompare(right.version),
  )
}

function groupByText(packages) {
  const groups = new Map()
  for (const entry of packages) {
    const key = crypto.createHash("sha256").update(entry.text).digest("hex")
    const group = groups.get(key) ?? { text: entry.text, members: [] }
    group.members.push(entry)
    groups.set(key, group)
  }
  return [...groups.values()]
}

export function pluginWorkspaces(repoRoot) {
  const pluginsRoot = path.join(repoRoot, PLUGINS_FOLDER)
  return fs
    .readdirSync(pluginsRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        fs.existsSync(path.join(pluginsRoot, entry.name, "package.json")),
    )
    .map((entry) => `${PLUGINS_FOLDER}/${entry.name}`)
    .sort((left, right) => left.localeCompare(right))
}

export function thirdPartyNoticesText(input) {
  const packages = collectThirdPartyPackages(input)
  const runtime =
    input.withoutRuntime === true
      ? []
      : [
          SECTION_RULE,
          "Bun, the runtime inside Outer's Gateway and command executables",
          "https://github.com/oven-sh/bun",
          SECTION_RULE,
          "",
          fs.readFileSync(BUN_LICENSE_PATH, "utf8").trim(),
          "",
        ]
  const sections = groupByText(packages).map((group) =>
    [
      SECTION_RULE,
      ...group.members.map((member) =>
        [`${member.name} ${member.version}`, member.license, member.source]
          .filter((part) => part.length > 0)
          .join(" | "),
      ),
      SECTION_RULE,
      "",
      group.text,
      "",
    ].join("\n"),
  )
  return [
    input.title ?? "Third-party software in Outer",
    "",
    "Outer is licensed under the Apache License, Version 2.0; see LICENSE and",
    "NOTICE. The software listed here is bundled with it, each under its own",
    "licence. Packages that share one licence text are listed together above",
    `that text. ${packages.length} packages follow.`,
    "",
    ...runtime,
    ...sections,
  ].join("\n")
}

export function writeThirdPartyNotices(input) {
  const targetPath = path.join(input.targetRoot, THIRD_PARTY_NOTICES_FILE_NAME)
  fs.mkdirSync(input.targetRoot, { recursive: true })
  fs.writeFileSync(targetPath, thirdPartyNoticesText(input))
  return targetPath
}
