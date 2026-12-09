import { AdapterRefused, type AdapterContext } from "#holo/adapter"
import { type HeldCredential, runText } from "#holo/command"
import { custodyScope, custodyGit, custodyGitExit } from "#holo/git"
import { Effect, FileSystem, Path } from "effect"

const CUSTODY_CONFIG = `[core]
\trepositoryformatversion = 0
\tfilemode = true
\tbare = true
\tlogallrefupdates = false
[gc]
\tauto = 0
[uploadpack]
\tallowAnySHA1InWant = true
`

export const refuse = (message: string) =>
  Effect.fail(new AdapterRefused({ message }))

const scratchName = (prefix: string) =>
  `${prefix}-${String(process.pid)}-${crypto.randomUUID().slice(0, 8)}`

export const inScratch = <A, E, R>(
  context: AdapterContext,
  prefix: string,
  use: (folder: string) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = path.join(context.scratch, scratchName(prefix))
    return yield* Effect.acquireUseRelease(
      fileSystem
        .makeDirectory(folder, { recursive: true })
        .pipe(Effect.as(folder), Effect.orDie),
      use,
      () => fileSystem.remove(folder, { recursive: true }).pipe(Effect.ignore),
    )
  })

export const guardCustody = (
  context: Pick<AdapterContext, "custody" | "ownsCustody">,
) =>
  Effect.gen(function* () {
    if (!context.ownsCustody) return false
    const custody = context.custody
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const config = path.join(custody, "config")
    const now = yield* fileSystem
      .readFileString(config)
      .pipe(Effect.orElseSucceed(() => ""))
    if (now === CUSTODY_CONFIG) return false
    yield* fileSystem.writeFileString(config, CUSTODY_CONFIG).pipe(Effect.orDie)
    return true
  })

export type MirrorOptions = {
  readonly settings: ReadonlyArray<string>
  readonly credentials?: ReadonlyArray<HeldCredential> | undefined
  readonly copying: "local" | "local_then_copied" | "remote"
  readonly ownsConfig: boolean
}

const HOLO_MIRROR: MirrorOptions = {
  settings: [
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "protocol.file.allow=always",
  ],
  copying: "local",
  ownsConfig: true,
}

const LOOSE_REF_FORMAT = ["-c", "init.defaultRefFormat=files"] as const
const SAFE_GIT_FLAGS = [
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
] as const

export const mirrorInto = (
  custody: string,
  from: string,
  options: MirrorOptions = HOLO_MIRROR,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem
      .makeDirectory(path.dirname(custody), { recursive: true })
      .pipe(Effect.orDie)
    const cloned = (copying: ReadonlyArray<string>) =>
      runText({
        cmd: [
          "git",
          ...SAFE_GIT_FLAGS,
          ...options.settings,
          ...LOOSE_REF_FORMAT,
          "clone",
          "--quiet",
          "--mirror",
          ...copying,
          from,
          custody,
        ],
        ...custodyScope(),
        timeoutMs: null,
        credentials: options.credentials,
      })
    yield* options.copying === "local"
      ? cloned(["--local"])
      : options.copying === "remote"
        ? cloned([])
        : cloned([]).pipe(
            Effect.catch(() =>
              fileSystem
                .remove(custody, { recursive: true, force: true })
                .pipe(Effect.orDie, Effect.andThen(cloned(["--no-local"]))),
            ),
          )
    if (!options.ownsConfig) return
    yield* fileSystem
      .writeFileString(path.join(custody, "config"), CUSTODY_CONFIG)
      .pipe(Effect.orDie)
    yield* fileSystem
      .makeDirectory(path.join(custody, "info"), { recursive: true })
      .pipe(Effect.orDie)
    yield* fileSystem
      .writeFileString(path.join(custody, "info", "exclude"), "")
      .pipe(Effect.orDie)
  })

export const refreshMirror = (
  custody: string,
  options: Pick<MirrorOptions, "settings" | "credentials">,
) =>
  runText({
    cmd: [
      "git",
      ...SAFE_GIT_FLAGS,
      ...options.settings,
      "--git-dir",
      custody,
      "fetch",
      "--prune",
      "origin",
    ],
    ...custodyScope(),
    timeoutMs: null,
    credentials: options.credentials,
  })

