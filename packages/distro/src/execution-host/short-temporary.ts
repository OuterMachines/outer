import { Effect, FileSystem, Option } from "effect"
import { sha256Hex } from "#outer/crypto/hash"

const SHORT_TEMPORARY_PREFIX = "/tmp/outer-"
const PRIVATE_FOLDER = 0o700
const LINK_NAME_LENGTH = 16
const STALE_LINK_AGE_MS = 24 * 60 * 60_000
const SHORT_LINK_PATH =
  /^(?:\/private)?\/tmp\/outer-[0-9]+\/([0-9a-f]{16})(\/.*)?$/u

export const TASK_TEMPORARY_TARGET_ENVIRONMENT = "OUTER_TASK_TEMPORARY"

export type ShortTemporary = {
  readonly link: string
  readonly target: string
}

export const temporaryLinkName = (input: {
  readonly taskId: string
  readonly placeId: string
}) =>
  sha256Hex([input.taskId, "\u0000", input.placeId]).pipe(
    Effect.map((digest) => digest.slice(0, LINK_NAME_LENGTH)),
  )

export const SHORT_TEMPORARY_IN_PLACE = [
  'target="$1"; name="$2"',
  'root="/tmp/outer-$(id -u)" || exit 3',
  'mkdir -m 700 "$root" 2>/dev/null',
  '[ -d "$root" ] && [ ! -L "$root" ] && [ -O "$root" ] || exit 3',
  'chmod 700 "$root" || exit 3',
  'for old in "$root"/*; do if [ -L "$old" ] && [ ! -e "$old" ]; then rm -f -- "$old"; fi; done',
  'link="$root/$name"',
  'if [ -L "$link" ]; then',
  '  if [ "$(readlink -- "$link")" != "$target" ]; then rm -f -- "$link" && ln -s -- "$target" "$link" || exit 3; fi',
  'elif [ -e "$link" ]; then exit 3',
  'else ln -s -- "$target" "$link" || exit 3',
  "fi",
  'printf "%s" "$link"',
].join("\n")

export const shortTemporaryOfOutput = (input: {
  readonly exitCode: number | null
  readonly stdout: Uint8Array
  readonly target: string
}): ShortTemporary | undefined => {
  const link = new TextDecoder().decode(input.stdout).trim()
  return input.exitCode === 0 && SHORT_LINK_PATH.test(link)
    ? { link, target: input.target }
    : undefined
}

export const shortTemporaryPathOf = (path: string) => {
  const matched = SHORT_LINK_PATH.exec(path)
  return matched?.[1] === undefined
    ? undefined
    : { name: matched[1], rest: matched[2] ?? "" }
}

const ownPrivateFolder = (root: string, uid: number) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    yield* fs.makeDirectory(root, { mode: PRIVATE_FOLDER }).pipe(Effect.ignore)
    const held = yield* fs.lstat(root)
    if (held.type !== "Directory" || Option.getOrUndefined(held.uid) !== uid)
      return false
    yield* fs.chmod(root, PRIVATE_FOLDER)
    return true
  })

const dropLinksToNothing = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const now = Date.now()
    for (const name of yield* fs.readDirectory(root)) {
      const link = `${root}/${name}`
      const kind = yield* fs.lstat(link)
      const made = Option.getOrUndefined(kind.mtime)?.getTime() ?? now
      if (kind.type !== "SymbolicLink" || now - made < STALE_LINK_AGE_MS)
        continue
      if (!(yield* fs.exists(yield* fs.readLink(link)))) yield* fs.remove(link)
    }
  }).pipe(Effect.ignore)

export const shortTemporaryRoot = Effect.gen(function* () {
  const uid = process.getuid?.()
  if (uid === undefined) return undefined
  const root = `${SHORT_TEMPORARY_PREFIX}${String(uid)}`
  return (yield* ownPrivateFolder(root, uid)) ? root : undefined
}).pipe(Effect.orElseSucceed(() => undefined))

export const shortTemporaryLink = (input: {
  readonly target: string
  readonly taskId: string
  readonly placeId: string
}) =>
  Effect.gen(function* () {
    const uid = process.getuid?.()
    if (uid === undefined) return undefined
    const fs = yield* FileSystem.FileSystem
    const root = `${SHORT_TEMPORARY_PREFIX}${String(uid)}`
    if (!(yield* ownPrivateFolder(root, uid))) return undefined
    yield* dropLinksToNothing(root)
    const link = `${root}/${yield* temporaryLinkName(input)}`
    const present = yield* fs.lstat(link).pipe(Effect.option)
    if (Option.isSome(present)) {
      if (present.value.type !== "SymbolicLink") return undefined
      if ((yield* fs.readLink(link)) === input.target)
        return { root, link, target: input.target }
      yield* fs.remove(link)
    }
    yield* fs.symlink(input.target, link)
    return { root, link, target: input.target }
  }).pipe(Effect.orElseSucceed(() => undefined))

export const throughShortTemporary = (path: string) =>
  Effect.gen(function* () {
    const uid = process.getuid?.()
    if (uid === undefined) return path
    const root = `${SHORT_TEMPORARY_PREFIX}${String(uid)}/`
    const under = [root, `/private${root}`].find((prefix) =>
      path.startsWith(prefix),
    )
    if (under === undefined) return path
    const [name, ...rest] = path.slice(under.length).split("/")
    if (name === undefined || name === "") return path
    const fs = yield* Effect.serviceOption(FileSystem.FileSystem)
    if (Option.isNone(fs)) return path
    const target = yield* fs.value.readLink(`${root}${name}`)
    return [target, ...rest].join("/")
  }).pipe(Effect.orElseSucceed(() => path))
