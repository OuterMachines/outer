import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  verify,
} from "node:crypto"
import fs from "node:fs"
import path from "node:path"

import { verifyGatewayExecutableReleaseTarget } from "./gateway-executable-release.mjs"

const OUTER_RELEASE_MANIFEST_SCHEMA_VERSION = "outer.distribution-release.v2"

const OUTER_RELEASE_TARGETS = [
  "bun-darwin-arm64",
  "bun-darwin-x64",
  "bun-darwin-x64-baseline",
  "bun-linux-arm64",
  "bun-linux-x64",
  "bun-linux-x64-baseline",
]

const REQUIRED_ASSET_ROOTS = ["desktop", "gateway", "native"]
const OUTER_RELEASE_DESKTOP_TARGETS = [
  { platform: "mac", arch: "arm64", installers: [".dmg", ".zip"] },
  { platform: "mac", arch: "x64", installers: [".dmg", ".zip"] },
  { platform: "linux", arch: "arm64", installers: [".AppImage", ".deb"] },
  { platform: "linux", arch: "x64", installers: [".AppImage", ".deb"] },
]
const OUTER_RELEASE_NATIVE_TARGETS = [
  { platform: "darwin", arch: "arm64" },
  { platform: "darwin", arch: "x64" },
  { platform: "linux", arch: "arm64" },
  { platform: "linux", arch: "x64" },
]
const OUTER_RELEASE_HOSTED_TARGETS = ["bun-linux-arm64", "bun-linux-x64"]
const RESERVED_CONTROL_PATHS = new Set([
  "control/SHA256SUMS",
  "control/outer-release-manifest.json",
  "control/outer-release-manifest.sig",
])
const HOSTED_RELEASE_NOTE_PATH = /^gateway\/hosted-(?:latest|beta)\.json$/u
const HOSTED_RELEASE_NOTE_FORMAT = "outer-hosted-release.v1"
const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/u
const SOURCE_COMMIT_PATTERN = /^[a-f0-9]{40}$/u
const VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/u

function fail(message) {
  throw new Error(`Outer release refused: ${message}`)
}

