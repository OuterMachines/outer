import { Effect, FileSystem, Path } from "effect"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { capture, run, succeeded } from "#outer-local-release-build"
import {
  standalonePackageFiles,
  type StandalonePackage,
} from "#outer-standalone-package"

const PUBLIC_MIRROR_MARKER = "Outer-Public-Mirror: snapshot-v1"
export const MIRROR_BETA_BRANCH = "beta"
export const MIRROR_STABLE_BRANCH = "main"

export type MirrorSource = {
  readonly subtree: string | undefined
  readonly ignoreFile: string
  readonly standalone?: StandalonePackage
}

export const OUTER_MIRROR_SOURCE: MirrorSource = {
  subtree: undefined,
  ignoreFile: ".mirrorignore",
}

export const PLUGINS_MIRROR_SOURCE: MirrorSource = {
  subtree: "capabilities/plugins",
  ignoreFile: "capabilities/plugins/.mirrorignore",
}

export const FLAUXDE_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/flauxde",
  ignoreFile: "packages/flauxde/.mirrorignore",
  standalone: { rootTools: ["@effect/tsgo", "@types/bun"] },
}

export const TERMINALS_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/terminals",
  ignoreFile: "packages/terminals/.mirrorignore",
  standalone: { rootTools: [] },
}

export const HOLO_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/holo",
  ignoreFile: "packages/holo/.mirrorignore",
  standalone: { rootTools: [] },
}

export const CRYO_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/cryo",
  ignoreFile: "packages/cryo/.mirrorignore",
  standalone: { rootTools: [] },
}

export const VOLUME_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/volume",
  ignoreFile: "packages/volume/.mirrorignore",
  standalone: { rootTools: [] },
}

export const VISOR_MIRROR_SOURCE: MirrorSource = {
  subtree: "packages/visor",
  ignoreFile: "packages/visor/.mirrorignore",
  standalone: { rootTools: [] },
}

export const publicMirrorDestination = (repository: {
  readonly fullName: string
}) => `https://github.com/${repository.fullName}.git`

const git = (
  cwd: string,
  args: ReadonlyArray<string>,
  options: {
    readonly input?: string
    readonly allowed?: ReadonlyArray<number>
  } = {},
) =>
  Effect.gen(function* () {
    const result = yield* capture(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.excludesFile=/dev/null",
        ...args,
      ],
      {
        cwd,
        purpose: "release_publisher",
        launchDeclaration: { GIT_INDEX_FILE: undefined },
        ...(options.input === undefined ? {} : { input: options.input }),
      },
    )
    if (
      result.status === null ||
      !(options.allowed ?? [0]).includes(result.status)
    )
      return yield* Effect.fail(
        new Error(`git ${args[0]} failed: ${result.stderr.trim()}`),
      )
    return result
  })

const trialMirrorRefused = (destination: string, why: string) =>
  new Error(
    `--mirror ${destination} ${why}. A mirror is for trial runs, so --mirror takes only a local path or a file:// URL to an existing bare repository.`,
  )

export const trialMirrorDestination = (input: {
  readonly repoRoot: string
  readonly destination: string
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const given = input.destination
    const refused = (why: string) => Effect.fail(trialMirrorRefused(given, why))
    const local = given.startsWith("file://")
      ? yield* Effect.try({
          try: () => fileURLToPath(given),
          catch: () => trialMirrorRefused(given, "is not a local file URL"),
        })
      : /^[^/]*:/u.test(given) || given.includes("://")
        ? yield* refused("is not on this computer")
        : path.resolve(given)
    const real = yield* fs
      .realPath(local)
      .pipe(Effect.mapError(() => trialMirrorRefused(given, "does not exist")))
    const repository = yield* git(
      real,
      ["rev-parse", "--is-bare-repository", "--absolute-git-dir"],
      { allowed: [0, 128] },
    )
    const [bare, gitDir] = repository.stdout.trim().split("\n")
    if (repository.status !== 0 || bare !== "true" || gitDir !== real)
      return yield* refused("is not the folder of a bare repository")
    const checkRewritesIn = (checkCwd: string) =>
      Effect.gen(function* () {
        const fetchedFrom = yield* git(checkCwd, [
          "ls-remote",
          "--get-url",
          real,
        ])
        if (fetchedFrom.stdout.trim() !== real)
          return yield* refused(
            `is rewritten by a url.<base>.insteadOf setting to ${fetchedFrom.stdout.trim()}`,
          )
        const pushRewrites = yield* git(
          checkCwd,
          ["config", "--null", "--get-regexp", "^url\\..*\\.pushinsteadof$"],
          { allowed: [0, 1] },
        )
        for (const entry of pushRewrites.stdout.split("\0")) {
          if (entry === "") continue
          const sep = entry.indexOf("\n")
          if (sep === -1) continue
          const key = entry.slice(0, sep)
          const prefix = entry.slice(sep + 1)
          if (prefix !== "" && real.startsWith(prefix))
            return yield* refused(`is rewritten for pushing by ${key}`)
        }
        return yield* Effect.void
      })
    yield* checkRewritesIn(input.repoRoot)
    yield* Effect.scoped(
      Effect.gen(function* () {
        const scratch = yield* fs.makeTempDirectoryScoped({
          prefix: "outer-mirror-check-",
        })
        yield* git(scratch, ["init", "--quiet"])
        yield* checkRewritesIn(scratch)
      }),
    )
    return real
  })

