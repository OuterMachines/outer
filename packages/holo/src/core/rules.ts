import { Data, Effect } from "effect"

export class HoloRefused extends Data.TaggedError("HoloRefused")<{
  readonly message: string
  readonly code: string
}> {}

export const refused = (code: string, message: string) =>
  Effect.fail(new HoloRefused({ code, message }))

const RESERVED = new Set([".git", ".jj"])

export const cleanPath = (given: string) =>
  Effect.gen(function* () {
    if (given.includes("\0") || given.includes("\n") || given.includes("\r"))
      return yield* refused(
        "path",
        `${JSON.stringify(given)} holds a line break or a NUL, which holo does not take in a path.`,
      )
    const parts = given
      .replaceAll("\\", "/")
      .split("/")
      .filter((part) => part !== "" && part !== ".")
    if (given.startsWith("/"))
      return yield* refused(
        "path",
        `${given} is absolute: give paths from the repository's root, such as src/app.ts.`,
      )
    if (parts.includes(".."))
      return yield* refused(
        "path",
        `${given} goes above the repository's root, which holo never writes.`,
      )
    const reserved = parts.find((part) => RESERVED.has(part.toLowerCase()))
    if (reserved !== undefined)
      return yield* refused(
        "path",
        `${given} is inside ${reserved}, the version control's own folder, which holo never reads or writes.`,
      )
    return parts.join("/")
  })

export const underPath = (path: string, folder: string) =>
  folder === "" || path === folder || path.startsWith(`${folder}/`)

export type Covering = {
  readonly folders: "all" | ReadonlyArray<string>
  readonly leftOut: ReadonlyArray<string>
}

const ancestorsOf = (path: string) => {
  const parts = path.split("/")
  return parts.slice(0, -1).map((_, at) => parts.slice(0, at + 1).join("/"))
}

export const covers = (covering: Covering, path: string) => {
  if (covering.leftOut.some((left) => underPath(path, left))) return false
  if (covering.folders === "all") return true
  if (covering.folders.some((folder) => underPath(path, folder))) return true
  const parent = ancestorsOf(path).at(-1) ?? ""
  return (
    parent === "" ||
    covering.folders.some((folder) => folder.startsWith(`${parent}/`))
  )
}

const escaped = (path: string) => path.replace(/([*?[\]\\!#])/gu, "\\$1")

export const sparsePatterns = (covering: Covering) => {
  if (covering.folders === "all" && covering.leftOut.length === 0) return null
  const patterns =
    covering.folders === "all"
      ? ["/*"]
      : [
          "/*",
          "!/*/",
          ...[
            ...new Set(
              covering.folders.flatMap((folder) => ancestorsOf(folder)),
            ),
          ].flatMap((above) => [
            `/${escaped(above)}/*`,
            `!/${escaped(above)}/*/`,
          ]),
          ...covering.folders.map((folder) => `/${escaped(folder)}/`),
        ]
  return [...patterns, ...covering.leftOut.map((left) => `!/${escaped(left)}/`)]
}

export const widened = (before: Covering, asked: Covering): Covering => ({
  folders:
    before.folders === "all" || asked.folders === "all"
      ? "all"
      : [...new Set([...before.folders, ...asked.folders])].sort(),
  leftOut: before.leftOut.filter(
    (left) =>
      asked.leftOut.includes(left) ||
      (asked.folders !== "all" &&
        !asked.folders.some((folder) => underPath(left, folder))),
  ),
})

const BRANCH_NAME = /^[a-z0-9][a-z0-9._/-]{0,99}$/u

export const checkBranchName = (name: string) =>
  BRANCH_NAME.test(name) && !name.includes("..") && !name.endsWith("/")
    ? Effect.succeed(name)
    : refused(
        "name",
        `${JSON.stringify(name)} is not a branch name holo takes: use lowercase letters, digits, and . _ - /, up to 100 characters.`,
      )

const BASE32 = "abcdefghijklmnopqrstuvwxyz234567"

export const newId = (prefix: string) => {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return `${prefix}_${[...bytes].map((byte) => BASE32[byte % 32]).join("")}`
}
