import { compareCanonicalText } from "@outer/utils/canonical-json"
import { canonicalJson as sharedCanonicalJson } from "@outer/utils/canonical-json"
import { createHash } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Predicate } from "effect"

const sha256 = (value) => createHash("sha256").update(value).digest("hex")

const canonicalJson = sharedCanonicalJson

const Sha256HexPattern = /^[a-f0-9]{64}$/
const Sha256AddressPattern = /^sha256:([a-f0-9]{64})$/

function plainRecord(value) {
  return value && typeof value === "object" && !Array.isArray(value)
}

function hasOnlyKeys(value, allowedKeys) {
  return Object.keys(value).every((key) => allowedKeys.includes(key))
}

function decodedSha256Address(value) {
  const match = Sha256AddressPattern.exec(value)
  return match?.[1] ?? null
}

function desiredCanonicalMode(info) {
  return (info.mode & 0o111) === 0 ? "0644" : "0755"
}

function actualMode(info) {
  return (info.mode & 0o777).toString(8).padStart(4, "0")
}

function walkOrdinaryTree(root, allowNativeHelpers = false) {
  const files = []
  const directories = []
  function visit(directory) {
    for (const name of fs
      .readdirSync(directory)
      .sort((left, right) => compareCanonicalText(left, right))) {
      const absolutePath = path.join(directory, name)
      const relativePath = path
        .relative(root, absolutePath)
        .split(path.sep)
        .join("/")
      const info = fs.lstatSync(absolutePath)
      if (
        info.isSymbolicLink() &&
        allowNativeHelpers &&
        relativePath.startsWith("native-helpers/")
      ) {
        const canonical = fs.realpathSync(absolutePath)
        const payloadRoot = path.join(
          root,
          ...relativePath.split("/").slice(0, 3),
        )
        if (!canonical.startsWith(`${payloadRoot}${path.sep}`))
          throw new Error("Native helper symlink escapes its payload tree")
        const bytes = Buffer.from(fs.readlinkSync(absolutePath))
        files.push({
          relativePath,
          sha256: sha256(bytes),
          bytes: bytes.byteLength,
          mode: actualMode(info),
          symlink: true,
        })
        continue
      }
      if (info.isSymbolicLink()) {
        throw new Error(
          `Prepared authority contains symbolic link ${relativePath}`,
        )
      }
      if (fs.realpathSync(absolutePath) !== absolutePath) {
        throw new Error(
          `Prepared authority path traverses a symbolic link ${relativePath}`,
        )
      }
      if (info.isDirectory()) {
        directories.push({ relativePath, mode: actualMode(info) })
        visit(absolutePath)
        continue
      }
      if (!info.isFile()) {
        throw new Error(`Prepared authority contains non-file ${relativePath}`)
      }
      const bytes = fs.readFileSync(absolutePath)
      files.push({
        relativePath,
        sha256: sha256(bytes),
        bytes: bytes.byteLength,
        mode: actualMode(info),
      })
    }
  }
  const rootInfo = fs.lstatSync(root)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    fs.realpathSync(root) !== root ||
    actualMode(rootInfo) !== "0755"
  ) {
    throw new Error(
      "Prepared authority root must be an ordinary mode-0755 directory",
    )
  }
  visit(root)
  return {
    files: files.sort((left, right) =>
      compareCanonicalText(left.relativePath, right.relativePath),
    ),
    directories: directories.sort((left, right) =>
      compareCanonicalText(left.relativePath, right.relativePath),
    ),
  }
}

