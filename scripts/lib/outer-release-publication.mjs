const SHA256_PATTERN = /^sha256:[a-f0-9]{64}$/u
const SOURCE_COMMIT_PATTERN = /^[a-f0-9]{40}$/u

function fail(message) {
  throw new Error(`Outer publication refused: ${message}`)
}

function exactUnique(values, identity, label) {
  const seen = new Set()
  for (const value of values) {
    const key = identity(value)
    if (typeof key !== "string" || !key || seen.has(key)) {
      fail(`${label} contains a missing or duplicate identity.`)
    }
    seen.add(key)
  }
}

function requireDigest(value, label) {
  if (typeof value !== "string" || !SHA256_PATTERN.test(value)) {
    fail(`${label} must be a SHA-256 content address.`)
  }
  return value
}

export function releaseSourceLine(sourceCommit) {
  return `Source commit: ${sourceCommit}`
}

function assertReleaseIdentity(expected, release) {
  if (
    release.tagName !== expected.tag ||
    release.targetCommitish !== expected.releaseTarget
  ) {
    fail(
      `the release is bound to ${String(release.tagName)} at ${String(release.targetCommitish)}, not ${expected.tag} at ${expected.releaseTarget}.`,
    )
  }
  if (
    typeof release.body !== "string" ||
    !release.body
      .split(/\r?\n/u)
      .includes(releaseSourceLine(expected.sourceCommit))
  ) {
    fail(
      `the release body does not record ${releaseSourceLine(expected.sourceCommit)}.`,
    )
  }
}

export function assertSourceBoundDraft(expected, draft) {
  if (!draft || typeof draft !== "object") {
    fail("the exact source-bound draft does not exist.")
  }
  if (draft.isDraft !== true) {
    fail("the selected release is already public.")
  }
  assertReleaseIdentity(expected, draft)
}

function assertPublishedRelease(expected, release) {
  if (!release || typeof release !== "object" || release.isDraft !== false) {
    fail("the final release is not public.")
  }
  assertReleaseIdentity(expected, release)
}

function planPublicationActions(input) {
  const { expected, actual } = input
  if (
    typeof expected?.version !== "string" ||
    expected.tag !== `outer-v${expected.version}` ||
    !SOURCE_COMMIT_PATTERN.test(expected.sourceCommit ?? "") ||
    typeof expected.releaseTarget !== "string" ||
    !expected.releaseTarget ||
    !["latest", "beta"].includes(expected.channel) ||
    !Array.isArray(expected.assets)
  ) {
    fail("expected release identity is invalid.")
  }
  exactUnique(expected.assets, (entry) => entry.name, "asset roster")
  const expectedAssetNames = new Set(expected.assets.map((entry) => entry.name))
  for (const actualAssetName of Object.keys(actual.assets ?? {})) {
    if (!expectedAssetNames.has(actualAssetName)) {
      fail(`release draft contains unexpected asset ${actualAssetName}.`)
    }
  }

  const actions = []
  for (const asset of expected.assets) {
    requireDigest(asset.sha256, `${asset.name} asset digest`)
    if (typeof asset.path !== "string" || !asset.path) {
      fail(`asset ${asset.name} has no local path.`)
    }
    const remoteDigest = actual.assets?.[asset.name] ?? null
    if (remoteDigest === null) {
      actions.push({ type: "uploadAsset", asset })
    } else if (remoteDigest !== asset.sha256) {
      fail(`release asset ${asset.name} has a mismatched digest.`)
    }
  }

  if (actual.tagCommit !== null && actual.tagCommit !== expected.sourceCommit) {
    fail("source tag points at a different commit.")
  }
  return actions
}

export function planOuterReleasePublication(input) {
  assertSourceBoundDraft(input.expected, input.actual?.draft)
  return planPublicationActions(input)
}

export function assertPublishedReleaseComplete(input) {
  assertPublishedRelease(input.expected, input.actual?.draft)
  const actions = planPublicationActions(input)
  if (actions.length > 0) {
    fail(
      `the public release is incomplete: ${actions.map((action) => action.type).join(", ")}.`,
    )
  }
}

export function assertOuterReleaseReadyToPublish(input) {
  const actions = planOuterReleasePublication(input)
  if (actions.length > 0) {
    fail(
      `publication state is incomplete: ${actions.map((action) => action.type).join(", ")}.`,
    )
  }
}
