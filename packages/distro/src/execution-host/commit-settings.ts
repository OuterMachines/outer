import type { CommitIdentity } from "@outer/gate/contracts/folder-commits"
import { TASK_TEMPORARY } from "#outer/folders/copy-on-edit/task-folder"

const COMMIT_SETTINGS = `${TASK_TEMPORARY}/commits`
const GIT_SETTINGS = "git"
const JUJUTSU_SETTINGS = "jj.toml"

type CopyCommits = {
  readonly paths: ReadonlyArray<string>
  readonly committer: CommitIdentity | null
  readonly author: CommitIdentity | null
}

const shellQuoted = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

export function commitEnvironment(
  taskFolder: string,
  home: string | undefined,
) {
  const folder = `${taskFolder}/${COMMIT_SETTINGS}`
  return {
    GIT_CONFIG_PARAMETERS: shellQuoted(
      `include.path=${folder}/${GIT_SETTINGS}`,
    ),
    JJ_CONFIG: [
      ...(home === undefined ? [] : [`${home}/.config/jj/config.toml`]),
      `${folder}/${JUJUTSU_SETTINGS}`,
    ].join(":"),
  }
}

const gitQuoted = (value: string) =>
  `"${value.replace(/[\\"]/gu, (character) => `\\${character}`)}"`

const gitFolderPattern = (path: string) =>
  `gitdir:${path.replace(/[\\*?[]/gu, (character) => `\\${character}`)}/`

const gitIdentityFile = (index: number) => `${GIT_SETTINGS}-${String(index)}`

const gitSection = (section: string, identity: CommitIdentity | null) =>
  identity === null
    ? ""
    : `[${section}]\n\tname = ${gitQuoted(identity.name)}\n\temail = ${gitQuoted(identity.email)}\n`

const NO_IDENTITY: CommitIdentity = { name: "", email: "" }

const gitIdentity = (copy: CopyCommits) =>
  copy.committer === null
    ? `[user]\n\tuseConfigOnly = true\n\tname = ""\n\temail = ""\n`
    : `${gitSection("user", copy.committer)}${gitSection("author", copy.author)}`

const jujutsuUser = (identity: CommitIdentity) => [
  `name = ${JSON.stringify(identity.name)}`,
  `email = ${JSON.stringify(identity.email)}`,
]

const jujutsuScope = (copy: CopyCommits, elsewhere: CommitIdentity | null) =>
  copy.committer === null && elsewhere === null
    ? ""
    : [
        "[[--scope]]",
        `--when.repositories = [${copy.paths.map((path) => JSON.stringify(path)).join(", ")}]`,
        "[--scope.user]",
        ...jujutsuUser(copy.committer ?? NO_IDENTITY),
        "",
      ].join("\n")

const jujutsuElsewhere = (elsewhere: CommitIdentity | null) =>
  elsewhere === null ? "" : ["[user]", ...jujutsuUser(elsewhere), ""].join("\n")

const NO_COMMITTER_SAID = [
  "auto-detection is disabled",
  "empty ident name",
  "Name and email not configured",
]

export function saysNoCommitter(text: string) {
  return NO_COMMITTER_SAID.some((said) => text.includes(said))
}

export function commitSettingsFiles(
  taskFolder: string,
  copies: ReadonlyArray<CopyCommits>,
  elsewhere: CommitIdentity | null,
) {
  const at = (name: string) => `${taskFolder}/${COMMIT_SETTINGS}/${name}`
  return [
    ...copies.map((copy, index) => ({
      path: at(gitIdentityFile(index)),
      text: gitIdentity(copy),
    })),
    {
      path: at(GIT_SETTINGS),
      text: [
        gitSection("user", elsewhere),
        ...copies.flatMap((copy, index) =>
          copy.paths.map(
            (path) =>
              `[includeIf ${gitQuoted(gitFolderPattern(path))}]\n\tpath = ${gitIdentityFile(index)}\n`,
          ),
        ),
      ].join(""),
    },
    {
      path: at(JUJUTSU_SETTINGS),
      text: [
        jujutsuElsewhere(elsewhere),
        ...copies.map((copy) => jujutsuScope(copy, elsewhere)),
      ].join(""),
    },
  ]
}