function walkPreparedSourceTree(root) {
  const files = []
  const directories = []
  function visit(directory) {
    for (const name of fs
      .readdirSync(directory)
      .sort((left, right) => compareCanonicalText(left, right))) {
      const absolutePath = path.join(directory, name)
      const relativePath = path
        .relative(root, absolutePath)
        .split(path.sep)
        .join("/")
      const info = fs.lstatSync(absolutePath)
      if (
        info.isSymbolicLink() ||
        fs.realpathSync(absolutePath) !== absolutePath
      ) {
        throw new Error(
          `Prepared source traverses symbolic link ${relativePath}`,
        )
      }
      if (info.isDirectory()) {
        directories.push({ relativePath, mode: "0755" })
        visit(absolutePath)
        continue
      }
      if (!info.isFile()) {
        throw new Error(`Prepared source contains non-file ${relativePath}`)
      }
      const bytes = fs.readFileSync(absolutePath)
      files.push({
        relativePath,
        sha256: sha256(bytes),
        bytes: bytes.byteLength,
        mode: desiredCanonicalMode(info),
      })
    }
  }
  const rootInfo = fs.lstatSync(root)
  if (
    !rootInfo.isDirectory() ||
    rootInfo.isSymbolicLink() ||
    fs.realpathSync(root) !== root
  ) {
    throw new Error("Prepared source namespace must be an ordinary directory")
  }
  visit(root)
  return {
    files: files.sort((left, right) =>
      compareCanonicalText(left.relativePath, right.relativePath),
    ),
    directories: directories.sort((left, right) =>
      compareCanonicalText(left.relativePath, right.relativePath),
    ),
  }
}

function ordinaryPreparedFile(input) {
  const absolutePath = path.resolve(input.artifactRoot, input.relativePath)
  const relativePath = path.relative(input.artifactRoot, absolutePath)
  const canonicalRelativePath = relativePath.split(path.sep).join("/")
  if (
    input.relativePath !== canonicalRelativePath ||
    !relativePath ||
    relativePath.startsWith("..") ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error(
      `Prepared artifact ${input.artifactRelativePath} declares a non-canonical file ${input.relativePath}`,
    )
  }
  const info = fs.lstatSync(absolutePath)
  if (
    !info.isFile() ||
    info.isSymbolicLink() ||
    fs.realpathSync(absolutePath) !== absolutePath
  ) {
    throw new Error(
      `Prepared artifact ${input.artifactRelativePath} file ${input.relativePath} is not an ordinary contained file`,
    )
  }
  const bytes = fs.readFileSync(absolutePath)
  const actualSha256 = sha256(bytes)
  if (
    input.expected.sha256 !== actualSha256 ||
    (input.expected.bytes !== null && input.expected.bytes !== bytes.byteLength)
  ) {
    throw new Error(
      `Prepared artifact ${input.artifactRelativePath} file ${input.relativePath} does not match integrity.json`,
    )
  }
  return {
    relativePath: input.relativePath,
    sha256: actualSha256,
    bytes: bytes.byteLength,
    mode: desiredCanonicalMode(info),
  }
}

function expectedDirectoryRoster(files) {
  return [
    ...new Set(
      files.flatMap((file) => {
        const segments = file.relativePath.split("/").slice(0, -1)
        return segments.map((_, index) =>
          segments.slice(0, index + 1).join("/"),
        )
      }),
    ),
  ]
    .sort((left, right) => compareCanonicalText(left, right))
    .map((relativePath) => ({ relativePath, mode: "0755" }))
}

function verifyPreparedSourceNamespaces(input) {
  const namespaces = [
    ...new Set(
      input.files.flatMap((file) =>
        file.relativePath.includes("/")
          ? [file.relativePath.split("/")[0]]
          : [],
      ),
    ),
  ].sort((left, right) => compareCanonicalText(left, right))
  for (const namespace of namespaces) {
    if (!Predicate.isString(namespace)) {
      throw new Error("Prepared source namespace must be a string")
    }
    const tree = walkPreparedSourceTree(
      path.join(input.artifactRoot, namespace),
    )
    const files = input.files
      .filter((file) => file.relativePath.startsWith(`${namespace}/`))
      .map((file) => ({
        ...file,
        relativePath: file.relativePath.slice(namespace.length + 1),
      }))
      .sort((left, right) =>
        compareCanonicalText(left.relativePath, right.relativePath),
      )
    const directories = expectedDirectoryRoster(files)
    if (
      canonicalJson(tree.files) !== canonicalJson(files) ||
      canonicalJson(tree.directories) !== canonicalJson(directories)
    ) {
      throw new Error(
        `Prepared artifact ${input.artifactRelativePath} namespace ${namespace} has a missing, extra, mutated, symlinked, or mode-skewed entry`,
      )
    }
  }
}