const nulSeparated = (text: string) => text.split("\0").filter(Boolean)

const scratchRepository = (repoRoot: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const mirror = yield* fs.makeTempDirectoryScoped({
      prefix: "outer-public-mirror-",
    })
    const objects = (yield* git(repoRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "objects",
    ])).stdout.trim()
    yield* git(mirror, ["init", "--quiet"])
    yield* fs.writeFileString(
      path.join(mirror, ".git", "objects", "info", "alternates"),
      `${objects}\n`,
    )
    return mirror
  })

const remoteBranchHead = (input: {
  readonly mirror: string
  readonly destination: string
  readonly branch: string
}) =>
  Effect.gen(function* () {
    const ref = `refs/heads/${input.branch}`
    const advertised = yield* git(
      input.mirror,
      ["ls-remote", "--exit-code", input.destination, ref],
      { allowed: [0, 2] },
    )
    if (advertised.status !== 0) return undefined
    yield* git(input.mirror, [
      "fetch",
      "--quiet",
      "--no-tags",
      input.destination,
      ref,
    ])
    return (yield* git(input.mirror, ["rev-parse", "FETCH_HEAD"])).stdout.trim()
  })

const mirrorAuthor = (repoRoot: string) =>
  Effect.gen(function* () {
    const name = (yield* git(repoRoot, ["config", "user.name"], {
      allowed: [0, 1],
    })).stdout.trim()
    const email = (yield* git(repoRoot, ["config", "user.email"], {
      allowed: [0, 1],
    })).stdout.trim()
    if (name === "" || email === "")
      return yield* Effect.fail(
        new Error(
          "Git user.name and user.email must be configured to publish a public mirror snapshot.",
        ),
      )
    return ["-c", `user.name=${name}`, "-c", `user.email=${email}`] as const
  })

const madeByMirror = (mirror: string, commit: string) =>
  git(mirror, ["show", "-s", "--format=%B", commit]).pipe(
    Effect.map((result) =>
      result.stdout.split("\n").includes(PUBLIC_MIRROR_MARKER),
    ),
  )

const isAncestor = (mirror: string, older: string, newer: string) =>
  git(mirror, ["merge-base", "--is-ancestor", older, newer], {
    allowed: [0, 1],
  }).pipe(Effect.map((result) => result.status === 0))

const standaloneSnapshotFiles = (input: {
  readonly repoRoot: string
  readonly mirror: string
  readonly sourceCommit: string
  readonly subtree: string | undefined
  readonly files: ReadonlyArray<string>
  readonly standalone: StandalonePackage
}) =>
  Effect.gen(function* () {
    if (input.subtree === undefined)
      return yield* Effect.fail(
        new Error("Only a subtree snapshot can stand alone as a package."),
      )
    const files = yield* standalonePackageFiles({
      subtree: input.subtree,
      files: input.files,
      standalone: input.standalone,
      read: (file) =>
        git(input.repoRoot, ["show", `${input.sourceCommit}:${file}`]).pipe(
          Effect.map((result) => result.stdout),
        ),
    })
    for (const file of files) {
      const blob = (yield* git(input.mirror, ["hash-object", "-w", "--stdin"], {
        input: file.content,
      })).stdout.trim()
      yield* git(input.mirror, [
        "update-index",
        "--add",
        "--cacheinfo",
        `100644,${blob},${file.path}`,
      ])
    }
    return files.map((file) => file.path)
  })

