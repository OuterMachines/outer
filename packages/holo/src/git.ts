import {
  type CommandInput,
  runCommand,
  runText,
  spawnCommand,
} from "#holo/command"
import { Effect } from "effect"

export type Identity = {
  readonly name: string
  readonly email: string
}

type GitRun = {
  readonly args: ReadonlyArray<string>
  readonly cwd?: string | undefined
  readonly env?: Readonly<Record<string, string>> | undefined
  readonly stdin?: Uint8Array | string | undefined
  readonly timeoutMs?: number | null | undefined
  readonly maxOutputBytes?: number | undefined
  readonly credentials?: CommandInput["credentials"]
}

const COMMAND_SETTINGS = [
  "--no-replace-objects",
  "-c",
  "core.hooksPath=/dev/null",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.sshCommand=false",
  "-c",
  "protocol.allow=never",
  "-c",
  "protocol.file.allow=always",
  "-c",
  "core.quotePath=false",
  "-c",
  "advice.detachedHead=false",
  "-c",
  "gc.auto=0",
  "-c",
  "maintenance.auto=false",
]

const NO_IDENTITY: Identity = {
  name: "holo",
  email: "holo@localhost",
}

export const identityEnv = (identity: Identity, at?: string) => ({
  GIT_AUTHOR_NAME: identity.name,
  GIT_AUTHOR_EMAIL: identity.email,
  GIT_COMMITTER_NAME: identity.name,
  GIT_COMMITTER_EMAIL: identity.email,
  ...(at === undefined ? {} : { GIT_AUTHOR_DATE: at, GIT_COMMITTER_DATE: at }),
})

export const custodyScope = (extra?: Readonly<Record<string, string>>) => ({
  scope: "custody" as const,
  env: { ...extra },
})

export const personScope = (extra?: Readonly<Record<string, string>>) => ({
  scope: "person" as const,
  env: { ...extra },
})