export const initBareCustody = (custody: string) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    yield* fileSystem
      .makeDirectory(path.dirname(custody), { recursive: true })
      .pipe(Effect.orDie)
    yield* runText({
      cmd: [
        "git",
        ...SAFE_GIT_FLAGS,
        ...LOOSE_REF_FORMAT,
        "init",
        "--bare",
        custody,
      ],
      ...custodyScope(),
    })
  })

export const populateBaseClone = <E = never, R = never>(input: {
  readonly custody: string
  readonly target: string
  readonly commit: string
  readonly beforeCheckout?: Effect.Effect<void, E, R> | undefined
}) =>
  Effect.gen(function* () {
    yield* runText({
      cmd: [
        "git",
        ...SAFE_GIT_FLAGS,
        "clone",
        "--no-checkout",
        input.custody,
        input.target,
      ],
      ...custodyScope(),
      timeoutMs: null,
    })
    if (input.beforeCheckout !== undefined) yield* input.beforeCheckout
    yield* runText({
      cmd: ["git", ...SAFE_GIT_FLAGS, "checkout", "--detach", input.commit],
      cwd: input.target,
      ...custodyScope(),
      timeoutMs: null,
    })
  })

export const refreshBaseClone = (input: {
  readonly custody: string
  readonly target: string
  readonly commit: string
}) =>
  Effect.gen(function* () {
    yield* runText({
      cmd: ["git", ...SAFE_GIT_FLAGS, "fetch", input.custody, input.commit],
      cwd: input.target,
      ...custodyScope(),
      timeoutMs: null,
    })
    yield* runText({
      cmd: [
        "git",
        ...SAFE_GIT_FLAGS,
        "checkout",
        "--detach",
        "--force",
        input.commit,
      ],
      cwd: input.target,
      ...custodyScope(),
      timeoutMs: null,
    })
  })

const UPLOAD_ANY = "git -c uploadpack.allowAnySHA1InWant=true upload-pack"

const fetchInto = (
  custody: string,
  input: {
    readonly from: string
    readonly refspecs: ReadonlyArray<string>
  },
) =>
  custodyGit(custody, {
    args: [
      "-c",
      "fetch.fsckObjects=true",
      "-c",
      "transfer.fsckObjects=true",
      "fetch",
      "--quiet",
      "--no-tags",
      "--no-write-fetch-head",
      `--upload-pack=${UPLOAD_ANY}`,
      input.from,
      ...input.refspecs,
    ],
  })

export const hasCommit = (custody: string, object: string) =>
  custodyGitExit(custody, {
    args: ["cat-file", "-e", `${object}^{commit}`],
  }).pipe(Effect.map((output) => output.exitCode === 0))

export const exportBundle = (input: {
  readonly custody: string
  readonly outputFile: string
  readonly refs: ReadonlyArray<string>
  readonly exclude: ReadonlyArray<string>
}) =>
  Effect.gen(function* () {
    const excluded = yield* Effect.filter(
      [...new Set(input.exclude)],
      (commit) => hasCommit(input.custody, commit),
    )
    yield* custodyGit(input.custody, {
      args: [
        "bundle",
        "create",
        input.outputFile,
        ...input.refs,
        ...excluded.map((commit) => `^${commit}`),
      ],
    })
  })

export const importBundle = (input: {
  readonly custody: string
  readonly bundleFile: string
  readonly refspec: string
}) =>
  custodyGit(input.custody, {
    timeoutMs: null,
    args: [
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      input.bundleFile,
      input.refspec,
    ],
  })

export const fetchCommits = (
  custody: string,
  from: string,
  commits: ReadonlyArray<string>,
) =>
  Effect.gen(function* () {
    const missing: Array<string> = []
    for (const commit of new Set(commits))
      if (!(yield* hasCommit(custody, commit))) missing.push(commit)
    if (missing.length > 0)
      yield* fetchInto(custody, {
        from,
        refspecs: missing.map((commit) => `${commit}:refs/holo/kept/${commit}`),
      })
    for (const commit of missing)
      if (!(yield* hasCommit(custody, commit)))
        return yield* refuse(
          `The commit ${commit} could not be copied into holo's store.`,
        )
    return missing.length
  })

export const keepCommit = (custody: string, commit: string) =>
  custodyGit(custody, {
    args: ["update-ref", `refs/holo/kept/${commit}`, commit],
  })