const ALLOWED_PLACEHOLDER_USERS = new Set([
  "alice",
  "aster",
  "bob",
  "demo",
  "example",
  "fixture",
  "linuxbrew",
  "person",
  "private",
  "prompt",
  "runner",
  "user",
  "you",
])

const FORBIDDEN_FILE_RULES: ReadonlyArray<{
  readonly reason: string
  readonly pattern: RegExp
}> = [
  {
    reason: "environment file",
    pattern: /^\.env(?:\.(?!template$|example$|sample$).+)?$/iu,
  },
  {
    reason: "local credential or OS metadata file",
    pattern: /^\.(?:npmrc|netrc|pypirc|DS_Store)$/u,
  },
  {
    reason: "SSH private key file",
    pattern: /^id_(?:rsa|ed25519|ecdsa|dsa)$/u,
  },
  {
    reason: "key store, database or capture file",
    pattern: /\.(?:p12|pfx|jks|keystore|mobileprovision|sqlite|sqlite3|har)$/iu,
  },
  {
    reason: "service credentials file",
    pattern: /^(?:credentials\.json|service[-_]?account.*\.json)$/iu,
  },
]

const SECRET_LINE_RULES: ReadonlyArray<{
  readonly reason: string
  readonly pattern: RegExp
  readonly allow?: (file: string, match: string) => boolean
}> = [
  {
    reason: "AWS access key",
    pattern: /\b(?:AKIA|ASIA|ABIA|ACCA)[0-9A-Z]{16}\b/gu,
  },
  {
    reason: "GitHub token",
    pattern:
      /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu,
    allow: (file, match) =>
      file.startsWith("products/outer/scenarios/") &&
      match.includes("KeyOfThePerson0123456789"),
  },
  {
    reason: "Google API key or OAuth client secret",
    pattern: /\b(?:AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{20,})\b/gu,
  },
  {
    reason: "Slack token",
    pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/gu,
    allow: (file, match) =>
      file === "packages/environment-driver/src/slack-site.ts" &&
      /^xox[bp]-outer-fake-slack\b/u.test(match),
  },
  {
    reason: "Slack webhook URL",
    pattern: /https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+/gu,
  },
  {
    reason: "Discord webhook URL",
    pattern:
      /https:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/[0-9]+\/[A-Za-z0-9_-]+/gu,
  },
  {
    reason: "Stripe live key",
    pattern: /\b[srp]k_live_[0-9A-Za-z]{20,}\b/gu,
  },
  {
    reason: "npm access token",
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/gu,
  },
  {
    reason: "OpenAI or Anthropic API key",
    pattern: /\bsk-(?:proj|ant-api[0-9]{2})-[A-Za-z0-9_-]{20,}\b/gu,
    allow: (file, match) =>
      file.startsWith("products/outer/scenarios/") &&
      match.includes("KeyOfThePerson0123456789"),
  },
]

const PRIVATE_KEY_BODY_PATTERN =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\r\n]+(?:[A-Za-z0-9-]+:[^\r\n]*[\r\n]+)*[\r\n]*[A-Za-z0-9+/=\r\n]{24,}/u

const LOCAL_USER_PATH_PATTERN = /\/(Users|home)\/([A-Za-z0-9._-]+)/gu

const escapeRegex = (value: string) =>
  value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")

const currentOsUsername = () => {
  try {
    return os.userInfo().username
  } catch {
    return ""
  }
}

const parseGrepMatches = (stdout: string) => {
  const matches: Array<{
    readonly file: string
    readonly line: string
    readonly text: string
  }> = []
  for (const rawLine of stdout.split("\n")) {
    if (rawLine === "") continue
    const firstNul = rawLine.indexOf("\0")
    if (firstNul === -1) continue
    const file = rawLine.slice(0, firstNul)
    const afterFile = rawLine.slice(firstNul + 1)
    const secondNul = afterFile.indexOf("\0")
    if (secondNul !== -1) {
      matches.push({
        file,
        line: afterFile.slice(0, secondNul),
        text: afterFile.slice(secondNul + 1),
      })
      continue
    }
    const colon = afterFile.indexOf(":")
    if (colon === -1) continue
    matches.push({
      file,
      line: afterFile.slice(0, colon),
      text: afterFile.slice(colon + 1),
    })
  }
  return matches
}

