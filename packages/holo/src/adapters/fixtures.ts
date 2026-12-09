import type { AdapterFixture, Files } from "#holo/adapter"
import { runText } from "#holo/command"
import { custodyScope, personScope } from "#holo/git"
import { Effect, FileSystem, Path } from "effect"

const IDENTITY = { name: "holo adapter check", email: "check@holo.invalid" }

const layFiles = (dir: string, files: Files) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const [name, text] of Object.entries(files)) {
      const file = path.join(dir, name)
      if (text === null) {
        yield* fileSystem.remove(file, { force: true })
        continue
      }
      yield* fileSystem.makeDirectory(path.dirname(file), { recursive: true })
      yield* fileSystem.writeFileString(file, text)
    }
  })

const gitEnv = () =>
  custodyScope({
    GIT_AUTHOR_NAME: IDENTITY.name,
    GIT_AUTHOR_EMAIL: IDENTITY.email,
    GIT_COMMITTER_NAME: IDENTITY.name,
    GIT_COMMITTER_EMAIL: IDENTITY.email,
  })

const git = (dir: string, args: ReadonlyArray<string>) =>
  runText({ cmd: ["git", "-C", dir, ...args], ...gitEnv() })

const gitCommit = (dir: string, message: string) =>
  Effect.gen(function* () {
    yield* git(dir, ["add", "-A"])
    yield* git(dir, ["commit", "--quiet", "--no-verify", "-m", message])
  })

export const gitFixture: AdapterFixture = {
  create: (dir, files) =>
    Effect.gen(function* () {
      yield* git(dir, ["init", "--quiet", "--initial-branch", "main"])
      yield* git(dir, ["config", "user.name", IDENTITY.name])
      yield* git(dir, ["config", "user.email", IDENTITY.email])
      yield* layFiles(dir, files)
      yield* gitCommit(dir, "start")
    }),
  commit: (dir, files, message) =>
    Effect.gen(function* () {
      yield* layFiles(dir, files)
      yield* gitCommit(dir, message)
    }),
  line: (dir, name) => git(dir, ["branch", name]).pipe(Effect.asVoid),
}

const jjEnv = () =>
  personScope({
    JJ_CONFIG: "/dev/null",
    JJ_USER: IDENTITY.name,
    JJ_EMAIL: IDENTITY.email,
  })

const jj = (dir: string, args: ReadonlyArray<string>) =>
  runText({
    cmd: ["jj", "--color", "never", "--no-pager", "-R", dir, ...args],
    cwd: dir,
    ...jjEnv(),
  })

export const jujutsuFixture: AdapterFixture = {
  create: (dir, files) =>
    Effect.gen(function* () {
      yield* runText({
        cmd: ["jj", "git", "init", dir],
        cwd: dir,
        ...jjEnv(),
      })
      yield* jj(dir, ["config", "set", "--repo", "user.name", IDENTITY.name])
      yield* jj(dir, ["config", "set", "--repo", "user.email", IDENTITY.email])
      yield* layFiles(dir, files)
      yield* jj(dir, ["commit", "-m", "start"])
    }),
  commit: (dir, files, message) =>
    Effect.gen(function* () {
      yield* layFiles(dir, files)
      yield* jj(dir, ["commit", "-m", message])
    }),
  line: (dir, name) =>
    jj(dir, ["bookmark", "create", name, "-r", "@-"]).pipe(Effect.asVoid),
}
