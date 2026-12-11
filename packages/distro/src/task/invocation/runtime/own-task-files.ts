import { MESSAGE_FILES_DIRECTORY } from "@outer/gate/contracts/message-send"
import {
  placeTaskCopyFileFrom,
  readTaskCopyBytes,
  taskCopyEntry,
  writeTaskCopyFile,
} from "@outer/services/sandbox/task-copy-entry"
import { BunFileSystem, BunPath } from "@effect/platform-bun"
import { Effect, FileSystem, Option, Path } from "effect"

export const OWN_SKILLS_AT = "skills"

export const OUTER_SKILLS_HARNESS = "outer"

export type OwnSkillFolder = {
  readonly at: string
  readonly folder: string
}

export type MessageFileSource = {
  readonly name: string
  readonly sizeBytes: number
  readonly source: string
}

export type OwnFileSources = {
  readonly skills: ReadonlyArray<OwnSkillFolder>
  readonly messages: ReadonlyArray<MessageFileSource>
}

type OwnSourceFile = {
  readonly relative: string
  readonly source: string
  readonly sizeBytes: number
  readonly executable: boolean
}

export function skillFoldersInOrder(skills: ReadonlyArray<OwnSkillFolder>) {
  return [...skills].sort(
    (left, right) =>
      right.at.length - left.at.length || left.at.localeCompare(right.at),
  )
}

function skillFiles(skill: OwnSkillFolder) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const realRoot = yield* fileSystem
      .realPath(skill.folder)
      .pipe(Effect.option)
    if (Option.isNone(realRoot)) return []
    const names = yield* fileSystem
      .readDirectory(realRoot.value, { recursive: true })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
    const files: Array<OwnSourceFile> = []
    for (const name of [...names].sort()) {
      const source = path.join(realRoot.value, name)
      if (Option.isSome(yield* fileSystem.readLink(source).pipe(Effect.option)))
        continue
      const realSource = yield* fileSystem.realPath(source).pipe(Effect.option)
      if (Option.isNone(realSource)) continue
      const rel = path.relative(realRoot.value, realSource.value)
      if (
        rel === "" ||
        rel === ".." ||
        rel.startsWith(`..${path.sep}`) ||
        path.isAbsolute(rel)
      )
        continue
      const info = yield* fileSystem.stat(realSource.value).pipe(Effect.option)
      if (Option.isNone(info) || info.value.type !== "File") continue
      files.push({
        relative: `${skill.at}/${name}`,
        source: realSource.value,
        sizeBytes: Number(info.value.size),
        executable: (info.value.mode & 0o111) !== 0,
      })
    }
    return files
  })
}

export function ownSourceFiles(sources: OwnFileSources) {
  return Effect.gen(function* () {
    const files: Array<OwnSourceFile> = sources.messages.map((message) => ({
      relative: message.name,
      source: message.source,
      sizeBytes: message.sizeBytes,
      executable: false,
    }))
    for (const skill of skillFoldersInOrder(sources.skills))
      files.push(...(yield* skillFiles(skill)))
    const taken = new Set<string>()
    return files.filter((file) => {
      if (taken.has(file.relative)) return false
      taken.add(file.relative)
      return true
    })
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}

export function writeOwnSourceFiles(input: {
  readonly taskFolder: string
  readonly files: ReadonlyArray<OwnSourceFile>
}) {
  return Effect.forEach(
    input.files,
    (file) =>
      Effect.gen(function* () {
        const relative = `${MESSAGE_FILES_DIRECTORY}/${file.relative}`
        const held = yield* taskCopyEntry({ root: input.taskFolder, relative })
        if (held.state !== "missing") return
        yield* placeTaskCopyFileFrom({
          root: input.taskFolder,
          relative,
          source: file.source,
          sizeBytes: file.sizeBytes,
        })
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning(
            "One of this Task's skills or the files sent to it could not be put in its Task folder at its checkout.",
            { path: file.relative, cause: cause.message },
          ),
        ),
      ),
    { discard: true },
  )
}

function sameBytes(left: Uint8Array, right: Uint8Array) {
  return (
    left.byteLength === right.byteLength &&
    left.every((byte, index) => byte === right[index])
  )
}

export function refreshSkillsInTaskFolder(input: {
  readonly taskFolder: string
  readonly skillsDir: string
}) {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem
    const skills = `${MESSAGE_FILES_DIRECTORY}/${OWN_SKILLS_AT}`
    const files = yield* skillFiles({
      at: skills,
      folder: input.skillsDir,
    })
    for (const file of files) {
      const content = yield* fileSystem.readFile(file.source)
      const held = yield* readTaskCopyBytes({
        root: input.taskFolder,
        relative: file.relative,
      })
      if (held !== null && sameBytes(held, content)) continue
      yield* writeTaskCopyFile({
        root: input.taskFolder,
        relative: file.relative,
        content,
        ...(file.executable ? { mode: 0o755 } : {}),
      })
    }
  }).pipe(Effect.provide(BunFileSystem.layer), Effect.provide(BunPath.layer))
}