const assertNoSensitiveMirrorContent = (input: {
  readonly mirror: string
  readonly included: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const findings: Array<string> = []
    for (const file of input.included) {
      const base = file.slice(file.lastIndexOf("/") + 1)
      for (const rule of FORBIDDEN_FILE_RULES) {
        if (rule.pattern.test(base)) findings.push(`${file} (${rule.reason})`)
      }
    }

    const privateKeyGrep = yield* git(
      input.mirror,
      [
        "grep",
        "--cached",
        "-I",
        "-n",
        "-z",
        "-E",
        "--",
        "-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----",
      ],
      { allowed: [0, 1] },
    )
    const privateKeyFiles = new Set(
      parseGrepMatches(privateKeyGrep.stdout).map((entry) => entry.file),
    )
    for (const file of privateKeyFiles) {
      const blob = (yield* git(input.mirror, ["show", `:${file}`])).stdout
      if (PRIVATE_KEY_BODY_PATTERN.test(blob))
        findings.push(`${file} (private key block)`)
    }

    const hostUser = currentOsUsername()
    const hostUserEscaped = hostUser === "" ? "" : escapeRegex(hostUser)
    const coarsePatterns = [
      "AKIA|ASIA|ABIA|ACCA",
      "gh[pousr]_|github_pat_",
      "AIza|GOCSPX-",
      "xox[baprs]-",
      "hooks\\.slack\\.com/services/",
      "discord(app)?\\.com/api/webhooks/",
      "[srp]k_live_",
      "npm_",
      "sk-(proj|ant-api)",
      "/Users/",
      ...(hostUserEscaped === "" ? [] : [`/home/${hostUserEscaped}`]),
    ]
    const contentGrep = yield* git(
      input.mirror,
      [
        "grep",
        "--cached",
        "-I",
        "-n",
        "-z",
        "-E",
        ...coarsePatterns.flatMap((pattern) => ["-e", pattern]),
      ],
      { allowed: [0, 1] },
    )

    for (const hit of parseGrepMatches(contentGrep.stdout)) {
      for (const rule of SECRET_LINE_RULES) {
        rule.pattern.lastIndex = 0
        for (const match of hit.text.matchAll(rule.pattern)) {
          const value = match[0]
          if (rule.allow?.(hit.file, value) === true) continue
          findings.push(`${hit.file}:${hit.line} (${rule.reason})`)
        }
      }
      LOCAL_USER_PATH_PATTERN.lastIndex = 0
      for (const match of hit.text.matchAll(LOCAL_USER_PATH_PATTERN)) {
        const root = match[1]
        const name = match[2]
        if (name === undefined) continue
        const isCurrentUser =
          hostUser !== "" && name.toLowerCase() === hostUser.toLowerCase()
        const isUnexpectedMacUser =
          root === "Users" && !ALLOWED_PLACEHOLDER_USERS.has(name.toLowerCase())
        if (isCurrentUser || isUnexpectedMacUser)
          findings.push(`${hit.file}:${hit.line} (local user path)`)
      }
    }

    if (findings.length > 0) {
      const unique = [...new Set(findings)]
      const sample = unique
        .slice(0, 20)
        .map((item) => `  - ${item}`)
        .join("\n")
      const overflow =
        unique.length > 20 ? `\n  ... and ${unique.length - 20} more` : ""
      yield* Effect.fail(
        new Error(
          `The public mirror refused this snapshot because it contains potentially sensitive data:\n${sample}${overflow}`,
        ),
      )
    }
  })

export type PublicMirrorUpdate = {
  readonly tree: string
  readonly included: ReadonlyArray<string>
  readonly excluded: ReadonlyArray<string>
  readonly rewritten: ReadonlyArray<string>
  readonly commit: string | undefined
  readonly changed: boolean | undefined
}

