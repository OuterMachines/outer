import { createPublicKey, verify } from "node:crypto"

const RELEASE_TAG = /^outer-v(\d+)\.(\d+)\.(\d+)(?:-beta\.([1-9]\d*))?$/u
const BASE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/u
const SOURCE_COMMIT = /^[0-9a-f]{40}$/u

function fail(message) {
  throw new Error(`Release refused: ${message}`)
}

export function releaseTag(version) {
  return `outer-v${version}`
}

export function parseReleaseTag(tag) {
  const match = RELEASE_TAG.exec(tag)
  if (!match) return undefined
  const base = `${Number(match[1])}.${Number(match[2])}.${Number(match[3])}`
  const beta = match[4] === undefined ? undefined : Number(match[4])
  return {
    tag,
    base,
    beta,
    version: beta === undefined ? base : `${base}-beta.${beta}`,
    parts: [Number(match[1]), Number(match[2]), Number(match[3])],
  }
}

export function parseBaseVersion(version) {
  const match = BASE_VERSION.exec(version ?? "")
  if (!match) fail(`${String(version)} is not a x.y.z base version.`)
  return [Number(match[1]), Number(match[2]), Number(match[3])]
}

function compareParts(left, right) {
  for (let index = 0; index < 3; index += 1)
    if (left[index] !== right[index]) return left[index] - right[index]
  return 0
}

export function compareReleases(left, right) {
  return (
    compareParts(left.parts, right.parts) ||
    (left.beta ?? Number.MAX_SAFE_INTEGER) -
      (right.beta ?? Number.MAX_SAFE_INTEGER)
  )
}

function nextPatch(base) {
  const [major, minor, patch] = parseBaseVersion(base)
  return `${major}.${minor}.${patch + 1}`
}

export function knownReleases(entries) {
  return entries
    .map((entry) => {
      const parsed = parseReleaseTag(entry.tag)
      return parsed === undefined
        ? undefined
        : { ...parsed, public: entry.public }
    })
    .filter((entry) => entry !== undefined)
    .sort(compareReleases)
}

export function stableRelease(releases, base) {
  return releases.find(
    (release) => release.beta === undefined && release.base === base,
  )
}

export function newestPublicBeta(releases) {
  const beta = releases
    .filter((release) => release.beta !== undefined && release.public)
    .at(-1)
  if (beta === undefined) return undefined
  const newestStable = releases
    .filter((release) => release.beta === undefined)
    .at(-1)
  if (newestStable !== undefined && compareReleases(beta, newestStable) < 0)
    return undefined
  return beta
}

export function nextBetaVersion(input) {
  const betas = input.releases.filter((release) => release.beta !== undefined)
  const stables = input.releases.filter((release) => release.beta === undefined)
  const newestBeta = betas.at(-1)
  const newestStable = stables.at(-1)
  let base = input.base
  if (base === undefined) {
    if (
      newestBeta !== undefined &&
      stableRelease(input.releases, newestBeta.base) === undefined &&
      (newestStable === undefined ||
        compareReleases(newestBeta, newestStable) > 0)
    )
      base = newestBeta.base
    else if (newestBeta !== undefined || newestStable !== undefined) {
      const newest = [newestBeta, newestStable]
        .filter((release) => release !== undefined)
        .sort(compareReleases)
        .at(-1)
      base = nextPatch(newest.base)
    } else base = input.fallbackBase
  }
  parseBaseVersion(base)
  if (stableRelease(input.releases, base) !== undefined)
    fail(
      `${releaseTag(base)} is already released; pass --base <x.y.z> for a newer base.`,
    )
  const used = betas
    .filter((release) => release.base === base)
    .map((release) => release.beta)
  return `${base}-beta.${used.length === 0 ? 1 : Math.max(...used) + 1}`
}

export function releaseSourceFromManifest(input) {
  const publicKey = createPublicKey(input.publicKeyPem)
  const signature = Buffer.from(input.signatureText.trim(), "base64")
  if (
    publicKey.asymmetricKeyType !== "ed25519" ||
    signature.byteLength !== 64 ||
    !verify(null, input.manifestBytes, publicKey, signature)
  )
    fail(`the signed manifest of ${input.tag} does not verify.`)
  const manifest = JSON.parse(Buffer.from(input.manifestBytes).toString("utf8"))
  if (
    manifest.release?.tag !== input.tag ||
    !SOURCE_COMMIT.test(manifest.release?.sourceCommit ?? "")
  )
    fail(`the signed manifest of ${input.tag} names another release.`)
  return {
    tag: manifest.release.tag,
    version: manifest.release.version,
    sourceCommit: manifest.release.sourceCommit,
  }
}
