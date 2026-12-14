import { Schema } from "effect"
import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

export const RELEASE_REPOSITORY_FIELD = "outerReleaseRepository"
export const PLUGIN_REPOSITORY_FIELD = "outerPluginRepository"
export const TERMINALS_REPOSITORY_FIELD = "outerTerminalsRepository"
export const HOLO_REPOSITORY_FIELD = "outerHoloRepository"
export const CRYO_REPOSITORY_FIELD = "outerCryoRepository"
const VISOR_REPOSITORY_FIELD = "outerVisorRepository"
const VOLUME_REPOSITORY_FIELD = "outerVolumeRepository"
const FLAUXDE_REPOSITORY_FIELD = "outerFlauxdeRepository"

const repositoryRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
)

const ReleaseRepositoryName = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9-]*)\/[A-Za-z0-9._-]+$/u),
)

const RootPackageSchema = Schema.fromJsonString(
  Schema.Struct({
    [RELEASE_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [PLUGIN_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [TERMINALS_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [HOLO_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [CRYO_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [VISOR_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [VOLUME_REPOSITORY_FIELD]: ReleaseRepositoryName,
    [FLAUXDE_REPOSITORY_FIELD]: ReleaseRepositoryName,
  }),
)

export function parseReleaseRepository(value) {
  const name = Schema.decodeUnknownSync(ReleaseRepositoryName)(value)
  const [owner, repo] = name.split("/")
  return { owner, name: repo, fullName: name }
}

function readRootRepositories(root) {
  const source = fs.readFileSync(path.join(root, "package.json"), "utf8")
  return Schema.decodeUnknownSync(RootPackageSchema)(source)
}

export function readReleaseRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[RELEASE_REPOSITORY_FIELD],
  )
}

export function readPluginRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[PLUGIN_REPOSITORY_FIELD],
  )
}

export function readTerminalsRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[TERMINALS_REPOSITORY_FIELD],
  )
}

export function readHoloRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[HOLO_REPOSITORY_FIELD],
  )
}

export function readCryoRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[CRYO_REPOSITORY_FIELD],
  )
}

export function readVolumeRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[VOLUME_REPOSITORY_FIELD],
  )
}

export function readVisorRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[VISOR_REPOSITORY_FIELD],
  )
}

export function readFlauxdeRepository(root = repositoryRoot) {
  return parseReleaseRepository(
    readRootRepositories(root)[FLAUXDE_REPOSITORY_FIELD],
  )
}

export function releaseRepositoryAddress(repository) {
  return `https://github.com/${repository.fullName}`
}

export function releaseAssetsAddress(repository, tag) {
  return `${releaseRepositoryAddress(repository)}/releases/download/${tag}/`
}

export function nativeReleasesAddress(repository) {
  return `${releaseRepositoryAddress(repository)}/releases`
}

export const PLUGIN_CATALOG_NAME = "marketplace.json"
export const PLUGIN_BETA_TAG = "plugins-beta"

export function pluginChannelPath(channel) {
  if (channel === "beta") return `releases/download/${PLUGIN_BETA_TAG}`
  if (channel === "stable") return "releases/latest/download"
  throw new Error(`${channel} is not a plugin channel; use beta or stable.`)
}

export function pluginCatalogAddressAt(base, channel) {
  return `${base.replace(/\/+$/u, "")}/${pluginChannelPath(channel)}/${PLUGIN_CATALOG_NAME}`
}

export function pluginCatalogAddress(repository, channel) {
  return pluginCatalogAddressAt(releaseRepositoryAddress(repository), channel)
}

const DERIVED_FILES = [
  {
    file: "products/desktop/src/shared/release-repository.generated.ts",
    pattern: /^[\s\S]*$/u,
    render: (repository) =>
      [
        "export const GENERATED_PUBLIC_RELEASE_REPOSITORY = {",
        `  owner: ${JSON.stringify(repository.owner)},`,
        `  name: ${JSON.stringify(repository.name)},`,
        "} as const",
        "",
      ].join("\n"),
  },
  {
    file: "products/docs/public/install.sh",
    pattern: /^OUTER_DEFAULT_BASE_URL="[^"\n]*"$/mu,
    render: (repository) =>
      `OUTER_DEFAULT_BASE_URL="${nativeReleasesAddress(repository)}"`,
  },
  {
    file: "scripts/native-gateway-cli.mjs",
    pattern:
      /(?<=OUTER_NATIVE_UPDATE_BASE_URL\?\.trim\(\) \|\|\n {2})"[^"\n]*"/u,
    render: (repository) => JSON.stringify(nativeReleasesAddress(repository)),
  },
]

function derivedText(root, derived, repository) {
  const filePath = path.join(root, derived.file)
  const current = fs.existsSync(filePath)
    ? fs.readFileSync(filePath, "utf8")
    : ""
  if (!derived.pattern.test(current))
    return { filePath, current, next: undefined }
  return {
    filePath,
    current,
    next: current.replace(derived.pattern, () => derived.render(repository)),
  }
}

export function releaseRepositoryIssues(root = repositoryRoot) {
  const repository = readReleaseRepository(root)
  return DERIVED_FILES.flatMap((derived) => {
    const { current, next } = derivedText(root, derived, repository)
    if (next === undefined)
      return [
        `${derived.file} has no release address for configure-public-release-source to keep`,
      ]
    return next === current
      ? []
      : [
          `${derived.file} does not name ${repository.fullName} from package.json ${RELEASE_REPOSITORY_FIELD}; run bun run configure:public-release-source`,
        ]
  })
}

export function writeReleaseRepositoryFiles(root = repositoryRoot) {
  const repository = readReleaseRepository(root)
  for (const derived of DERIVED_FILES) {
    const { filePath, current, next } = derivedText(root, derived, repository)
    if (next === undefined)
      throw new Error(`${derived.file} has no release address to rewrite.`)
    if (next !== current) fs.writeFileSync(filePath, next)
  }
  return {
    repository,
    files: DERIVED_FILES.map((derived) => derived.file),
  }
}