export const updatePublicMirror = (input: {
  readonly repoRoot: string
  readonly sourceCommit: string
  readonly destination: string | undefined
  readonly title: string
  readonly push: boolean
  readonly source: MirrorSource
  readonly writeTo?: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const mirror = yield* scratchRepository(input.repoRoot)
      const source = (yield* git(input.repoRoot, [
        "rev-parse",
        "--verify",
        "--end-of-options",
        `${input.sourceCommit}^{commit}`,
      ])).stdout.trim()
      const ignoreRules = (yield* git(input.repoRoot, [
        "show",
        `${source}:${input.source.ignoreFile}`,
      ])).stdout
      yield* fs.writeFileString(
        path.join(mirror, ".git", "info", "exclude"),
        ignoreRules,
      )
      yield* git(mirror, [
        "read-tree",
        input.source.subtree === undefined
          ? source
          : `${source}:${input.source.subtree}`,
      ])
      const paths: Array<string> = []
      for (const entry of nulSeparated(
        (yield* git(mirror, ["ls-files", "--stage", "-z"])).stdout,
      )) {
        if (entry.startsWith("160000 "))
          return yield* Effect.fail(
            new Error(
              "The public mirror cannot hold submodules; remove them from the source first.",
            ),
          )
        paths.push(entry.slice(entry.indexOf("\t") + 1))
      }
      const excluded = nulSeparated(
        (yield* git(mirror, ["check-ignore", "--no-index", "-z", "--stdin"], {
          input: `${paths.join("\0")}\0`,
          allowed: [0, 1],
        })).stdout,
      )
      if (excluded.length === paths.length)
        return yield* Effect.fail(
          new Error("The public mirror refuses an empty snapshot."),
        )
      if (excluded.length > 0)
        yield* git(
          mirror,
          ["update-index", "--force-remove", "-z", "--stdin"],
          {
            input: `${excluded.join("\0")}\0`,
          },
        )
      const rewritten =
        input.source.standalone === undefined
          ? []
          : yield* standaloneSnapshotFiles({
              repoRoot: input.repoRoot,
              mirror,
              sourceCommit: source,
              subtree: input.source.subtree,
              files: paths.filter((name) => !excluded.includes(name)),
              standalone: input.source.standalone,
            })
      const left = new Set(excluded)
      const included = paths.filter((name) => !left.has(name))
      yield* assertNoSensitiveMirrorContent({ mirror, included })
      const tree = (yield* git(mirror, ["write-tree"])).stdout.trim()
      if (input.writeTo !== undefined)
        yield* git(mirror, [
          "checkout-index",
          "--all",
          `--prefix=${path.resolve(input.writeTo)}${path.sep}`,
        ])
      const snapshot = {
        tree,
        included,
        excluded,
        rewritten,
      }
      if (input.destination === undefined)
        return {
          ...snapshot,
          commit: undefined,
          changed: undefined,
        } satisfies PublicMirrorUpdate
      const beta = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_BETA_BRANCH,
      })
      if (beta !== undefined && !(yield* madeByMirror(mirror, beta)))
        return yield* Effect.fail(
          new Error(
            `${input.destination} ${MIRROR_BETA_BRANCH} was not made by the public mirror; it takes only an empty branch or one it made.`,
          ),
        )
      const parent =
        beta ??
        (yield* remoteBranchHead({
          mirror,
          destination: input.destination,
          branch: MIRROR_STABLE_BRANCH,
        }))
      const parentTree =
        parent === undefined
          ? undefined
          : (yield* git(mirror, [
              "rev-parse",
              `${parent}^{tree}`,
            ])).stdout.trim()
      if (parent !== undefined && parentTree === tree && parent === beta)
        return {
          ...snapshot,
          commit: parent,
          changed: false,
        } satisfies PublicMirrorUpdate
      if (!input.push)
        return {
          ...snapshot,
          commit: undefined,
          changed: true,
        } satisfies PublicMirrorUpdate
      const commit =
        parent !== undefined && parentTree === tree
          ? parent
          : (yield* git(
              mirror,
              [
                ...(yield* mirrorAuthor(input.repoRoot)),
                "commit-tree",
                tree,
                ...(parent === undefined ? [] : ["-p", parent]),
              ],
              { input: `${input.title}\n\n${PUBLIC_MIRROR_MARKER}\n` },
            )).stdout.trim()
      yield* git(mirror, [
        "push",
        "--quiet",
        "--no-follow-tags",
        input.destination,
        `${commit}:refs/heads/${MIRROR_BETA_BRANCH}`,
      ])
      return { ...snapshot, commit, changed: true } satisfies PublicMirrorUpdate
    }),
  )

export const mirrorTags = (input: {
  readonly repoRoot: string
  readonly destination: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const mirror = yield* scratchRepository(input.repoRoot)
      const listed = yield* git(mirror, [
        "ls-remote",
        "--tags",
        "--refs",
        input.destination,
      ])
      return listed.stdout.split("\n").flatMap((line) => {
        const ref = line.split("\t")[1]
        return ref?.startsWith("refs/tags/") === true
          ? [ref.slice("refs/tags/".length)]
          : []
      })
    }),
  )