function sha256(bytes) {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`
}

function canonicalJsonBytes(value) {
  return Buffer.from(sharedCanonicalJson(value))
}

function normalizedRelativePath(root, filePath) {
  const relativePath = path.relative(root, filePath).replaceAll("\\", "/")
  if (
    !relativePath ||
    relativePath === ".." ||
    relativePath.startsWith("../") ||
    path.isAbsolute(relativePath)
  ) {
    fail(`path ${filePath} escapes ${root}.`)
  }
  return relativePath
}

function assertOrdinaryContainedRoot(root, label) {
  if (!fs.existsSync(root)) fail(`${label} is missing at ${root}.`)
  const stats = fs.lstatSync(root)
  if (!stats.isDirectory() || stats.isSymbolicLink()) {
    fail(`${label} must be an ordinary directory.`)
  }
}

function hashFileChunked(entryPath) {
  const hash = createHash("sha256")
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  const fd = fs.openSync(entryPath, "r")
  let totalBytes = 0
  try {
    while (true) {
      const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)
      if (bytesRead === 0) break
      totalBytes += bytesRead
      hash.update(buffer.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  return {
    bytes: totalBytes,
    sha256: `sha256:${hash.digest("hex")}`,
  }
}

function listRelativeFiles(root, options = {}) {
  assertOrdinaryContainedRoot(root, options.label ?? "asset root")
  const paths = []
  const visit = (directory) => {
    for (const entry of fs
      .readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => compareCanonicalText(left.name, right.name))) {
      const entryPath = path.join(directory, entry.name)
      const relativePath = normalizedRelativePath(root, entryPath)
      if (entry.isSymbolicLink()) {
        fail(
          `${options.label ?? "asset root"} contains symlink ${relativePath}.`,
        )
      }
      if (entry.isDirectory()) {
        visit(entryPath)
        continue
      }
      if (!entry.isFile()) {
        fail(
          `${options.label ?? "asset root"} contains non-file ${relativePath}.`,
        )
      }
      if (options.exclude?.has(relativePath)) continue
      paths.push(relativePath)
    }
  }
  visit(root)
  return paths.sort(compareCanonicalText)
}

function inventoryFiles(root, options = {}) {
  return listRelativeFiles(root, options).map((relativePath) => {
    const { bytes, sha256: digest } = hashFileChunked(
      path.join(root, relativePath),
    )
    return { path: relativePath, bytes, sha256: digest }
  })
}

function requireExactAssetRoots(assetRoot, files) {
  const roots = fs
    .readdirSync(assetRoot, { withFileTypes: true })
    .map((entry) => {
      if (!entry.isDirectory() || entry.isSymbolicLink()) {
        fail(
          `distribution root entry ${entry.name} must be an ordinary directory.`,
        )
      }
      return entry.name
    })
    .sort()
  const expectedRoots = [...REQUIRED_ASSET_ROOTS, "control"].sort()
  if (JSON.stringify(roots) !== JSON.stringify(expectedRoots)) {
    fail(
      `distribution roots must be exactly ${expectedRoots.join(", ")}; received ${roots.join(", ")}.`,
    )
  }
  for (const root of REQUIRED_ASSET_ROOTS) {
    const rootPath = path.join(assetRoot, root)
    assertOrdinaryContainedRoot(rootPath, `${root} distribution root`)
    if (!files.some((file) => file.path.startsWith(`${root}/`))) {
      fail(`${root} distribution root is empty.`)
    }
  }
}

function requireSha256(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    fail(`${label} must be a SHA-256 content address.`)
  }
  return value
}

function signingKeyIdentity(publicKey) {
  const publicKeyDer = publicKey.export({ type: "spki", format: "der" })
  return {
    algorithm: "Ed25519",
    keyId: sha256(publicKeyDer),
  }
}

function signingKeys(input) {
  let privateKey
  let publicKey
  try {
    privateKey = createPrivateKey(input.privateKeyPem)
    publicKey = createPublicKey(input.publicKeyPem)
  } catch (error) {
    fail(`release signing key could not be decoded: ${String(error)}`)
  }
  if (
    privateKey.asymmetricKeyType !== "ed25519" ||
    publicKey.asymmetricKeyType !== "ed25519"
  ) {
    fail("release signing keys must be Ed25519 keys.")
  }
  const derivedPublicKey = createPublicKey(privateKey).export({
    type: "spki",
    format: "der",
  })
  const suppliedPublicKey = publicKey.export({ type: "spki", format: "der" })
  if (!derivedPublicKey.equals(suppliedPublicKey)) {
    fail("release signing private and public keys do not match.")
  }
  return { privateKey, publicKey }
}

function signatureText(bytes, privateKey) {
  return `${sign(null, bytes, privateKey).toString("base64")}\n`
}

function verifySignature(bytes, signatureSource, publicKey, label) {
  let signature
  try {
    signature = Buffer.from(signatureSource.trim(), "base64")
  } catch (error) {
    fail(`${label} signature is not base64: ${String(error)}`)
  }
  if (
    signature.byteLength !== 64 ||
    !verify(null, bytes, publicKey, signature)
  ) {
    fail(`${label} signature is invalid.`)
  }
}

function signedReleaseMetadataPath(relativePath) {
  return (
    (relativePath.startsWith("desktop/") &&
      /\/(?:latest|beta)(?:-[a-z0-9-]+)?\.ya?ml$/u.test(relativePath)) ||
    HOSTED_RELEASE_NOTE_PATH.test(relativePath)
  )
}

function outerReleaseChannel(version) {
  return version.includes("-") ? "beta" : "latest"
}

function nativeArchiveName(input) {
  return `outer-native-${input.platform}-${input.arch}.tar.gz`
}

function placeArchiveName(input) {
  return `outer-place-${input.platform}-${input.arch}.tar.gz`
}

function desktopUpdaterManifest(channel, target) {
  if (target.platform === "mac") return `${channel}-mac.yml`
  return target.arch === "x64"
    ? `${channel}-linux.yml`
    : `${channel}-linux-${target.arch}.yml`
}

function requireReleaseRoster(assets, version) {
  const channel = outerReleaseChannel(version)
  const paths = new Set(assets.map((asset) => asset.path))
  const missing = []
  const need = (relativePath) => {
    if (!paths.has(relativePath)) missing.push(relativePath)
  }
  need(`gateway/outer-gateway-${version}.tar.gz`)
  need(`gateway/hosted-${channel}.json`)
  for (const target of OUTER_RELEASE_HOSTED_TARGETS)
    need(`gateway/outer-hosted-gateway-${version}-${target}.tar.gz`)
  for (const target of OUTER_RELEASE_DESKTOP_TARGETS) {
    const folder = `desktop/${target.platform}/${target.arch}/`
    if (target.platform === "linux" || target.arch === "arm64")
      need(`${folder}${desktopUpdaterManifest(channel, target)}`)
    for (const installer of target.installers)
      if (
        !assets.some(
          (asset) =>
            asset.path.startsWith(folder) && asset.path.endsWith(installer),
        )
      )
        missing.push(`${folder}*${installer}`)
  }
  need("native/native-signing-public.pem")
  need("native/install.sh")
  for (const target of OUTER_RELEASE_NATIVE_TARGETS) {
    for (const name of [nativeArchiveName(target), placeArchiveName(target)]) {
      const archive = `native/${target.platform}-${target.arch}/${name}`
      need(archive)
      need(`${archive}.manifest.json`)
      need(`${archive}.sha256`)
    }
  }
  if (missing.length > 0) {
    fail(`release is missing ${missing.join(", ")}.`)
  }
}

function requireHostedReleaseNotes(assetRoot, assets, version) {
  const notes = assets.filter((asset) =>
    HOSTED_RELEASE_NOTE_PATH.test(asset.path),
  )
  if (notes.length !== 1) {
    fail("gateway distribution must hold exactly one hosted release note.")
  }
  for (const asset of notes) {
    const note = JSON.parse(
      fs.readFileSync(path.join(assetRoot, asset.path), "utf8"),
    )
    const channel = /hosted-([a-z]+)\.json$/u.exec(asset.path)?.[1]
    if (
      note.format !== HOSTED_RELEASE_NOTE_FORMAT ||
      note.channel !== channel ||
      note.version !== version ||
      !Number.isInteger(note.peerProtocol?.oldest) ||
      !Number.isInteger(note.peerProtocol?.newest) ||
      note.peerProtocol.oldest < 1 ||
      note.peerProtocol.oldest > note.peerProtocol.newest
    ) {
      fail(`hosted release note ${asset.path} does not describe ${version}.`)
    }
    const entries = Object.entries(note.targets ?? {})
    if (entries.length === 0)
      fail(`hosted release note ${asset.path} is empty.`)
    compareCanonical(
      entries.map(([target]) => target).sort(compareCanonicalText),
      [...OUTER_RELEASE_HOSTED_TARGETS].sort(compareCanonicalText),
      `hosted release note ${asset.path} targets`,
    )
    for (const [target, entry] of entries) {
      const expectedArchiveName = `outer-hosted-gateway-${version}-${target}.tar.gz`
      if (entry?.archive !== expectedArchiveName) {
        fail(
          `hosted release note ${asset.path} maps ${target} to unexpected archive ${String(entry?.archive)}.`,
        )
      }
      const archive = assets.find(
        (candidate) => candidate.path === `gateway/${expectedArchiveName}`,
      )
      if (
        !archive ||
        archive.bytes !== entry.bytes ||
        archive.sha256 !== `sha256:${entry.sha256}`
      ) {
        fail(
          `hosted release note ${asset.path} names a ${target} archive that is not in the release.`,
        )
      }
    }
  }
}

function signUpdaterMetadata(assetRoot, privateKey) {
  const updaterPaths = listRelativeFiles(assetRoot, {
    label: "distribution asset root",
    exclude: RESERVED_CONTROL_PATHS,
  }).filter(signedReleaseMetadataPath)
  if (
    !updaterPaths.some((relativePath) => relativePath.startsWith("desktop/"))
  ) {
    fail("desktop distribution contains no updater metadata.")
  }
  for (const relativePath of updaterPaths) {
    const metadataPath = path.join(assetRoot, relativePath)
    fs.writeFileSync(
      `${metadataPath}.sig`,
      signatureText(fs.readFileSync(metadataPath), privateKey),
      { mode: 0o644 },
    )
  }
  return updaterPaths
}

function compareCanonical(left, right, label) {
  if (sharedCanonicalJson(left) !== sharedCanonicalJson(right)) {
    fail(`${label} changed or is incomplete.`)
  }
}

function collectGatewayDistributionIdentity(input) {
  const releaseRoot = path.resolve(input.releaseRoot)
  const verifier = input.verifyTarget ?? verifyGatewayExecutableReleaseTarget
  const targets = OUTER_RELEASE_TARGETS.map((target) =>
    verifier({ releaseRoot, target }),
  )
  const catalog = targets[0]?.catalog
  if (
    !catalog ||
    catalog.releaseVersion !== input.version ||
    catalog.sourceRevision !== input.sourceCommit
  ) {
    fail(
      "Gateway release catalog does not match the selected version and commit.",
    )
  }
  const catalogTargets = catalog.targets
    .map((target) => target.target)
    .sort((left, right) => compareCanonicalText(left, right))
  compareCanonical(
    catalogTargets,
    [...OUTER_RELEASE_TARGETS].sort(),
    "Gateway release target roster",
  )

  const pluginArtifacts = new Map()
  const releaseTargets = []
  for (const verified of targets) {
    const manifest = verified.manifest
    if (
      manifest.releaseIdentity.releaseVersion !== input.version ||
      manifest.releaseIdentity.sourceRevision !== input.sourceCommit
    ) {
      fail(
        `Gateway target ${verified.catalogTarget.target} identity is skewed.`,
      )
    }
    releaseTargets.push({
      target: verified.catalogTarget.target,
      executableSha256: requireSha256(
        verified.executableSha256,
        "Gateway executable digest",
      ),
      manifestSha256: requireSha256(
        verified.manifestSha256,
        "Gateway manifest digest",
      ),
      builtInBundleCatalogSha256: requireSha256(
        manifest.builtInBundleCatalogSha256,
        "built-in bundle catalog digest",
      ),
    })
    const addPlugin = (bundle, role) => {
      const bundleId = bundle.bundleId ?? bundle.pluginId
      if (typeof bundleId !== "string" || !bundleId) {
        fail("compiled plugin artifact is missing its identity.")
      }
      const identity = {
        bundleId,
        artifactFingerprint: requireSha256(
          bundle.artifactFingerprint,
          `${bundleId} artifact fingerprint`,
        ),
        integritySha256: requireSha256(
          bundle.integritySha256,
          `${bundleId} integrity digest`,
        ),
      }
      const existing = pluginArtifacts.get(bundleId)
      if (
        existing &&
        (existing.artifactFingerprint !== identity.artifactFingerprint ||
          existing.integritySha256 !== identity.integritySha256)
      ) {
        fail(`compiled plugin artifact ${bundleId} differs across targets.`)
      }
      pluginArtifacts.set(bundleId, {
        ...identity,
        roles: [...new Set([...(existing?.roles ?? []), role])].sort(
          compareCanonicalText,
        ),
      })
    }
    for (const bundle of manifest.builtInBundles) addPlugin(bundle, "builtIn")
  }
  return {
    catalogSha256: requireSha256(
      targets[0].catalogSha256,
      "Gateway release catalog digest",
    ),
    targets: releaseTargets.sort((left, right) =>
      compareCanonicalText(left.target, right.target),
    ),
    pluginArtifacts: [...pluginArtifacts.values()].sort((left, right) =>
      compareCanonicalText(left.bundleId, right.bundleId),
    ),
  }
}

function updaterMetadataFromAssets(assetRoot, assets, publicKey) {
  const metadata = assets.filter((asset) =>
    signedReleaseMetadataPath(asset.path),
  )
  if (metadata.length === 0) {
    fail("release assets contain no signed updater metadata.")
  }
  return metadata.map((asset) => {
    const signaturePath = `${asset.path}.sig`
    const signature = assets.find(
      (candidate) => candidate.path === signaturePath,
    )
    if (!signature) fail(`updater metadata ${asset.path} is unsigned.`)
    verifySignature(
      fs.readFileSync(path.join(assetRoot, asset.path)),
      fs.readFileSync(path.join(assetRoot, signaturePath), "utf8"),
      publicKey,
      asset.path,
    )
    return {
      path: asset.path,
      sha256: asset.sha256,
      signaturePath,
      signatureSha256: signature.sha256,
    }
  })
}

function checksumText(files) {
  return `${files
    .map((file) => `${file.sha256.slice("sha256:".length)}  ${file.path}`)
    .join("\n")}\n`
}

export function assembleOuterRelease(input) {
  const assetRoot = path.resolve(input.assetRoot)
  const releaseRoot = path.resolve(input.releaseRoot)
  if (!VERSION_PATTERN.test(input.version)) fail("release version is invalid.")
  if (input.tag !== `outer-v${input.version}`) {
    fail("release tag must exactly match the selected version.")
  }
  if (!SOURCE_COMMIT_PATTERN.test(input.sourceCommit)) {
    fail("source commit must be a full lowercase Git commit SHA.")
  }
  assertOrdinaryContainedRoot(assetRoot, "distribution asset root")
  assertOrdinaryContainedRoot(releaseRoot, "Gateway release root")
  const controlRoot = path.join(assetRoot, "control")
  fs.mkdirSync(controlRoot, { recursive: true, mode: 0o755 })
  for (const relativePath of RESERVED_CONTROL_PATHS) {
    const outputPath = path.join(assetRoot, relativePath)
    if (fs.existsSync(outputPath))
      fail(`release output already exists at ${relativePath}.`)
  }
  requireExactAssetRoots(
    assetRoot,
    listRelativeFiles(assetRoot, {
      label: "distribution asset root",
      exclude: RESERVED_CONTROL_PATHS,
    }).map((relativePath) => ({ path: relativePath })),
  )

  const keys = signingKeys(input)
  const canonicalPublicKey = keys.publicKey.export({
    type: "spki",
    format: "pem",
  })
  fs.writeFileSync(
    path.join(controlRoot, "release-signing-public.pem"),
    canonicalPublicKey,
    { mode: 0o644, flag: "wx" },
  )
  signUpdaterMetadata(assetRoot, keys.privateKey)

  const assets = inventoryFiles(assetRoot, {
    label: "distribution asset root",
    exclude: RESERVED_CONTROL_PATHS,
  })
  requireExactAssetRoots(assetRoot, assets)
  requireReleaseRoster(assets, input.version)
  requireHostedReleaseNotes(assetRoot, assets, input.version)
  const gateway = collectGatewayDistributionIdentity({
    releaseRoot,
    version: input.version,
    sourceCommit: input.sourceCommit,
    verifyTarget: input.verifyTarget,
  })
  const keyIdentity = signingKeyIdentity(keys.publicKey)
  const manifest = {
    schemaVersion: OUTER_RELEASE_MANIFEST_SCHEMA_VERSION,
    release: {
      version: input.version,
      tag: input.tag,
      sourceCommit: input.sourceCommit,
    },
    signingKey: keyIdentity,
    gateway,
    updaterMetadata: updaterMetadataFromAssets(
      assetRoot,
      assets,
      keys.publicKey,
    ),
    assets,
  }
  const manifestPath = path.join(controlRoot, "outer-release-manifest.json")
  const signaturePath = path.join(controlRoot, "outer-release-manifest.sig")
  const checksumPath = path.join(controlRoot, "SHA256SUMS")
  const manifestBytes = canonicalJsonBytes(manifest)
  fs.writeFileSync(manifestPath, manifestBytes, { mode: 0o644, flag: "wx" })
  fs.writeFileSync(
    signaturePath,
    signatureText(manifestBytes, keys.privateKey),
    { mode: 0o644, flag: "wx" },
  )
  const checksummedFiles = [
    ...assets,
    {
      path: "control/outer-release-manifest.json",
      bytes: manifestBytes.byteLength,
      sha256: sha256(manifestBytes),
    },
    {
      path: "control/outer-release-manifest.sig",
      bytes: fs.statSync(signaturePath).size,
      sha256: sha256(fs.readFileSync(signaturePath)),
    },
  ].sort((left, right) => compareCanonicalText(left.path, right.path))
  fs.writeFileSync(checksumPath, checksumText(checksummedFiles), {
    mode: 0o644,
    flag: "wx",
  })
  verifyOuterRelease({
    assetRoot,
    releaseRoot,
    publicKeyPem: canonicalPublicKey,
    verifyTarget: input.verifyTarget,
  })
  return { manifest, manifestPath, signaturePath, checksumPath }
}

function parseChecksums(source) {
  return source
    .trimEnd()
    .split("\n")
    .map((line) => {
      const match = /^([a-f0-9]{64}) {2}([^\n]+)$/u.exec(line)
      if (!match) fail("SHA256SUMS contains a malformed entry.")
      return { path: match[2], sha256: `sha256:${match[1]}` }
    })
}

export function verifyOuterRelease(input) {
  const assetRoot = path.resolve(input.assetRoot)
  const releaseRoot = path.resolve(input.releaseRoot)
  const manifestPath = path.join(
    assetRoot,
    "control/outer-release-manifest.json",
  )
  const signaturePath = path.join(
    assetRoot,
    "control/outer-release-manifest.sig",
  )
  const checksumPath = path.join(assetRoot, "control/SHA256SUMS")
  for (const filePath of [manifestPath, signaturePath, checksumPath]) {
    if (!fs.existsSync(filePath) || !fs.lstatSync(filePath).isFile()) {
      fail(`release control file is missing at ${filePath}.`)
    }
  }
  const publicKey = createPublicKey(input.publicKeyPem)
  if (publicKey.asymmetricKeyType !== "ed25519") {
    fail("release verification key must be Ed25519.")
  }
  const manifestBytes = fs.readFileSync(manifestPath)
  verifySignature(
    manifestBytes,
    fs.readFileSync(signaturePath, "utf8"),
    publicKey,
    "release manifest",
  )
  const manifest = JSON.parse(manifestBytes.toString("utf8"))
  if (manifest.schemaVersion !== OUTER_RELEASE_MANIFEST_SCHEMA_VERSION) {
    fail(
      `release manifest schema ${String(manifest.schemaVersion)} is unsupported.`,
    )
  }
  if (!SOURCE_COMMIT_PATTERN.test(manifest.release?.sourceCommit ?? "")) {
    fail("release manifest source commit is invalid.")
  }
  if (
    manifest.release?.tag !== `outer-v${manifest.release?.version}` ||
    !VERSION_PATTERN.test(manifest.release?.version ?? "")
  ) {
    fail("release manifest version and tag disagree.")
  }
  compareCanonical(
    manifest.signingKey,
    signingKeyIdentity(publicKey),
    "release signing-key identity",
  )
  const assets = inventoryFiles(assetRoot, {
    label: "distribution asset root",
    exclude: RESERVED_CONTROL_PATHS,
  })
  requireExactAssetRoots(assetRoot, assets)
  compareCanonical(manifest.assets, assets, "release asset inventory")
  requireReleaseRoster(assets, manifest.release.version)
  requireHostedReleaseNotes(assetRoot, assets, manifest.release.version)
  compareCanonical(
    manifest.gateway,
    collectGatewayDistributionIdentity({
      releaseRoot,
      version: manifest.release.version,
      sourceCommit: manifest.release.sourceCommit,
      verifyTarget: input.verifyTarget,
    }),
    "Gateway distribution identity",
  )
  compareCanonical(
    manifest.updaterMetadata,
    updaterMetadataFromAssets(assetRoot, assets, publicKey),
    "updater metadata signatures",
  )

  const expectedChecksums = [
    ...assets,
    {
      path: "control/outer-release-manifest.json",
      sha256: sha256(manifestBytes),
    },
    {
      path: "control/outer-release-manifest.sig",
      sha256: sha256(fs.readFileSync(signaturePath)),
    },
  ]
    .map(({ path: filePath, sha256: digest }) => ({
      path: filePath,
      sha256: digest,
    }))
    .sort((left, right) => compareCanonicalText(left.path, right.path))
  compareCanonical(
    parseChecksums(fs.readFileSync(checksumPath, "utf8")),
    expectedChecksums,
    "distribution checksum inventory",
  )
  return manifest
}