export const custodyGit = (gitDir: string, run: GitRun) =>
  runText({
    cmd: ["git", ...COMMAND_SETTINGS, "--git-dir", gitDir, ...run.args],
    cwd: run.cwd,
    ...custodyScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

const custodyGitBytes = (gitDir: string, run: GitRun) =>
  runCommand({
    cmd: ["git", ...COMMAND_SETTINGS, "--git-dir", gitDir, ...run.args],
    cwd: run.cwd,
    ...custodyScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

export const custodyGitExit = (gitDir: string, run: GitRun) =>
  spawnCommand({
    cmd: ["git", ...COMMAND_SETTINGS, "--git-dir", gitDir, ...run.args],
    cwd: run.cwd,
    ...custodyScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

export const personGit = (folder: string, run: GitRun) =>
  runText({
    cmd: ["git", ...COMMAND_SETTINGS, "-C", folder, ...run.args],
    ...personScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

export const personGitExit = (folder: string, run: GitRun) =>
  spawnCommand({
    cmd: ["git", ...COMMAND_SETTINGS, "-C", folder, ...run.args],
    ...personScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

export const plainGit = (run: GitRun) =>
  runText({
    cmd: ["git", ...COMMAND_SETTINGS, ...run.args],
    cwd: run.cwd,
    ...custodyScope(run.env),
    stdin: run.stdin,
    timeoutMs: run.timeoutMs,
    maxOutputBytes: run.maxOutputBytes,
    credentials: run.credentials,
  })

export const personIdentity = (folder: string) =>
  Effect.gen(function* () {
    const read = (key: string) =>
      personGit(folder, { args: ["config", "--get", key] }).pipe(
        Effect.orElseSucceed(() => ""),
      )
    const name = yield* read("user.name")
    const email = yield* read("user.email")
    return name !== "" && email !== "" ? { name, email } : NO_IDENTITY
  })

export const ZERO_OBJECT = "0000000000000000000000000000000000000000"

type TreeEntry = {
  readonly mode: string
  readonly type: string
  readonly object: string
  readonly path: string
}

export const parseLsTree = (text: string): ReadonlyArray<TreeEntry> =>
  text
    .split("\0")
    .filter((line) => line !== "")
    .map((line) => {
      const tab = line.indexOf("\t")
      const [mode = "", type = "", object = ""] = line.slice(0, tab).split(" ")
      return { mode, type, object, path: line.slice(tab + 1) }
    })

export const treeEntries = (
  gitDir: string,
  rev: string,
  paths: ReadonlyArray<string>,
  options: { readonly recursive: boolean },
) =>
  custodyGit(gitDir, {
    args: [
      "ls-tree",
      "-z",
      "--full-tree",
      ...(options.recursive ? ["-r"] : []),
      rev,
      "--",
      ...paths,
    ],
  }).pipe(Effect.map(parseLsTree))

export type DiffEntry = {
  readonly path: string
  readonly oldMode: string
  readonly newMode: string
  readonly oldObject: string
  readonly newObject: string
  readonly status: string
}

export const diffTrees = (
  gitDir: string,
  from: string,
  to: string,
  paths: ReadonlyArray<string> = [],
) =>
  custodyGit(gitDir, {
    args: [
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--no-commit-id",
      from,
      to,
      ...(paths.length === 0 ? [] : ["--", ...paths]),
    ],
  }).pipe(
    Effect.map((text) => {
      const parts = text.split("\0")
      const entries: Array<DiffEntry> = []
      for (let at = 0; at + 1 < parts.length; at += 2) {
        const head = parts[at] ?? ""
        const path = parts[at + 1] ?? ""
        if (!head.startsWith(":")) continue
        const [
          oldMode = "",
          newMode = "",
          oldObject = "",
          newObject = "",
          status = "",
        ] = head.slice(1).split(" ")
        entries.push({ path, oldMode, newMode, oldObject, newObject, status })
      }
      return entries
    }),
  )

export const hashBlob = (gitDir: string, bytes: Uint8Array) =>
  custodyGit(gitDir, {
    args: ["hash-object", "-w", "--stdin", "--no-filters"],
    stdin: bytes,
  })

export const readBlob = (gitDir: string, object: string) =>
  custodyGitBytes(gitDir, { args: ["cat-file", "blob", object] })

const NEWLINE = 10

export const readBlobs = (gitDir: string, objects: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const wanted = [...new Set(objects)]
    const found = new Map<string, Uint8Array>()
    if (wanted.length === 0) return found
    const out = yield* custodyGitBytes(gitDir, {
      args: ["cat-file", "--batch"],
      stdin: `${wanted.join("\n")}\n`,
    })
    const decoder = new TextDecoder()
    let at = 0
    while (at < out.length) {
      const end = out.indexOf(NEWLINE, at)
      if (end === -1) break
      const [object = "", , size] = decoder
        .decode(out.subarray(at, end))
        .split(" ")
      at = end + 1
      if (size === undefined) continue
      const length = Number(size)
      found.set(object, out.slice(at, at + length))
      at += length + 1
    }
    return found
  })

export type IndexUpdate = {
  readonly path: string
  readonly mode: string | null
  readonly object: string | null
}

export const writeTreeFrom = (
  gitDir: string,
  input: {
    readonly start: string
    readonly updates: ReadonlyArray<IndexUpdate>
    readonly scratchIndex: string
  },
) =>
  Effect.gen(function* () {
    const env = { GIT_INDEX_FILE: input.scratchIndex }
    yield* custodyGit(gitDir, { args: ["read-tree", input.start], env })
    if (input.updates.length > 0)
      yield* custodyGit(gitDir, {
        args: ["update-index", "-z", "--index-info"],
        env,
        stdin: input.updates
          .map((update) =>
            update.mode === null || update.object === null
              ? `0 ${ZERO_OBJECT}\t${update.path}\0`
              : `${update.mode} ${update.object}\t${update.path}\0`,
          )
          .join(""),
      })
    return yield* custodyGit(gitDir, { args: ["write-tree"], env })
  })

export const commitTree = (
  gitDir: string,
  input: {
    readonly tree: string
    readonly parents: ReadonlyArray<string>
    readonly message: string
    readonly identity: Identity
  },
) =>
  custodyGit(gitDir, {
    args: [
      "commit-tree",
      input.tree,
      ...input.parents.flatMap((parent) => ["-p", parent]),
      "-F",
      "-",
    ],
    stdin: input.message,
    env: identityEnv(input.identity),
  })

export const treeOf = (gitDir: string, commit: string) =>
  custodyGit(gitDir, { args: ["rev-parse", `${commit}^{tree}`] })

export const versionAtLeast = (text: string, major: number, minor: number) => {
  const found = /(\d+)\.(\d+)/u.exec(text)
  const have = [Number(found?.[1] ?? 0), Number(found?.[2] ?? 0)] as const
  return have[0] > major || (have[0] === major && have[1] >= minor)
}

export const gitVersionAtLeast = (major: number, minor: number) =>
  plainGit({ args: ["--version"] }).pipe(
    Effect.map((text) => versionAtLeast(text, major, minor)),
  )