function preparedArtifactSource(input) {
  const artifactRelativePath = path
    .relative(input.productRoot, input.artifactRoot)
    .split(path.sep)
    .join("/")
  const integrityPath = path.join(input.artifactRoot, "integrity.json")
  const integrityInfo = fs.lstatSync(integrityPath)
  if (
    !integrityInfo.isFile() ||
    integrityInfo.isSymbolicLink() ||
    fs.realpathSync(integrityPath) !== integrityPath
  ) {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has no ordinary integrity.json`,
    )
  }
  const integrityBytes = fs.readFileSync(integrityPath)
  const integrity = JSON.parse(integrityBytes.toString("utf8"))
  if (!plainRecord(integrity) || integrity.algorithm !== "sha256") {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has an invalid integrity.json`,
    )
  }
  const pluginIntegrity =
    integrity.schemaVersion === 2 &&
    hasOnlyKeys(integrity, [
      "schemaVersion",
      "algorithm",
      "artifactFingerprint",
      "files",
      "totalBytes",
      "manifestHash",
      "contributionsHash",
      "signature",
      "publisher",
      "build",
      "triggerSurface",
    ]) &&
    Predicate.isString(integrity.artifactFingerprint) &&
    Sha256HexPattern.test(integrity.artifactFingerprint) &&
    plainRecord(integrity.files) &&
    Predicate.isString(integrity.contributionsHash) &&
    Sha256HexPattern.test(integrity.contributionsHash) &&
    (integrity.triggerSurface === undefined ||
      plainRecord(integrity.triggerSurface))
  const declarativeArtifactFingerprint =
    integrity.schemaVersion === 1 &&
    Predicate.isString(integrity.artifactFingerprint)
      ? decodedSha256Address(integrity.artifactFingerprint)
      : null
  const declarativeIntegrity =
    integrity.schemaVersion === 1 &&
    hasOnlyKeys(integrity, [
      "schemaVersion",
      "algorithm",
      "artifactFingerprint",
      "files",
      "manifestHash",
      "bundleHash",
      "signature",
      "publisher",
      "build",
    ]) &&
    declarativeArtifactFingerprint !== null &&
    plainRecord(integrity.files) &&
    Predicate.isString(integrity.manifestHash) &&
    decodedSha256Address(integrity.manifestHash) !== null &&
    Predicate.isString(integrity.bundleHash) &&
    decodedSha256Address(integrity.bundleHash) !== null &&
    (integrity.signature === undefined ||
      integrity.signature === null ||
      plainRecord(integrity.signature)) &&
    (integrity.publisher === undefined ||
      integrity.publisher === null ||
      plainRecord(integrity.publisher)) &&
    (integrity.build === undefined || plainRecord(integrity.build))
  if (!pluginIntegrity && !declarativeIntegrity) {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has an invalid integrity.json`,
    )
  }
  const artifactKind = pluginIntegrity ? "plugin" : "declarative"
  const integritySchemaVersion = pluginIntegrity ? 2 : 1
  const artifactFingerprint = pluginIntegrity
    ? integrity.artifactFingerprint
    : declarativeArtifactFingerprint
  const contributionsSha256 = pluginIntegrity
    ? integrity.contributionsHash
    : null
  const files = Object.entries(integrity.files)
    .sort(([left], [right]) => compareCanonicalText(left, right))
    .map(([relativePath, expected]) => {
      const normalizedExpected = pluginIntegrity
        ? expected
        : typeof expected === "string"
          ? {
              sha256: decodedSha256Address(expected),
              bytes: null,
            }
          : null
      if (
        !plainRecord(normalizedExpected) ||
        (pluginIntegrity &&
          !hasOnlyKeys(normalizedExpected, ["sha256", "bytes"])) ||
        typeof normalizedExpected.sha256 !== "string" ||
        !Sha256HexPattern.test(normalizedExpected.sha256) ||
        (normalizedExpected.bytes !== null &&
          (!Number.isSafeInteger(normalizedExpected.bytes) ||
            normalizedExpected.bytes < 0))
      ) {
        throw new Error(
          `Prepared artifact ${artifactRelativePath} has an invalid integrity entry ${relativePath}`,
        )
      }
      return ordinaryPreparedFile({
        artifactRoot: input.artifactRoot,
        artifactRelativePath,
        relativePath,
        expected: normalizedExpected,
      })
    })
  if (files.length === 0) {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has an empty integrity file roster`,
    )
  }
  const contributions = files.find(
    (file) => file.relativePath === "contributions.json",
  )
  if (pluginIntegrity && contributions?.sha256 !== contributionsSha256) {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has a skewed contributions identity`,
    )
  }
  if (
    declarativeIntegrity &&
    (integrity.files["plugin.json"] !== integrity.manifestHash ||
      integrity.files["bundle.json"] !== integrity.bundleHash)
  ) {
    throw new Error(
      `Prepared artifact ${artifactRelativePath} has a skewed declarative manifest identity`,
    )
  }
  verifyPreparedSourceNamespaces({
    artifactRoot: input.artifactRoot,
    artifactRelativePath,
    files,
  })
  return {
    artifactRelativePath,
    artifactKind,
    integritySchemaVersion,
    artifactFingerprint,
    contributionsSha256,
    integrity,
    integrityBytes,
    integrityMode: desiredCanonicalMode(integrityInfo),
    files,
  }
}

function nativeHelperDeclarations(artifactRoot) {
  const manifestPath = path.join(artifactRoot, "plugin.json")
  if (!fs.existsSync(manifestPath)) return []
  const manifestBytes = fs.readFileSync(manifestPath)
  const sidecars = JSON.parse(manifestBytes.toString("utf8")).sidecars ?? []
  const nativeSidecars = sidecars.filter(
    (sidecar) => sidecar.nativeHelper !== undefined,
  )
  if (nativeSidecars.length > 0) {
    const integrity = JSON.parse(
      fs.readFileSync(path.join(artifactRoot, "integrity.json"), "utf8"),
    )
    if (integrity.files?.["plugin.json"]?.sha256 !== sha256(manifestBytes))
      throw new Error(
        "Native helper declaration is not bound to portable plugin integrity",
      )
  }
  return nativeSidecars
    .filter((sidecar) => sidecar.nativeHelper !== undefined)
    .map((sidecar) => {
      const helper = sidecar.nativeHelper
      const segments =
        typeof sidecar.ref === "string" ? sidecar.ref.split("/") : []
      if (
        !Sha256HexPattern.test(sidecar.expectedHash ?? "") ||
        !plainRecord(helper) ||
        !["darwin", "linux", "win32"].includes(helper.platform) ||
        !Array.isArray(helper.architectures) ||
        helper.architectures.length === 0 ||
        helper.architectures.some(
          (architecture) => !["arm64", "x64"].includes(architecture),
        ) ||
        new Set(helper.architectures).size !== helper.architectures.length ||
        segments.length === 0 ||
        segments.some(
          (segment) => !segment || segment === "." || segment === "..",
        ) ||
        /[\\:\0]/u.test(sidecar.ref) ||
        typeof helper.executableRelativePath !== "string" ||
        helper.executableRelativePath
          .split("/")
          .some((segment) => !segment || segment === "." || segment === "..") ||
        /[\\:\0]/u.test(helper.executableRelativePath)
      ) {
        throw new Error(
          "Native helper declaration has invalid target or payload identity",
        )
      }
      return {
        ...sidecar,
        relativePath: `native-helpers/${sidecar.expectedHash}/${segments.at(-1)}`,
      }
    })
}

function verifyNativeHelperTree(root, expectedHash) {
  const canonicalRoot = fs.realpathSync(root)
  if (canonicalRoot !== root)
    throw new Error("Native helper root traverses a symbolic link")
  const entries = []
  const visited = new Set()
  function visit(filePath, relativePath) {
    const canonical = fs.realpathSync(filePath)
    const relative = path.relative(canonicalRoot, canonical)
    if (
      path.isAbsolute(relative) ||
      relative === ".." ||
      relative.startsWith(`..${path.sep}`)
    )
      throw new Error("Native helper escapes its admitted tree")
    const info = fs.statSync(filePath)
    if (info.isDirectory()) {
      if (visited.has(canonical))
        throw new Error("Native helper contains a directory cycle")
      visited.add(canonical)
      entries.push(["directory", relativePath])
      for (const name of fs
        .readdirSync(filePath)
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0)))
        visit(
          path.join(filePath, name),
          relativePath === "." ? name : `${relativePath}/${name}`,
        )
      visited.delete(canonical)
    } else if (info.isFile()) {
      entries.push([
        "file",
        relativePath,
        createHash("sha256").update(fs.readFileSync(filePath)).digest("hex"),
      ])
    } else
      throw new Error("Native helper contains an unsupported filesystem entry")
  }
  visit(root, ".")
  if (
    createHash("sha256").update(sharedCanonicalJson(entries)).digest("hex") !==
    expectedHash
  )
    throw new Error("Native helper tree digest does not match its declaration")
}

export function stagePreparedProductPluginAuthority(input) {
  const productRoot = fs.realpathSync(path.resolve(input.productRoot))
  const preparationPlan = planProductPluginArtifactRoots({
    document: input.document,
    productRoot,
  })
  let authorityRoot = path.resolve(input.authorityRoot)
  if (fs.existsSync(authorityRoot)) {
    throw new Error(`Prepared authority root already exists: ${authorityRoot}`)
  }
  fs.mkdirSync(path.join(authorityRoot, "bundles"), {
    recursive: true,
    mode: 0o755,
  })
  authorityRoot = fs.realpathSync(authorityRoot)
  fs.chmodSync(authorityRoot, 0o755)
  fs.chmodSync(path.join(authorityRoot, "bundles"), 0o755)
  const fingerprints = new Set()
  for (const artifactRoot of preparationPlan.artifactRoots) {
    const source = preparedArtifactSource({
      productRoot,
      artifactRoot,
    })
    if (fingerprints.has(source.artifactFingerprint)) {
      throw new Error(
        `Prepared authority contains duplicate fingerprint ${source.artifactFingerprint}`,
      )
    }
    fingerprints.add(source.artifactFingerprint)
    const targetRoot = path.join(
      authorityRoot,
      "bundles",
      source.artifactFingerprint,
    )
    for (const helper of nativeHelperDeclarations(artifactRoot)) {
      const sourcePath = path.join(artifactRoot, helper.relativePath)
      verifyNativeHelperTree(sourcePath, helper.expectedHash)
      const destination = path.join(authorityRoot, helper.relativePath)
      if (!fs.existsSync(destination)) {
        fs.mkdirSync(path.dirname(destination), {
          recursive: true,
          mode: 0o755,
        })
        fs.cpSync(sourcePath, destination, {
          recursive: true,
          dereference: false,
          verbatimSymlinks: true,
          preserveTimestamps: true,
        })
      }
      verifyNativeHelperTree(destination, helper.expectedHash)
    }
    fs.mkdirSync(targetRoot, { recursive: true, mode: 0o755 })
    fs.chmodSync(targetRoot, 0o755)
    for (const file of [
      ...source.files,
      {
        relativePath: "integrity.json",
        mode: source.integrityMode,
      },
    ]) {
      const targetPath = path.join(targetRoot, file.relativePath)
      fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o755 })
      let directory = path.dirname(targetPath)
      while (directory.startsWith(targetRoot)) {
        fs.chmodSync(directory, 0o755)
        if (directory === targetRoot) break
        directory = path.dirname(directory)
      }
      fs.copyFileSync(path.join(artifactRoot, file.relativePath), targetPath)
      fs.chmodSync(targetPath, Number.parseInt(file.mode, 8))
    }
  }
  return authorityRoot
}

export function inventoryPreparedProductPluginAuthority(input) {
  const productRoot = fs.realpathSync(path.resolve(input.productRoot))
  const distributionPath = fs.realpathSync(path.resolve(input.distributionPath))
  const authorityRoot = fs.realpathSync(path.resolve(input.authorityRoot))
  const preparationPlan = planProductPluginArtifactRoots({
    document: input.document,
    productRoot,
  })
  const distributionRoots = new Set(preparationPlan.distributionRoots)
  const marketplaceRoots = new Set(preparationPlan.marketplaceRoots)
  const artifacts = preparationPlan.artifactRoots.map((artifactRoot) => {
    const source = preparedArtifactSource({ productRoot, artifactRoot })
    const authorityRelativeRoot = `bundles/${source.artifactFingerprint}`
    const stagedRoot = path.join(authorityRoot, authorityRelativeRoot)
    const tree = walkOrdinaryTree(stagedRoot)
    const expectedFiles = [
      ...source.files,
      {
        relativePath: "integrity.json",
        sha256: sha256(source.integrityBytes),
        bytes: source.integrityBytes.byteLength,
        mode: source.integrityMode,
      },
    ].sort((left, right) =>
      compareCanonicalText(left.relativePath, right.relativePath),
    )
    const expectedDirectories = expectedDirectoryRoster(expectedFiles)
    if (canonicalJson(tree.files) !== canonicalJson(expectedFiles)) {
      const mismatchIndex = Math.max(
        0,
        Array.from(
          { length: Math.max(tree.files.length, expectedFiles.length) },
          (_, index) => index,
        ).find(
          (index) =>
            canonicalJson(tree.files[index]) !==
            canonicalJson(expectedFiles[index]),
        ) ?? 0,
      )
      throw new Error(
        `Prepared authority ${source.artifactRelativePath} has a missing, extra, mutated, or mode-skewed file at ${tree.files[mismatchIndex]?.relativePath ?? expectedFiles[mismatchIndex]?.relativePath ?? "<unknown>"}: expected ${canonicalJson(expectedFiles[mismatchIndex])}, observed ${canonicalJson(tree.files[mismatchIndex])}`,
      )
    }
    if (
      canonicalJson(tree.directories) !== canonicalJson(expectedDirectories)
    ) {
      throw new Error(
        `Prepared authority ${source.artifactRelativePath} has a missing, extra, or mode-skewed directory`,
      )
    }
    return {
      relativePath: source.artifactRelativePath,
      authorityRelativeRoot,
      roles: [
        ...(distributionRoots.has(artifactRoot) ? ["built-in"] : []),
        ...(marketplaceRoots.has(artifactRoot) ? ["marketplace"] : []),
      ],
      artifactKind: source.artifactKind,
      integritySchemaVersion: source.integritySchemaVersion,
      artifactFingerprint: source.artifactFingerprint,
      integritySha256: sha256(source.integrityBytes),
      integrityMode: source.integrityMode,
      contributionsSha256: source.contributionsSha256,
      fileCount: tree.files.length,
      directoryCount: tree.directories.length,
      logicalBytes: tree.files.reduce((total, file) => total + file.bytes, 0),
      fileRosterSha256: sha256(canonicalJson(tree.files)),
      directoryRosterSha256: sha256(canonicalJson(tree.directories)),
    }
  })
  const helpers = preparationPlan.artifactRoots.flatMap(
    nativeHelperDeclarations,
  )
  const expectedNativeRoots = [
    ...new Set(helpers.map((helper) => helper.relativePath)),
  ].sort(compareCanonicalText)
  for (const helper of helpers)
    verifyNativeHelperTree(
      path.join(authorityRoot, helper.relativePath),
      helper.expectedHash,
    )
  const observedNativeRoots = fs.existsSync(
    path.join(authorityRoot, "native-helpers"),
  )
    ? fs
        .readdirSync(path.join(authorityRoot, "native-helpers"))
        .flatMap((digest) =>
          fs
            .readdirSync(path.join(authorityRoot, "native-helpers", digest))
            .map((name) => `native-helpers/${digest}/${name}`),
        )
        .sort()
    : []
  if (canonicalJson(expectedNativeRoots) !== canonicalJson(observedNativeRoots))
    throw new Error(
      "Prepared authority native helper roster differs from its declarations",
    )
  const entireTree = walkOrdinaryTree(authorityRoot, true)
  const expectedRoots = helpers.length
    ? ["bundles", "native-helpers"]
    : ["bundles"]
  if (
    canonicalJson(fs.readdirSync(authorityRoot).sort()) !==
    canonicalJson(expectedRoots)
  ) {
    throw new Error(
      helpers.length
        ? "Prepared authority root contains undeclared resources"
        : "Prepared authority root must contain only bundles",
    )
  }
  const expectedBundleRoots = artifacts
    .map((artifact) => artifact.authorityRelativeRoot)
    .sort((left, right) => compareCanonicalText(left, right))
  const observedBundleRoots = fs
    .readdirSync(path.join(authorityRoot, "bundles"))
    .map((fingerprint) => `bundles/${fingerprint}`)
    .sort((left, right) => compareCanonicalText(left, right))
  if (
    canonicalJson(observedBundleRoots) !== canonicalJson(expectedBundleRoots)
  ) {
    throw new Error("Prepared authority has a missing or extra bundle root")
  }
  const builtInArtifacts = artifacts.filter((artifact) =>
    artifact.roles.includes("built-in"),
  )
  const distributionRelativePath = path
    .relative(productRoot, distributionPath)
    .split(path.sep)
    .join("/")
  const report = {
    schemaVersion: "outer.prepared-product-plugin-authority.v1",
    productId: input.document.identity.id,
    distributionRelativePath,
    distributionCount: preparationPlan.distributionRoots.length,
    marketplaceCount: preparationPlan.marketplaceRoots.length,
    overlapCount: preparationPlan.overlapCount,
    artifactCount: artifacts.length,
    builtInArtifactCount: builtInArtifacts.length,
    authorityFileCount: entireTree.files.length,
    authorityDirectoryCount: entireTree.directories.length,
    authorityLogicalBytes: entireTree.files.reduce(
      (total, file) => total + file.bytes,
      0,
    ),
    authorityTreeSha256: sha256(canonicalJson(entireTree)),
    artifactAuthoritySha256: sha256(canonicalJson(artifacts)),
    builtInArtifactAuthoritySha256: sha256(canonicalJson(builtInArtifacts)),
    artifacts,
  }
  return report
}

function containedArtifactRoot(input) {
  const { label, productRoot, relativePath } = input
  if (
    typeof relativePath !== "string" ||
    !relativePath.trim() ||
    relativePath.includes("\\")
  ) {
    throw new Error(`${label} must be a canonical relative path.`)
  }
  const artifactRoot = path.resolve(productRoot, relativePath)
  const relativeRoot = path.relative(productRoot, artifactRoot)
  const canonicalRelativeRoot = relativeRoot.split(path.sep).join("/")
  if (relativePath !== canonicalRelativeRoot) {
    throw new Error(
      `${label} must be a canonical relative path: ${relativePath}`,
    )
  }
  if (
    !relativeRoot ||
    relativeRoot.startsWith("..") ||
    path.isAbsolute(relativeRoot) ||
    relativeRoot.split(path.sep).some((segment) => !segment || segment === ".")
  ) {
    throw new Error(`${label} escapes its configured root: ${relativePath}`)
  }
  if (
    !fs.existsSync(artifactRoot) ||
    !fs.statSync(artifactRoot).isDirectory()
  ) {
    throw new Error(`${label} is unavailable: ${relativePath}`)
  }
  const canonicalArtifactRoot = fs.realpathSync(artifactRoot)
  const canonicalRealRelativeRoot = path.relative(
    productRoot,
    canonicalArtifactRoot,
  )
  if (
    canonicalArtifactRoot !== artifactRoot ||
    !canonicalRealRelativeRoot ||
    canonicalRealRelativeRoot.startsWith("..") ||
    path.isAbsolute(canonicalRealRelativeRoot)
  ) {
    throw new Error(
      `${label} must not traverse a symbolic link: ${relativePath}`,
    )
  }
  return artifactRoot
}

function planProductPluginArtifactRoots(input) {
  const productRoot = fs.realpathSync(path.resolve(input.productRoot))
  const distributionRoots = []
  const marketplaceRoots = []
  if (input.document.marketplaceCatalog !== null) {
    const catalogPath = path.resolve(
      productRoot,
      input.document.marketplaceCatalog,
    )
    const relativeCatalogPath = path.relative(productRoot, catalogPath)
    const canonicalRelativeCatalogPath = relativeCatalogPath
      .split(path.sep)
      .join("/")
    if (
      !relativeCatalogPath ||
      relativeCatalogPath.startsWith("..") ||
      path.isAbsolute(relativeCatalogPath) ||
      input.document.marketplaceCatalog !== canonicalRelativeCatalogPath ||
      path.basename(catalogPath) !== "marketplace.json" ||
      !fs.existsSync(catalogPath) ||
      !fs.statSync(catalogPath).isFile() ||
      fs.realpathSync(catalogPath) !== catalogPath
    ) {
      throw new Error(
        `Product marketplace catalog is unavailable or traverses a symbolic link: ${input.document.marketplaceCatalog}`,
      )
    }
    const catalog = JSON.parse(fs.readFileSync(catalogPath, "utf8"))
    const allowedCatalogKeys = new Set([
      "schemaVersion",
      "displayName",
      "bundles",
    ])
    if (
      !plainRecord(catalog) ||
      Object.keys(catalog).some((key) => !allowedCatalogKeys.has(key)) ||
      catalog.schemaVersion !== 1 ||
      !Predicate.isString(catalog.displayName) ||
      !catalog.displayName.trim() ||
      !Array.isArray(catalog.bundles) ||
      catalog.bundles.length === 0
    ) {
      throw new Error(`Invalid product marketplace catalog ${catalogPath}`)
    }
    const seenCatalogRoots = new Set()
    for (const [index, entry] of catalog.bundles.entries()) {
      if (
        !entry ||
        typeof entry !== "object" ||
        Array.isArray(entry) ||
        Object.keys(entry).some(
          (key) => key !== "path" && key !== "checksum",
        ) ||
        typeof entry.path !== "string" ||
        (entry.checksum !== undefined && typeof entry.checksum !== "string")
      ) {
        throw new Error(`Invalid marketplace bundle entry ${index}`)
      }
      const artifactRoot = containedArtifactRoot({
        productRoot,
        relativePath: entry.path,
        label: `Marketplace bundle entry ${index}`,
      })
      if (seenCatalogRoots.has(artifactRoot)) {
        throw new Error(`Duplicate marketplace bundle root ${entry.path}`)
      }
      seenCatalogRoots.add(artifactRoot)
      distributionRoots.push(artifactRoot)
    }
  }

  const artifactRoots = [
    ...new Set([...distributionRoots, ...marketplaceRoots]),
  ].sort((left, right) =>
    compareCanonicalText(
      path.relative(productRoot, left),
      path.relative(productRoot, right),
    ),
  )
  return {
    artifactRoots,
    distributionRoots,
    marketplaceRoots,
    overlapCount:
      distributionRoots.length + marketplaceRoots.length - artifactRoots.length,
  }
}