export const mirrorBranchesIssue = (input: {
  readonly repoRoot: string
  readonly destination: string
  readonly promotes: boolean
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const mirror = yield* scratchRepository(input.repoRoot)
      const beta = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_BETA_BRANCH,
      })
      if (beta !== undefined && !(yield* madeByMirror(mirror, beta)))
        return `${input.destination} ${MIRROR_BETA_BRANCH} was not made by the public mirror; it takes only an empty branch or one it made.`
      if (!input.promotes || beta === undefined) return undefined
      const stable = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_STABLE_BRANCH,
      })
      return stable === undefined || (yield* isAncestor(mirror, stable, beta))
        ? undefined
        : `${input.destination} ${MIRROR_STABLE_BRANCH} is not behind its ${MIRROR_BETA_BRANCH}, so it cannot fast-forward to the new snapshot.`
    }),
  )

export const tagPublicMirror = (input: {
  readonly repoRoot: string
  readonly destination: string
  readonly commit: string
  readonly tag: string
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const mirror = yield* scratchRepository(input.repoRoot)
      const beta = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_BETA_BRANCH,
      })
      if (
        beta === undefined ||
        !(yield* isAncestor(mirror, input.commit, beta))
      )
        return yield* Effect.fail(
          new Error(
            `${input.commit} is not on ${input.destination} ${MIRROR_BETA_BRANCH}, so ${input.tag} cannot name it.`,
          ),
        )
      yield* git(mirror, [
        "push",
        "--quiet",
        input.destination,
        `${input.commit}:refs/tags/${input.tag}`,
      ])
      return input.tag
    }),
  )

export const promotePublicMirror = (input: {
  readonly repoRoot: string
  readonly destination: string
  readonly commit: string | undefined
  readonly push: boolean
}) =>
  Effect.scoped(
    Effect.gen(function* () {
      const mirror = yield* scratchRepository(input.repoRoot)
      const beta = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_BETA_BRANCH,
      })
      if (beta === undefined)
        return yield* Effect.fail(
          new Error(
            `${input.destination} has no ${MIRROR_BETA_BRANCH} branch, so there is no beta snapshot to promote.`,
          ),
        )
      const commit = input.commit ?? beta
      const onBeta = yield* git(
        mirror,
        ["cat-file", "-e", `${commit}^{commit}`],
        {
          allowed: [0, 1, 128],
        },
      )
      if (onBeta.status !== 0 || !(yield* isAncestor(mirror, commit, beta)))
        return yield* Effect.fail(
          new Error(
            `${commit} is not on ${input.destination} ${MIRROR_BETA_BRANCH}, so ${MIRROR_STABLE_BRANCH} cannot move to it.`,
          ),
        )
      const stable = yield* remoteBranchHead({
        mirror,
        destination: input.destination,
        branch: MIRROR_STABLE_BRANCH,
      })
      if (stable === commit) return { commit, changed: false }
      if (stable !== undefined && !(yield* isAncestor(mirror, stable, commit)))
        return yield* Effect.fail(
          new Error(
            `${input.destination} ${MIRROR_STABLE_BRANCH} (${stable.slice(0, 10)}) is not behind ${commit.slice(0, 10)}, so it cannot fast-forward to it.`,
          ),
        )
      if (input.push)
        yield* git(mirror, [
          "push",
          "--quiet",
          "--no-follow-tags",
          input.destination,
          `${commit}:refs/heads/${MIRROR_STABLE_BRANCH}`,
        ])
      return { commit, changed: true }
    }),
  )

export const makeStableBranchDefault = (input: {
  readonly repoRoot: string
  readonly repository: string
}) =>
  Effect.gen(function* () {
    const current = yield* capture(
      "gh",
      ["api", `repos/${input.repository}`, "--jq", ".default_branch"],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    if (succeeded(current) && current.stdout.trim() === MIRROR_STABLE_BRANCH)
      return false
    yield* run(
      `Making ${MIRROR_STABLE_BRANCH} the default branch of ${input.repository}`,
      "gh",
      [
        "api",
        "-X",
        "PATCH",
        `repos/${input.repository}`,
        "-f",
        `default_branch=${MIRROR_STABLE_BRANCH}`,
      ],
      { cwd: input.repoRoot, purpose: "release_publisher" },
    )
    return true
  })
